import {createTrackerWindow} from "./tracker-window.js";

/*
 * Enten (Kagurabachi homebrew katana) automation.
 * - Release: bonus action, 1 minute, HP (temporary) and Chakra equal to character level; Chakra overflow becomes Droplets.
 * - Droplets: 5 Chakra each while Enten is drawn.
 * - Kuro: once per turn, range Droplets (max 10 per turn) plus extra Droplets for damage dice / critical range on the next Enten attack.
 * - Aka: reaction, absorbs 10 damage per Droplet for the rest of the turn (also refunds the triggering damage).
 * - Nishiki / Nishiki: Support: Droplet upkeep at the start of each own turn, Active Effects, Dexterity rerolls.
 * - Last technique: Kuro → +1 Critical rank on Enten; Aka → +1 Blocking rank (shown).
 * Recognised by a weapon with system identifier "enten" (or flag n5eb-classmod-library.enten).
 */
const MODULE_ID = "n5eb-classmod-library";
const TRACKER_FLAG = "entenTracker";
const EFFECT_FLAG = "entenEffect";
const INTERNAL = MODULE_ID;
const VERSION = 1;
const ICON = `modules/${MODULE_ID}/assets/enten.svg`;
const RELEASE_SECONDS = 60;
const DROPLET_CHAKRA = 5;
const KURO_MAX_RANGE = 10;
const KURO_MAX_DICE = 3;
const KURO_MAX_CRIT = 3;
const NISHIKI_COST = {offense:5, support:3};
const TECHNIQUES = {kuro:"Kuro", aka:"Aka", nishiki:"Nishiki", support:"Nishiki: Support"};
const windows = new Map();
const queues = new Map();

const arr = value => value ? (Array.isArray(value) ? value : Array.from(value)) : [];
const esc = value => foundry.utils.escapeHTML(String(value ?? ""));
const clamp = (value, min, max) => Math.min(max, Math.max(min, Math.trunc(Number(value) || 0)));
const now = () => Number(game.time?.worldTime ?? 0);
function queue(actor, task) {
  const key = actor?.uuid ?? actor?.id; if (!key) return Promise.resolve().then(task);
  const current = (queues.get(key) ?? Promise.resolve()).catch(() => {}).then(task);
  queues.set(key, current); return current.finally(() => { if (queues.get(key) === current) queues.delete(key); });
}
export const isEnten = item => item?.type === "weapon" && (item.system?.identifier === "enten" || item.getFlag?.(MODULE_ID, "enten") === true || item.flags?.[MODULE_ID]?.enten === true);
export const getEnten = actor => arr(actor?.items).find(isEnten) ?? null;
const charLevel = actor => Math.max(1, Number(actor?.system?.details?.level ?? 1));
const abilityMod = (actor, key) => { const a = actor?.system?.abilities?.[key] ?? {}; return Number.isFinite(Number(a.mod)) ? Number(a.mod) : Math.floor((Number(a.value ?? 10) - 10) / 2); };
const abilityMax = (actor, key) => Number(actor?.system?.abilities?.[key]?.max ?? 20) || 20;
function chat(actor, html) { return ChatMessage.create({speaker:ChatMessage.getSpeaker({actor}), content:`<div class="n5eb-enten-chat"><strong>${esc(actor.name)} — Enten:</strong> ${html}</div>`}); }

/** Identifies the current turn. Outside combat every technique is treated as its own "turn". */
export function turnKey() {
  const combat = game.combat;
  return combat?.started ? `${combat.id}:${combat.round}:${combat.turn}` : "";
}

/* ------------------------------------------------------------ */
/* State                                                        */
/* ------------------------------------------------------------ */
export function defaultTracker() {
  return {version:VERSION, drawn:false, releaseUntil:0, grantedTemp:0, droplets:0, last:"",
    kuro:{turn:"", used:false, rangeSpent:0, pending:null}, aka:{turn:"", pool:0}, nishiki:{mode:"", turnPaid:""},
    rerolls:{used:0, max:0}, damage:{turn:"", amount:0},
    config:{nishikiReduction:0, supportReduction:0, sheathed:{kuro:false, aka:false, nishiki:false}}};
}
export function normalize(value = {}) {
  const d = defaultTracker(), v = foundry.utils.mergeObject(d, value ?? {}, {inplace:false});
  v.droplets = clamp(v.droplets, 0, 9999); v.grantedTemp = clamp(v.grantedTemp, 0, 9999);
  v.kuro.rangeSpent = clamp(v.kuro.rangeSpent, 0, KURO_MAX_RANGE);
  if (v.kuro.pending) v.kuro.pending = {range:clamp(v.kuro.pending.range, 0, KURO_MAX_RANGE), dice:clamp(v.kuro.pending.dice, 0, KURO_MAX_DICE), crit:clamp(v.kuro.pending.crit, 0, KURO_MAX_CRIT)};
  v.aka.pool = clamp(v.aka.pool, 0, 99999);
  if (!["", "offense", "support"].includes(v.nishiki.mode)) v.nishiki.mode = "";
  if (!["", ...Object.keys(TECHNIQUES)].includes(v.last)) v.last = "";
  v.config.nishikiReduction = clamp(v.config.nishikiReduction, 0, NISHIKI_COST.offense);
  v.config.supportReduction = clamp(v.config.supportReduction, 0, NISHIKI_COST.support);
  return v;
}
export const readTracker = actor => normalize(actor?.getFlag?.(MODULE_ID, TRACKER_FLAG) ?? actor?.flags?.[MODULE_ID]?.[TRACKER_FLAG]);
async function writeTracker(actor, patch, {effects = true} = {}) {
  const next = normalize(foundry.utils.mergeObject(readTracker(actor), patch, {inplace:false}));
  await actor.update({[`flags.${MODULE_ID}.${TRACKER_FLAG}`]:next}, {[INTERNAL]:true});
  if (effects) await syncEffects(actor, next);
  refreshUi(actor);
  return next;
}
export const nishikiCost = (state, mode) => Math.max(0, NISHIKI_COST[mode] - (mode === "offense" ? state.config.nishikiReduction : state.config.supportReduction));
const canUse = (state, technique) => state.drawn || !!state.config.sheathed[technique === "support" ? "nishiki" : technique];

/** Pure Kuro validation: range per turn, extras limited by range, caps and Droplets. */
export function validateKuro(state, {range = 0, dice = 0, crit = 0} = {}) {
  range = clamp(range, 0, KURO_MAX_RANGE); dice = clamp(dice, 0, KURO_MAX_DICE); crit = clamp(crit, 0, KURO_MAX_CRIT);
  const turn = turnKey(), spent = turn && state.kuro.turn === turn ? state.kuro.rangeSpent : 0;
  if (turn && state.kuro.turn === turn && state.kuro.used) return {ok:false, reason:"Kuro wurde in diesem Zug schon eingesetzt."};
  if (range + spent > KURO_MAX_RANGE) return {ok:false, reason:`Höchstens ${KURO_MAX_RANGE} Droplets für Reichweite pro Zug.`};
  if (dice + crit > range) return {ok:false, reason:"Jeder Zusatz (Schadenswürfel oder Krit-Bereich) braucht einen Droplet für Reichweite."};
  const cost = range + dice + crit;
  if (cost > state.droplets) return {ok:false, reason:`Nicht genug Droplets (${cost} benötigt, ${state.droplets} vorhanden).`};
  return {ok:true, range, dice, crit, cost};
}

/** Critical threshold reduction for an Enten attack. */
export const critReduction = state => (state.kuro.pending?.crit ?? 0) + (state.last === "kuro" ? 1 : 0);

/* ------------------------------------------------------------ */
/* Effects                                                      */
/* ------------------------------------------------------------ */
function nishikiChanges(actor, mode) {
  if (mode !== "offense") return [];
  const changes = [], ADD = CONST.ACTIVE_EFFECT_MODES.ADD, MULTIPLY = CONST.ACTIVE_EFFECT_MODES.MULTIPLY;
  for (const key of ["str", "dex"]) {
    const value = Number(actor.system.abilities?.[key]?.value ?? 10), room = Math.max(0, abilityMax(actor, key) - value);
    if (Math.min(2, room)) changes.push({key:`system.abilities.${key}.value`, mode:ADD, value:String(Math.min(2, room))});
  }
  const strValue = Number(actor.system.abilities?.str?.value ?? 10);
  if (strValue + 2 > abilityMax(actor, "str")) for (const k of ["mwak", "rwak"]) changes.push({key:`system.bonuses.${k}.damage`, mode:ADD, value:"+ @abilities.str.mod"});
  for (const k of ["walk", "fly", "swim", "climb", "burrow"]) changes.push({key:`system.attributes.movement.${k}`, mode:MULTIPLY, value:"2"});
  return changes;
}
/** Dexterity overflow rerolls: twice the Dexterity modifier while Nishiki is active and Dexterity would exceed its maximum. */
export function rerollMaximum(actor) {
  const value = Number(actor?.system?.abilities?.dex?.value ?? 10);
  return value + 2 > abilityMax(actor, "dex") ? Math.max(0, 2 * abilityMod(actor, "dex")) : 0;
}
async function upsertEffect(actor, key, data) {
  const existing = actor.effects.find(e => e.getFlag(MODULE_ID, EFFECT_FLAG) === key);
  if (!data) { if (existing) await existing.delete({[INTERNAL]:true}); return; }
  const payload = {...data, flags:{[MODULE_ID]:{[EFFECT_FLAG]:key}}};
  if (existing) await existing.update(payload, {[INTERNAL]:true});
  else await actor.createEmbeddedDocuments("ActiveEffect", [payload], {[INTERNAL]:true});
}
async function syncEffects(actor, state = readTracker(actor)) {
  const enten = getEnten(actor), img = enten?.img || ICON;
  await upsertEffect(actor, "release", state.drawn ? {name:"Enten: Release", img, disabled:false, changes:[],
    description:`<p>Enten ist gezogen. ${state.droplets} schwarze Wasser-Droplets schweben um dich.</p>`} : null);
  const mode = state.nishiki.mode;
  await upsertEffect(actor, "nishiki", mode ? {name:mode === "offense" ? "Enten: Nishiki" : "Enten: Nishiki (Support)", img, disabled:false,
    changes:nishikiChanges(actor, mode),
    description:mode === "offense"
      ? "<p>+2 Stärke und Geschicklichkeit, doppelte Bewegungsrate, zusätzliche Aktion oder Bonusaktion (zu Zugbeginn wählen).</p>"
      : "<p>Vorherige physische und mentale Conditions werden ignoriert, Resistenz gegen diese Conditions, gesenkte Attributswerte normal, fremde passive Abzüge auf Angriff, Schaden, Bewegung und Rettungswürfe ignoriert.</p>"} : null);
}

/* ------------------------------------------------------------ */
/* Actions                                                      */
/* ------------------------------------------------------------ */
function requireEnten(actor) { const enten = getEnten(actor); if (!enten) throw new Error(`${actor.name} hat Enten nicht im Inventar.`); return enten; }
function chakraOf(actor) { const c = actor.system.attributes?.chakra ?? {}; return {value:Number(c.value ?? 0), max:Number(c.max ?? 0)}; }

export async function release(actor) {
  requireEnten(actor);
  const state = readTracker(actor);
  if (state.drawn && state.releaseUntil > now()) throw new Error("Enten ist bereits freigesetzt.");
  const level = charLevel(actor), chakra = chakraOf(actor), hp = actor.system.attributes.hp;
  const newChakra = chakra.value + level, overflow = chakra.max > 0 ? Math.max(0, newChakra - chakra.max) : 0;
  await actor.update({"system.attributes.chakra.value":newChakra - overflow, "system.attributes.hp.temp":Number(hp.temp ?? 0) + level}, {[INTERNAL]:true});
  await writeTracker(actor, {drawn:true, releaseUntil:now() + RELEASE_SECONDS, grantedTemp:state.grantedTemp + level, droplets:state.droplets + overflow});
  chat(actor, `„Enten!“ – Release (Bonusaktion): +${level} temporäre HP und +${level} Chakra für 1 Minute${overflow ? `; ${overflow} Chakra über dem Maximum werden zu ${overflow} Droplets` : ""}.`);
}
export async function createDroplets(actor, count = 1) {
  requireEnten(actor);
  const state = readTracker(actor); count = clamp(count, 1, 999);
  if (!state.drawn) throw new Error("Droplets entstehen nur, während Enten gezogen ist.");
  const cost = count * DROPLET_CHAKRA, chakra = chakraOf(actor);
  if (chakra.value < cost) throw new Error(`Nicht genug Chakra (${cost} benötigt, ${chakra.value} vorhanden).`);
  await actor.update({"system.attributes.chakra.value":chakra.value - cost}, {[INTERNAL]:true});
  await writeTracker(actor, {droplets:state.droplets + count}, {effects:false});
  chat(actor, `${count} Droplet${count === 1 ? "" : "s"} für ${cost} Chakra erschaffen (jetzt ${state.droplets + count}).`);
}
export async function kuro(actor, choice) {
  requireEnten(actor);
  const state = readTracker(actor);
  if (!canUse(state, "kuro")) throw new Error("Enten ist nicht gezogen.");
  const check = validateKuro(state, choice); if (!check.ok) throw new Error(check.reason);
  const turn = turnKey(), spent = turn && state.kuro.turn === turn ? state.kuro.rangeSpent : 0;
  await writeTracker(actor, {droplets:state.droplets - check.cost, last:"kuro",
    kuro:{turn, used:!!turn, rangeSpent:spent + check.range, pending:{range:check.range, dice:check.dice, crit:check.crit}}, aka:{turn:"", pool:0}});
  const parts = [check.range ? `+${check.range * 5} ft Reichweite` : "", check.dice ? `+${check.dice} Schadenswürfel` : "", check.crit ? `Krit-Bereich +${check.crit}` : ""].filter(Boolean);
  chat(actor, `„Kuro“ – ein schwarzer Goldfisch umkreist dich (${check.cost} Droplets). ${parts.join(", ") || "Ohne Zusatz"} für den nächsten Enten-Angriff. Kuro als letzte Technik: Enten +1 Rang Critical.`);
}
export async function aka(actor, droplets) {
  requireEnten(actor);
  const state = readTracker(actor); droplets = clamp(droplets, 1, state.droplets);
  if (!canUse(state, "aka")) throw new Error("Enten ist nicht gezogen.");
  if (!droplets) throw new Error("Keine Droplets vorhanden.");
  const turn = turnKey(), pool = droplets * 10;
  const taken = state.damage.turn === turn ? state.damage.amount : 0, refund = Math.min(pool, taken);
  if (refund) {
    const hp = actor.system.attributes.hp, value = Number(hp.value ?? 0), max = Number(hp.effectiveMax ?? hp.max ?? value);
    const toValue = Math.min(refund, Math.max(0, max - value));
    await actor.update({"system.attributes.hp.value":value + toValue, "system.attributes.hp.temp":Number(hp.temp ?? 0) + (refund - toValue)}, {[INTERNAL]:true});
  }
  await writeTracker(actor, {droplets:state.droplets - droplets, last:"aka", aka:{turn, pool:pool - refund}, damage:{turn, amount:Math.max(0, taken - refund)},
    kuro:{...state.kuro, pending:null}}, {effects:false});
  chat(actor, `„Aka“ – ein roter Goldfisch absorbiert bis zu ${pool} Schaden (${droplets} Droplets)${refund ? `; ${refund} Schaden des Auslösers zurückerstattet` : ""}${pool - refund ? `; ${pool - refund} Absorption bleibt für den Rest des Zuges` : ""}. Hat er den gesamten Schaden geschluckt, entfallen auch Conditions und Zusatzwirkungen dieser Quelle. Aka als letzte Technik: Enten +1 Rang Blocking.`);
}
export async function nishiki(actor, mode) {
  requireEnten(actor);
  const state = readTracker(actor);
  if (!canUse(state, "nishiki")) throw new Error("Enten ist nicht gezogen.");
  if (state.nishiki.mode && state.nishiki.mode !== mode) throw new Error("Zwischen Nishiki und Nishiki: Support kann erst nach dem Wegstecken gewechselt werden.");
  if (state.nishiki.mode === mode) return endNishiki(actor, "beendet");
  const max = mode === "offense" ? rerollMaximum(actor) : 0;
  await writeTracker(actor, {last:mode, nishiki:{mode, turnPaid:turnKey()}, rerolls:{used:0, max}, kuro:{...state.kuro, pending:null}});
  chat(actor, mode === "offense"
    ? `„Nishiki“ (Aktion) – ein dreifarbiger Goldfisch umhüllt dich: +2 STR/DEX, doppelte Bewegung, zusätzliche Aktion oder Bonusaktion. Unterhalt: ${nishikiCost(state, "offense")} Droplets zu Beginn jedes eigenen Zuges.${max ? ` DEX über dem Maximum: ${max} zusätzliche d20 für Angriffe/Rettungswürfe.` : ""}`
    : `„Nishiki: Support“ – Conditions ignoriert und resistiert. Unterhalt: ${nishikiCost(state, "support")} Droplets zu Beginn jedes eigenen Zuges.`);
}
export async function endNishiki(actor, reason = "beendet") {
  const state = readTracker(actor); if (!state.nishiki.mode) return;
  await writeTracker(actor, {nishiki:{mode:"", turnPaid:""}, rerolls:{used:0, max:0}});
  chat(actor, `Nishiki ${reason}.`);
}
export async function useReroll(actor) {
  const state = readTracker(actor);
  if (state.nishiki.mode !== "offense" || state.rerolls.used >= state.rerolls.max) throw new Error("Keine Nishiki-Zusatzwürfe übrig.");
  await writeTracker(actor, {rerolls:{...state.rerolls, used:state.rerolls.used + 1}}, {effects:false});
  const roll = await new Roll("1d20").evaluate();
  await roll.toMessage({speaker:ChatMessage.getSpeaker({actor}), flavor:`Enten – Nishiki: zusätzlicher d20 (höchstes Ergebnis behalten) · ${state.rerolls.max - state.rerolls.used - 1} übrig`});
}
export async function sheathe(actor, reason = "Enten wird weggesteckt") {
  const state = readTracker(actor);
  const temp = Number(actor.system.attributes.hp.temp ?? 0), lose = Math.min(temp, state.grantedTemp);
  if (lose) await actor.update({"system.attributes.hp.temp":temp - lose}, {[INTERNAL]:true});
  await writeTracker(actor, {...defaultTracker(), config:state.config});
  chat(actor, `${reason}: Release, Droplets (${state.droplets}) und alle Goldfische enden${lose ? `; ${lose} temporäre HP aus Release entfallen` : ""}.`);
}
async function expire(actor) {
  const state = readTracker(actor);
  if (!state.releaseUntil || now() < state.releaseUntil) return;
  const temp = Number(actor.system.attributes.hp.temp ?? 0), lose = Math.min(temp, state.grantedTemp);
  if (lose) await actor.update({"system.attributes.hp.temp":temp - lose}, {[INTERNAL]:true});
  await writeTracker(actor, {releaseUntil:0, grantedTemp:0}, {effects:false});
  chat(actor, `Release endet nach 1 Minute${lose ? ` (${lose} temporäre HP entfallen)` : ""}. Enten bleibt gezogen, bis du es wegsteckst.`);
}
/** Start of the actor's own turn: Nishiki upkeep. */
async function startOfTurn(actor) {
  const state = readTracker(actor), mode = state.nishiki.mode, turn = turnKey();
  if (!mode || state.nishiki.turnPaid === turn) return;
  const cost = nishikiCost(state, mode);
  if (state.droplets < cost) {
    await writeTracker(actor, {nishiki:{mode:"", turnPaid:""}, rerolls:{used:0, max:0}});
    return chat(actor, `Nishiki endet: ${cost} Droplets für den Unterhalt fehlen (${state.droplets} vorhanden).`);
  }
  await writeTracker(actor, {droplets:state.droplets - cost, nishiki:{mode, turnPaid:turn}}, {effects:false});
  chat(actor, `${mode === "offense" ? "Nishiki" : "Nishiki: Support"} bleibt aktiv (${cost} Droplets, ${state.droplets - cost} übrig).${mode === "offense" ? " Wähle zusätzliche Aktion oder Bonusaktion für diesen Zug." : ""}`);
}

/* ------------------------------------------------------------ */
/* Dialogs                                                      */
/* ------------------------------------------------------------ */
async function kuroDialog(actor) {
  const state = readTracker(actor), turn = turnKey(), spent = turn && state.kuro.turn === turn ? state.kuro.rangeSpent : 0;
  const maxRange = Math.min(KURO_MAX_RANGE - spent, state.droplets);
  const result = await foundry.applications.api.DialogV2.prompt({
    window:{title:`Kuro — ${actor.name}`},
    content:`<p>Droplets: <strong>${state.droplets}</strong>. Pro Droplet für Reichweite (+5 ft, max. ${KURO_MAX_RANGE} pro Zug) darfst du einen weiteren Droplet für +1 Schadenswürfel (max. ${KURO_MAX_DICE}) oder +1 Krit-Bereich (max. 17–20) ausgeben.</p>
      <div class="form-group"><label>Reichweite (Droplets)</label><input type="number" name="range" min="0" max="${maxRange}" value="${Math.min(1, maxRange)}"></div>
      <div class="form-group"><label>+ Schadenswürfel</label><input type="number" name="dice" min="0" max="${KURO_MAX_DICE}" value="0"></div>
      <div class="form-group"><label>+ Krit-Bereich</label><input type="number" name="crit" min="0" max="${KURO_MAX_CRIT}" value="0"></div>`,
    ok:{label:"Kuro!", callback:(event, button) => ({range:button.form.elements.range.value, dice:button.form.elements.dice.value, crit:button.form.elements.crit.value})},
    rejectClose:false
  });
  if (result) await kuro(actor, result);
}
async function akaDialog(actor) {
  const state = readTracker(actor), turn = turnKey(), taken = state.damage.turn === turn ? state.damage.amount : 0;
  const result = await foundry.applications.api.DialogV2.prompt({
    window:{title:`Aka — ${actor.name}`},
    content:`<p>Reaktion auf Schaden. Pro Droplet absorbiert der rote Goldfisch 10 Schaden. Droplets: <strong>${state.droplets}</strong>${taken ? ` · in diesem Zug erlittener Schaden: <strong>${taken}</strong> (wird zuerst zurückerstattet)` : ""}.</p>
      <div class="form-group"><label>Droplets</label><input type="number" name="droplets" min="1" max="${state.droplets}" value="${Math.min(state.droplets, Math.max(1, Math.ceil(taken / 10)))}"></div>`,
    ok:{label:"Aka!", callback:(event, button) => button.form.elements.droplets.value},
    rejectClose:false
  });
  if (result) await aka(actor, result);
}
async function dropletDialog(actor) {
  const chakra = chakraOf(actor);
  const result = await foundry.applications.api.DialogV2.prompt({
    window:{title:`Droplets erschaffen — ${actor.name}`},
    content:`<p>${DROPLET_CHAKRA} Chakra pro Droplet (nur im eigenen Zug). Chakra: ${chakra.value}.</p><div class="form-group"><label>Anzahl</label><input type="number" name="count" min="1" max="${Math.floor(chakra.value / DROPLET_CHAKRA)}" value="1"></div>`,
    ok:{label:"Erschaffen", callback:(event, button) => button.form.elements.count.value},
    rejectClose:false
  });
  if (result) await createDroplets(actor, result);
}

/* ------------------------------------------------------------ */
/* UI                                                           */
/* ------------------------------------------------------------ */
function trackerMarkup(actor) {
  const s = readTracker(actor), enten = getEnten(actor), remaining = s.releaseUntil ? Math.max(0, s.releaseUntil - now()) : 0;
  const pending = s.kuro.pending, turn = turnKey(), pool = s.aka.turn === turn ? s.aka.pool : 0;
  const tech = key => canUse(s, key) ? "" : "disabled";
  const lastNote = s.last === "kuro" ? "Kuro zuletzt: Enten +1 Rang Critical" : s.last === "aka" ? "Aka zuletzt: Enten +1 Rang Blocking" : s.last ? `${TECHNIQUES[s.last] ?? s.last} zuletzt` : "Noch keine Technik";
  return `<div class="n5eb-enten-tracker" data-enten-root>
    <header class="en-head"><img src="${esc(enten?.img || ICON)}" alt=""><div><h2>Enten · ${esc(actor.name)}</h2><p>${s.drawn ? `Gezogen${remaining ? ` · Release noch ${remaining} s` : " · Release abgelaufen"}` : "In der Scheide"} · ${esc(lastNote)}</p></div>
      <div class="en-drops"><span>Droplets</span><strong>${s.droplets}</strong></div></header>
    ${enten ? "" : `<p class="en-alert">Enten ist nicht im Inventar.</p>`}
    <section class="en-card"><header><strong>Release</strong><span>${s.drawn ? "aktiv" : "bereit"}</span></header>
      <p>Bonusaktion: +${charLevel(actor)} temporäre HP und +${charLevel(actor)} Chakra für 1 Minute; Chakra über dem Maximum wird zu Droplets.</p>
      <div class="en-actions"><button type="button" data-action="release" ${s.drawn && remaining ? "disabled" : ""}><i class="fas fa-water"></i> „Enten!“</button>
        <button type="button" data-action="droplets" ${s.drawn ? "" : "disabled"}><i class="fas fa-droplet"></i> Droplets (${DROPLET_CHAKRA} Chakra)</button>
        <button type="button" data-action="sheathe" ${s.drawn ? "" : "disabled"}><i class="fas fa-xmark"></i> Wegstecken</button></div></section>
    <section class="en-card kuro"><header><strong>Kuro</strong><span>${pending ? `bereit: +${pending.range * 5} ft${pending.dice ? `, +${pending.dice}d6` : ""}${pending.crit ? `, Krit +${pending.crit}` : ""}` : turn && s.kuro.turn === turn && s.kuro.used ? "in diesem Zug benutzt" : "einmal pro Zug"}</span></header>
      <p>Vor dem Nahkampfangriff: Droplets für Reichweite, zusätzliche Schadenswürfel und Krit-Bereich. Wird beim nächsten Enten-Angriff und -Schaden automatisch angewendet.</p>
      <div class="en-actions"><button type="button" data-action="kuro" ${tech("kuro")}><i class="fas fa-fish"></i> Kuro</button>${pending ? `<button type="button" data-action="clear-kuro"><i class="fas fa-ban"></i> Zusatz verwerfen</button>` : ""}</div></section>
    <section class="en-card aka"><header><strong>Aka</strong><span>${pool ? `${pool} Absorption übrig` : "Reaktion"}</span></header>
      <p>Reaktion auf Schaden: 10 Absorption pro Droplet, gilt für den Rest des Zuges. Schaden aus diesem Zug wird zuerst zurückerstattet.</p>
      <div class="en-actions"><button type="button" data-action="aka" ${tech("aka")}><i class="fas fa-fish"></i> Aka</button></div></section>
    <section class="en-card nishiki"><header><strong>Nishiki</strong><span>${s.nishiki.mode === "offense" ? "aktiv" : s.nishiki.mode === "support" ? "Support aktiv" : "inaktiv"}</span></header>
      <p>Nishiki (Aktion): ${nishikiCost(s, "offense")} Droplets pro Zug · Support: ${nishikiCost(s, "support")} Droplets pro Zug. Unterhalt wird zu Beginn deines Zuges automatisch bezahlt.</p>
      <div class="en-actions"><button type="button" data-action="nishiki" ${tech("nishiki")} ${s.nishiki.mode === "support" ? "disabled" : ""}><i class="fas fa-fish"></i> ${s.nishiki.mode === "offense" ? "Nishiki beenden" : "Nishiki"}</button>
        <button type="button" data-action="support" ${tech("nishiki")} ${s.nishiki.mode === "offense" ? "disabled" : ""}><i class="fas fa-shield-heart"></i> ${s.nishiki.mode === "support" ? "Support beenden" : "Nishiki: Support"}</button>
        ${s.nishiki.mode === "offense" && s.rerolls.max ? `<button type="button" data-action="reroll" ${s.rerolls.used >= s.rerolls.max ? "disabled" : ""}><i class="fas fa-dice-d20"></i> Zusatz-d20 (${s.rerolls.max - s.rerolls.used}/${s.rerolls.max})</button>` : ""}</div></section>
    <section class="en-card"><header><strong>Understanding</strong><span>Fortschritt</span></header>
      <label>Nishiki-Unterhalt reduziert um <input type="number" min="0" max="${NISHIKI_COST.offense}" data-input="nishikiReduction" value="${s.config.nishikiReduction}"></label>
      <label>Support-Unterhalt reduziert um <input type="number" min="0" max="${NISHIKI_COST.support}" data-input="supportReduction" value="${s.config.supportReduction}"></label>
      <div class="en-checks">Ohne Ziehen nutzbar: ${["kuro", "aka", "nishiki"].map(k => `<label><input type="checkbox" data-sheathed="${k}" ${s.config.sheathed[k] ? "checked" : ""}> ${TECHNIQUES[k]}</label>`).join("")}</div>
      ${game.user.isGM ? `<div class="en-gm"><label>Droplets <input type="number" min="0" data-input="droplets" value="${s.droplets}"></label><button type="button" data-action="save-gm"><i class="fas fa-floppy-disk"></i> Speichern (GM)</button></div>` : ""}</section>
  </div>`;
}
function bindTracker(app, actor) {
  const root = app.element?.querySelector?.("[data-enten-root]"); if (!root || root.dataset.bound) return; root.dataset.bound = "1";
  root.addEventListener("click", async event => {
    const action = event.target.closest("button[data-action]")?.dataset.action; if (!action) return;
    try { await runAction(actor, action, root); }
    catch (error) { ui.notifications.warn(error.message); }
  });
  root.addEventListener("change", async event => {
    const input = event.target.dataset.input, sheathed = event.target.dataset.sheathed, state = readTracker(actor);
    if (input === "nishikiReduction" || input === "supportReduction") await writeTracker(actor, {config:{...state.config, [input]:Number(event.target.value)}}, {effects:false});
    if (sheathed) await writeTracker(actor, {config:{...state.config, sheathed:{...state.config.sheathed, [sheathed]:event.target.checked}}}, {effects:false});
  });
}
async function runAction(actor, action, root) {
  if (action === "release") return queue(actor, () => release(actor));
  if (action === "droplets") return dropletDialog(actor);
  if (action === "sheathe") return queue(actor, () => sheathe(actor));
  if (action === "kuro") return kuroDialog(actor);
  if (action === "clear-kuro") return queue(actor, async () => { const s = readTracker(actor); await writeTracker(actor, {kuro:{...s.kuro, pending:null}}, {effects:false}); });
  if (action === "aka") return akaDialog(actor);
  if (action === "nishiki") return queue(actor, () => nishiki(actor, "offense"));
  if (action === "support") return queue(actor, () => nishiki(actor, "support"));
  if (action === "reroll") return queue(actor, () => useReroll(actor));
  if (action === "save-gm" && game.user.isGM) return queue(actor, () => writeTracker(actor, {droplets:Number(root.querySelector('[data-input="droplets"]').value)}));
}
export function openTracker(actor) {
  actor ??= canvas.tokens?.controlled?.[0]?.actor ?? game.user.character;
  if (!actor || !getEnten(actor)) return ui.notifications.warn("Kein ausgewählter Charakter mit Enten im Inventar.");
  const existing = windows.get(actor.uuid); if (existing?.rendered) return existing.bringToFront?.();
  const app = createTrackerWindow({window:{title:`Enten — ${actor.name}`, icon:"fa-solid fa-fish", resizable:true}, position:{width:540, height:"auto"}, classes:["n5eb-tracker-window", "n5eb-enten-window"]},
    () => trackerMarkup(actor), application => bindTracker(application, actor));
  windows.set(actor.uuid, app); app.addEventListener?.("close", () => windows.delete(actor.uuid), {once:true});
  app.render({force:true}); return app;
}
function refreshUi(actor) { const app = windows.get(actor?.uuid); if (app?.rendered) app.render(); }
function renderStrip(app, html) {
  const actor = app?.actor ?? app?.document; if (actor?.documentName !== "Actor" || !getEnten(actor)) return;
  const root = html?.querySelector ? html : html?.[0]?.querySelector ? html[0] : app.element?.querySelector ? app.element : null;
  if (!root || root.querySelector("[data-enten-strip]")) return;
  const target = root.querySelector(".jutsu-casting-overview") ?? root.querySelector(".sheet-body"); if (!target) return;
  const s = readTracker(actor), section = document.createElement("section");
  section.className = "n5eb-enten-strip"; section.dataset.entenStrip = "true";
  section.innerHTML = `<button type="button" class="en-title" data-action="open"><i class="fas fa-fish"></i> Enten</button>
    <div class="en-mini ${s.drawn ? "on" : ""}"><span>Status</span><strong>${s.drawn ? "Gezogen" : "Scheide"}</strong></div>
    <div class="en-mini"><span>Droplets</span><strong>${s.droplets}</strong></div>
    <div class="en-mini"><span>Technik</span><strong>${esc(TECHNIQUES[s.last] ?? "—")}</strong></div>
    <div class="en-mini ${s.nishiki.mode ? "on" : ""}"><span>Nishiki</span><strong>${s.nishiki.mode === "offense" ? "Aktiv" : s.nishiki.mode === "support" ? "Support" : "—"}</strong></div>`;
  target.prepend(section);
  section.querySelector('[data-action="open"]').addEventListener("click", () => openTracker(actor));
}

/* ------------------------------------------------------------ */
/* Hooks                                                        */
/* ------------------------------------------------------------ */
const ownerClient = actor => game.users.activeGM ? game.user.isGM && game.user === game.users.activeGM : actor.isOwner;
const entenOf = config => { const activity = config?.subject; const item = activity?.item ?? activity?.parent?.item ?? config?.item; return isEnten(item) ? item : null; };

Hooks.once("ready", () => {
  const module = game.modules.get(MODULE_ID);
  if (module) module.api = {...(module.api ?? {}), enten:{openTracker, release, createDroplets, kuro, aka, nishiki, endNishiki, sheathe, readTracker}};
});
// Kuro and "last technique: Kuro" lower Enten's critical threshold.
Hooks.on("dnd5e.preRollAttackV2", config => {
  const item = entenOf(config); if (!item?.actor) return;
  const reduction = critReduction(readTracker(item.actor)); if (!reduction) return;
  const base = Number(config.subject?.criticalThreshold ?? 20);
  for (const roll of config.rolls ?? []) { roll.options ??= {}; roll.options.criticalSuccess = Math.max(2, Number(roll.options.criticalSuccess ?? base) - reduction); }
});
// Kuro extra damage dice use Enten's own damage die.
Hooks.on("dnd5e.preRollDamageV2", config => {
  const item = entenOf(config); if (!item?.actor) return;
  const dice = readTracker(item.actor).kuro.pending?.dice ?? 0; if (!dice) return;
  const faces = Number(item.system?.damage?.base?.denomination ?? /d(\d+)/.exec(item.system?.damage?.parts?.[0]?.[0] ?? "")?.[1] ?? 6) || 6;
  const roll = config.rolls?.[0]; if (!roll) return;
  roll.parts ??= []; roll.parts.push(`${dice}d${faces}`);
});
Hooks.on("dnd5e.rollDamageV2", (rolls, data) => {
  const item = data?.subject?.item; if (!isEnten(item) || !item.actor?.isOwner) return;
  const state = readTracker(item.actor); if (!state.kuro.pending) return;
  queue(item.actor, () => writeTracker(item.actor, {kuro:{...state.kuro, pending:null}}, {effects:false}));
});
// Aka absorption and damage memory for the reaction.
Hooks.on("preUpdateActor", (actor, changes, options, userId) => {
  if (userId !== game.user.id || options?.[INTERNAL] || !getEnten(actor)) return;
  const hp = actor.system?.attributes?.hp ?? {}, curHp = Number(hp.value ?? 0), curTemp = Number(hp.temp ?? 0);
  const newHp = Number(foundry.utils.getProperty(changes, "system.attributes.hp.value") ?? curHp);
  const newTemp = Number(foundry.utils.getProperty(changes, "system.attributes.hp.temp") ?? curTemp);
  let damage = Math.max(0, curHp - newHp) + Math.max(0, curTemp - newTemp);
  if (damage <= 0 || newHp > curHp || newTemp > curTemp) return;
  const state = readTracker(actor), turn = turnKey();
  const pool = state.aka.turn === turn ? state.aka.pool : 0, absorbed = Math.min(pool, damage);
  if (absorbed) {
    damage -= absorbed;
    const tempLoss = Math.min(curTemp, damage);
    foundry.utils.setProperty(changes, "system.attributes.hp.temp", curTemp - tempLoss);
    foundry.utils.setProperty(changes, "system.attributes.hp.value", Math.max(0, curHp - (damage - tempLoss)));
    ui.notifications.info(`${actor.name}: Akas Goldfisch absorbiert ${absorbed} Schaden.`);
  }
  const previous = state.damage.turn === turn ? state.damage.amount : 0;
  foundry.utils.setProperty(changes, `flags.${MODULE_ID}.${TRACKER_FLAG}`, normalize({...state, aka:{turn, pool:pool - absorbed}, damage:{turn, amount:previous + damage}}));
});
Hooks.on("updateCombat", (combat, changes) => {
  if (!("turn" in changes || "round" in changes)) return;
  const actor = combat.combatant?.actor; if (!actor || !getEnten(actor) || !ownerClient(actor)) return;
  queue(actor, () => startOfTurn(actor));
});
Hooks.on("updateWorldTime", () => {
  if (!game.user.isGM) return;
  for (const actor of game.actors ?? []) if (getEnten(actor) && readTracker(actor).releaseUntil) queue(actor, () => expire(actor));
});
// Removing Enten from the inventory sheathes it.
Hooks.on("deleteItem", (item, options, userId) => {
  if (userId !== game.user.id || !isEnten(item) || !item.parent || getEnten(item.parent)) return;
  if (readTracker(item.parent).drawn) queue(item.parent, () => sheathe(item.parent, "Enten wurde abgelegt"));
});
for (const hook of ["createItem", "deleteItem", "updateItem"]) Hooks.on(hook, item => refreshUi(item?.parent));
Hooks.on("updateActor", actor => refreshUi(actor));
Hooks.on("updateCombat", () => { for (const app of windows.values()) if (app.rendered) app.render(); });
Hooks.on("getActorSheetHeaderButtons", (sheet, buttons) => {
  const actor = sheet.actor ?? sheet.document; if (!getEnten(actor)) return;
  buttons.unshift({label:`Enten ${readTracker(actor).droplets}`, class:"n5eb-enten-tracker-button", icon:"fas fa-fish", onclick:() => openTracker(actor)});
});
Hooks.on("renderActorSheet", renderStrip);
Hooks.on("renderCharacterActorSheet", renderStrip);
Hooks.on("renderApplicationV2", renderStrip);

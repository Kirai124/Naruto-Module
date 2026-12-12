import {createTrackerWindow} from "./tracker-window.js";

/*
 * Yin Seal / Yang Seal / Yin-Yang Release automation on top of the N5eB system class mod items.
 * The system items already deduct Yin Charges, Yang Chakra and Truth-Seeking Orbs through their
 * activities. This runtime adds what the items leave to manual prompts:
 * - one-click Seal Release: picks the tier for the class mod level, spends 2 Chakra Dice and locks 2 more
 *   until a full rest, applies the tier effect and ends it when the duration runs out;
 * - Yang Chakra Mode (Yang level 3+), Moon Phase display, Seal variants (Imperfect/Adept/Expert/Superior);
 * - Subsumed Wills (+2 Yin Charges each) and Bonds (+10 Yang Chakra each) raise the resource maximums;
 * - Yin/Yang arts require an active seal; while the Yang Seal is active normal jutsu are paid with Yang Chakra
 *   (D 3, C 7, B 11, A 15, S 20, +5 combination);
 * - The Avenger / The Savior start-of-turn recovery, Alone warnings, Yin-Yang Arts once per full rest.
 */
const MODULE_ID = "n5eb-classmod-library";
const TRACKER_FLAG = "yinYangSealTracker";
const EFFECT_FLAG = "yinYangSealEffect";
const INTERNAL = MODULE_ID;
const KINDS = {
  yin:{classMod:"yin-seal", release:"yin-seal-release", resource:"yin-charges", label:"Yin Seal", color:"#7b4fd6", icon:"fa-moon"},
  yang:{classMod:"yang-seal", release:"yang-seal-release", resource:"yang-chakra", label:"Yang Seal", color:"#f2c14e", icon:"fa-sun"}
};
const BASE_FORMULAS = {"yin-charges":"2 + 4 * (@classmods.yin-seal.levels - 1)", "yang-chakra":"20 + 20 * (@classmods.yang-seal.levels - 1)", "yang-truth-seeking-orbs":"@classmods.yang-seal.levels + 1"};
const YANG_RANK_COST = {d:3, c:7, b:11, a:15, s:20};
const PHASES = ["new-moon-phase", "waxing-moon-phase", "full-moon-phase", "wanning-moon-phase"];
const VARIANTS = {
  yin:{"shadow-dawn":{label:"Imperfect Yin", charges:3}, "adept-yin-seal":{label:"Adept Yin", charges:5}, "expert-yin-seal":{label:"Expert Yin", charges:7}, "superior-yin":{label:"Superior Yin", charges:9}},
  yang:{"morning-light":{label:"Imperfect Yang", charges:3, orbs:1}, "adept-yang-seal":{label:"Adept Yang", charges:5, orbs:1}, "expert-yang-seal":{label:"Expert Yang", charges:7, orbs:1}, "superior-yang":{label:"Superior Yang", charges:9, orbs:2}}
};
const windows = new Map();
const queues = new Map();
const pendingYang = new Map();

/* ------------------------------------------------------------ */
/* Helpers                                                      */
/* ------------------------------------------------------------ */
const arr = value => value ? (Array.isArray(value) ? value : Array.from(value)) : [];
const esc = value => foundry.utils.escapeHTML(String(value ?? ""));
const now = () => Number(game.time?.worldTime ?? 0);
const clamp = (value, min, max) => Math.min(max, Math.max(min, Number(value) || 0));
const flag = (document, key) => document?.getFlag?.(MODULE_ID, key) ?? document?.flags?.[MODULE_ID]?.[key];
const ident = item => item?.system?.identifier;
const find = (actor, identifier) => arr(actor?.items).find(item => ident(item) === identifier) ?? null;
const getActivityItem = activity => activity?.item ?? activity?.parent?.item ?? null;
function queue(actor, task) {
  const key = actor?.uuid ?? actor?.id; if (!key) return Promise.resolve().then(task);
  const current = (queues.get(key) ?? Promise.resolve()).catch(() => {}).then(task);
  queues.set(key, current); return current.finally(() => { if (queues.get(key) === current) queues.delete(key); });
}
export function getSealKinds(actor) { return Object.entries(KINDS).filter(([, def]) => find(actor, def.classMod)?.type === "classmod").map(([kind]) => kind); }
export function getLevel(actor, kind) { return clamp(find(actor, KINDS[kind].classMod)?.system?.levels ?? 0, 0, 5); }
const speak = (actor, html) => ChatMessage.create({speaker:ChatMessage.getSpeaker({actor}), content:`<p><strong>${esc(actor.name)}:</strong> ${html}</p>`});
function usesOf(item) {
  const uses = item?.system?.uses ?? {};
  const spent = Number(uses.spent) || 0;
  const max = Number.isFinite(Number(uses.max)) && uses.max !== "" ? Number(uses.max) : Number.isFinite(Number(uses.value)) ? Number(uses.value) + spent : 0;
  return {max, spent, value:Math.max(0, max - spent)};
}
async function changeUses(item, delta) {
  if (!item) return;
  const {max, spent} = usesOf(item);
  await item.update({"system.uses.spent":clamp(spent - delta, 0, max)}, {[INTERNAL]:{seals:true}});
}
function itemKind(item) {
  const art = item?.flags?.n5eb?.classmodArt?.classmod ?? item?.flags?.n5eb?.classmodCompendium?.classmod;
  if (art === "yin-seal") return "yin"; if (art === "yang-seal") return "yang"; if (art === "yin-yang-release") return "yinyang";
  return null;
}
function consumedResources(item) {
  return arr(Object.values(item?.system?.activities ?? {})).flatMap(activity => arr(activity.consumption?.targets).map(target => String(target.target ?? "")));
}

/* ------------------------------------------------------------ */
/* Tracker                                                      */
/* ------------------------------------------------------------ */
function defaultState() { return {active:false, until:0, tier:0, lockedDice:0, phase:"", chakraMode:false, chakraModeUntil:0, variant:"", variantUntil:0, variantBonus:0, variantOrbs:0, variantsUsed:[], yangCharges:0, wills:0, bonds:0, yinYangUsed:[]}; }
function normalize(value = {}) {
  const s = {...defaultState(), ...value};
  return {active:Boolean(s.active), until:Number(s.until) || 0, tier:clamp(s.tier, 0, 5), lockedDice:Math.max(0, Math.floor(Number(s.lockedDice) || 0)),
    phase:String(s.phase ?? ""), chakraMode:Boolean(s.chakraMode), chakraModeUntil:Number(s.chakraModeUntil) || 0, variant:String(s.variant ?? ""),
    variantUntil:Number(s.variantUntil) || 0, variantBonus:Math.max(0, Number(s.variantBonus) || 0), variantOrbs:Math.max(0, Number(s.variantOrbs) || 0),
    variantsUsed:arr(s.variantsUsed).map(String), yangCharges:Math.max(0, Math.floor(Number(s.yangCharges) || 0)),
    wills:Math.max(0, Math.floor(Number(s.wills) || 0)), bonds:Math.max(0, Math.floor(Number(s.bonds) || 0)), yinYangUsed:arr(s.yinYangUsed).map(String)};
}
export function readState(actor, kind) { return normalize(actor?.getFlag?.(MODULE_ID, TRACKER_FLAG)?.[kind] ?? {}); }
async function writeState(actor, kind, patch, {sync = true} = {}) {
  if (!actor?.isOwner) return readState(actor, kind);
  const next = normalize({...readState(actor, kind), ...patch});
  await actor.update({[`flags.${MODULE_ID}.${TRACKER_FLAG}.${kind}`]:next}, {[INTERNAL]:{seals:true}});
  if (sync) await syncActor(actor, kind);
  refreshUi(actor);
  return next;
}

/* ------------------------------------------------------------ */
/* Chakra dice                                                  */
/* ------------------------------------------------------------ */
function diceClasses(actor) { return arr(Object.values(actor?.classes ?? {})).filter(cls => cls.system?.cd); }
function availableDice(actor) { return Math.max(0, Number(actor?.system?.attributes?.cd?.value ?? diceClasses(actor).reduce((t, c) => t + Math.max(0, Number(c.system.levels ?? 0) - Number(c.system.cd.spent ?? 0)), 0))); }
async function spendDice(actor, count) {
  let left = count;
  for (const cls of diceClasses(actor)) {
    if (left <= 0) break;
    const max = Number(cls.system.levels ?? 0), spent = Number(cls.system.cd.spent ?? 0), take = Math.min(left, Math.max(0, max - spent));
    if (take) { await cls.update({"system.cd.spent":spent + take}, {[INTERNAL]:{seals:true}}); left -= take; }
  }
  return count - left;
}
async function enforceLockedDice(actor, locked) {
  // Locked dice stay "spent" on the class items until a full rest restores the maximum.
  let spentTotal = diceClasses(actor).reduce((t, c) => t + Number(c.system.cd.spent ?? 0), 0);
  if (spentTotal >= locked) return;
  await spendDice(actor, locked - spentTotal);
}

/* ------------------------------------------------------------ */
/* Effects and resource maximums                                */
/* ------------------------------------------------------------ */
function durationSeconds(actor, kind) { const level = getLevel(actor, kind); return level >= 5 ? 3600 : level >= 3 ? 600 : 60; }
function tierLabel(level) { return level >= 5 ? "5+" : level >= 3 ? "3+" : "1+"; }
function sourceEffect(item, label) { return arr(item?.effects).find(effect => String(effect.name ?? "").includes(`Class Mod ${label}`)) ?? null; }
async function setEffect(actor, key, data) {
  const existing = arr(actor.effects).filter(effect => flag(effect, EFFECT_FLAG) === key);
  if (!data) { if (existing.length) await actor.deleteEmbeddedDocuments("ActiveEffect", existing.map(e => e.id), {[INTERNAL]:{seals:true}}); return; }
  data.flags = {...(data.flags ?? {}), [MODULE_ID]:{[EFFECT_FLAG]:key}};
  if (!existing.length) await actor.createEmbeddedDocuments("ActiveEffect", [data], {[INTERNAL]:{seals:true}});
  else if (existing[0].name !== data.name || JSON.stringify(existing[0].changes ?? []) !== JSON.stringify(data.changes ?? [])) await existing[0].update(data, {[INTERNAL]:{seals:true}});
}
function effectFrom(item, label, fallbackName, seconds, changes) {
  const source = sourceEffect(item, label);
  const data = source?.toObject?.() ?? {name:fallbackName, img:item?.img, changes:changes ?? []};
  delete data._id;
  return {...data, disabled:false, transfer:false, origin:item?.uuid, duration:{seconds, startTime:now()}};
}
const ART_FORMULAS = {
  yin:{save:"10+floor(@details.level/2)+@prof", attack:"floor(@details.level/2)+@classmods.yin-seal.levels+@prof"},
  yang:{save:"10+floor(@details.level/2)+@prof", attack:"floor(@details.level/2)+@classmods.yang-seal.levels+@prof"}
};
// The system reads save/attack `value` from the class mod item; items that only carry `formula` show 0.
async function ensureArtValues(actor, kind) {
  const classMod = find(actor, KINDS[kind].classMod); if (!classMod || classMod.type !== "classmod") return;
  const {save, attack} = ART_FORMULAS[kind], updates = {};
  const expected = {"system.save.formula":save, "system.save.value":save, "system.attackBonus.formula":attack, "system.attackBonus.value":attack};
  for (const [path, value] of Object.entries(expected)) if (String(foundry.utils.getProperty(classMod._source ?? classMod, path) ?? "") !== value) updates[path] = value;
  if (Object.keys(updates).length) await classMod.update(updates, {[INTERNAL]:{seals:true}});
}

async function syncActor(actor, kind) {
  if (!actor?.isOwner) return;
  await ensureArtValues(actor, kind);
  const state = readState(actor, kind), def = KINDS[kind], level = getLevel(actor, kind);
  const release = find(actor, def.release);
  if (state.active && level) {
    const remaining = Math.max(1, state.until - now());
    const phase = kind === "yin" && state.phase ? ` — ${find(actor, state.phase)?.name ?? state.phase}` : "";
    await setEffect(actor, `${kind}-release`, {...effectFrom(release, tierLabel(level), def.label, remaining,
      [["system.attributes.ac.bonus", "2"], ["system.bonuses.abilities.save", "2"], ["system.bonuses.abilities.check", "2"], ["system.bonuses.abilities.skill", "2"], ["system.attributes.movement.walk", "10"]].map(([key, value]) => ({key, mode:2, value, priority:20}))),
      name:`${def.label} Release${phase}`});
  } else await setEffect(actor, `${kind}-release`, null);
  if (kind === "yang") {
    const mode = find(actor, "yang-chakra-mode");
    if (state.active && state.chakraMode && mode) {
      // Chakra Mode replaces the +2/+10 of the release with +4/+20 and a fly speed.
      await setEffect(actor, "yang-release", null);
      await setEffect(actor, "yang-chakra-mode", {...effectFrom(mode, level >= 5 ? "5+" : "3+", "Yang Chakra Mode", Math.max(1, state.chakraModeUntil - now())), name:"Yang Chakra Mode"});
    } else await setEffect(actor, "yang-chakra-mode", null);
  }
  // Resource maximums: Subsumed Wills, Bonds, variants and Chakra Mode orbs.
  const formulas = kind === "yin"
    ? {"yin-charges":`${BASE_FORMULAS["yin-charges"]} + ${2 * state.wills + (state.variant ? state.variantBonus : 0)}`}
    : {"yang-chakra":`${BASE_FORMULAS["yang-chakra"]} + ${10 * state.bonds}`,
       "yang-truth-seeking-orbs":`${BASE_FORMULAS["yang-truth-seeking-orbs"]} + ${(state.active && state.chakraMode ? 3 : 0) + (state.variant ? state.variantOrbs : 0)}`};
  for (const [identifier, formula] of Object.entries(formulas)) {
    const item = find(actor, identifier);
    if (item && String(item.system?.uses?.max ?? "") !== formula && String(item._source?.system?.uses?.max ?? "") !== formula) {
      await item.update({"system.uses.max":formula}, {[INTERNAL]:{seals:true}});
    }
  }
}

/* ------------------------------------------------------------ */
/* Actions                                                      */
/* ------------------------------------------------------------ */
export async function toggleRelease(actor, kind) {
  const def = KINDS[kind], level = getLevel(actor, kind);
  if (!level) return ui.notifications.warn(`${actor?.name ?? "Actor"} has no ${def.label} class mod.`);
  const state = readState(actor, kind);
  if (state.active) { await writeState(actor, kind, {active:false, until:0, chakraMode:false, chakraModeUntil:0}); return speak(actor, `${def.label} Release ends.`); }
  if (availableDice(actor) < 2) return ui.notifications.warn(`${def.label}: at least 2 Chakra Dice are required.`);
  await spendDice(actor, 2);
  const locked = state.lockedDice + 2;
  await spendDice(actor, Math.min(2, availableDice(actor)));
  let phase = state.phase;
  if (kind === "yin") phase = arr(actor.items).find(item => PHASES.includes(ident(item)))?.system?.identifier ?? "";
  const seconds = durationSeconds(actor, kind);
  await writeState(actor, kind, {active:true, until:now() + seconds, tier:level, lockedDice:locked, phase});
  speak(actor, `${def.label} Release activated (tier ${tierLabel(level)}, ${seconds >= 3600 ? "1 hour" : seconds >= 600 ? "10 minutes" : "1 minute"}). 2 Chakra Dice spent, 2 more locked until a full rest (${locked} locked).${phase ? ` Moon Phase: ${esc(find(actor, phase)?.name)}.` : ""}`);
}
export async function toggleChakraMode(actor) {
  const state = readState(actor, "yang"), level = getLevel(actor, "yang");
  if (level < 3 || !find(actor, "yang-chakra-mode")) return ui.notifications.warn("Yang Chakra Mode requires Yang Seal level 3.");
  if (!state.active) return ui.notifications.warn("Activate the Yang Seal first.");
  if (state.chakraMode) return writeState(actor, "yang", {chakraMode:false, chakraModeUntil:0});
  if (availableDice(actor) < 2) return ui.notifications.warn("Yang Chakra Mode needs 2 Chakra Dice.");
  await spendDice(actor, 2);
  const seconds = level >= 5 ? 600 : 60;
  await writeState(actor, "yang", {chakraMode:true, chakraModeUntil:Math.min(state.until || Infinity, now() + seconds), lockedDice:state.lockedDice + 2});
  speak(actor, `Yang Chakra Mode (action): +4 AC/saves/checks, +20 ft speed, fly speed, +3 Truth-Seeking Orbs. Current and maximum Chakra Dice reduced by 2.`);
}
export async function activateVariant(actor, kind, identifier) {
  const variant = VARIANTS[kind][identifier], state = readState(actor, kind);
  if (!variant || !find(actor, identifier)) return;
  if (state.variantsUsed.includes(identifier)) return ui.notifications.warn(`${variant.label} was already used since the last full rest.`);
  const patch = {variant:identifier, variantUntil:now() + 600, variantBonus:kind === "yin" ? variant.charges : 0, variantOrbs:variant.orbs ?? 0, variantsUsed:[...state.variantsUsed, identifier]};
  if (kind === "yang") patch.yangCharges = variant.charges;
  await writeState(actor, kind, patch);
  if (kind === "yin") await changeUses(find(actor, "yin-charges"), 0);
  speak(actor, `${variant.label} (full-turn action, 10 minutes): +${variant.charges} ${kind === "yin" ? "Yin Charges" : "Yang Charges"}${variant.orbs ? `, +${variant.orbs} Truth-Seeking Orb${variant.orbs > 1 ? "s" : ""}` : ""}.`);
}

/* ------------------------------------------------------------ */
/* Allies within 30 ft                                          */
/* ------------------------------------------------------------ */
function alliesWithin(actor, feet = 30) {
  const token = actor?.getActiveTokens?.()?.[0]; if (!token || !canvas?.tokens) return [];
  return canvas.tokens.placeables.filter(other => other !== token && other.actor && other.document.disposition === token.document.disposition
    && !other.document.hidden && Number(other.actor.system?.attributes?.hp?.value ?? 1) > 0).filter(other => {
      const distance = canvas.grid.measurePath?.([token.center, other.center])?.distance
        ?? (Math.hypot(token.center.x - other.center.x, token.center.y - other.center.y) / canvas.grid.size) * canvas.grid.distance;
      return distance <= feet;
    });
}
const isSoulmate = (token, kind) => getSealKinds(token.actor).includes(kind === "yin" ? "yang" : "yin");

/* ------------------------------------------------------------ */
/* Activity hooks                                               */
/* ------------------------------------------------------------ */
function preUse(activity) {
  const item = getActivityItem(activity), actor = activity?.actor ?? item?.actor; if (!actor) return;
  const kinds = getSealKinds(actor); if (!kinds.length) return;
  const kind = itemKind(item), resources = consumedResources(item);
  // Seal release items are handled by the runtime (tier, dice, duration).
  for (const k of kinds) if (ident(item) === KINDS[k].release) { queue(actor, () => toggleRelease(actor, k)); return false; }
  if (ident(item) === "yang-chakra-mode") { queue(actor, () => toggleChakraMode(actor)); return false; }
  for (const k of kinds) if (VARIANTS[k][ident(item)]) { queue(actor, () => activateVariant(actor, k, ident(item))); return false; }
  if (kind === "yinyang") {
    const own = kinds[0], used = readState(actor, own).yinYangUsed;
    if (used.includes(ident(item))) { ui.notifications.warn(`${item.name} can be cast again only after a full rest.`); return false; }
    if (!readState(actor, own).active) { ui.notifications.warn(`${item.name}: your ${KINDS[own].label} must be active.`); return false; }
    return;
  }
  const needs = kinds.find(k => kind === k || resources.some(target => target.endsWith(KINDS[k].resource)));
  if (needs && !PHASES.includes(ident(item))) {
    const state = readState(actor, needs);
    if (!state.active) { ui.notifications.warn(`${item.name}: activate your ${KINDS[needs].label} first.`); return false; }
    if (needs === "yin" && getLevel(actor, "yin") >= 5) {
      const allies = alliesWithin(actor).filter(token => !isSoulmate(token, "yin"));
      if (allies.length) { ui.notifications.warn(`Alone: allies within 30 ft (${allies.map(t => t.name).join(", ")}) – no Yin Arts until they leave.`); return false; }
    }
  }
  // Yang Seal active: normal jutsu are paid with Yang Chakra instead of Chakra.
  if (kinds.includes("yang") && readState(actor, "yang").active && item?.type === "spell" && item.system?.jutsu && !kind) {
    const rank = String(item.system?.rank ?? "").toLowerCase();
    const cost = (YANG_RANK_COST[rank] ?? 0) + (arr(item.system.jutsu.keywords).includes("combination") ? 5 : 0);
    if (!cost) return;
    const pool = usesOf(find(actor, "yang-chakra"));
    if (pool.value < cost) { ui.notifications.warn(`${item.name} costs ${cost} Yang Chakra while the Yang Seal is active; only ${pool.value} left.`); return false; }
    pendingYang.set(actor.uuid, {item:item.id, cost, chakra:Number(actor.system?.attributes?.chakra?.value ?? 0)});
  }
}
async function postUse(activity) {
  const item = getActivityItem(activity), actor = activity?.actor ?? item?.actor; if (!actor) return;
  const kinds = getSealKinds(actor); if (!kinds.length) return;
  const pending = pendingYang.get(actor.uuid);
  if (pending && pending.item === item?.id) {
    pendingYang.delete(actor.uuid);
    const current = Number(actor.system?.attributes?.chakra?.value ?? 0);
    if (current < pending.chakra) await actor.update({"system.attributes.chakra.value":pending.chakra}, {[INTERNAL]:{seals:true}});
    await changeUses(find(actor, "yang-chakra"), -pending.cost);
    speak(actor, `${esc(item.name)} paid with <strong>${pending.cost} Yang Chakra</strong> instead of Chakra. Dispelling it imposes −2 on the check.`);
  }
  if (itemKind(item) === "yinyang") {
    const own = kinds[0], state = readState(actor, own);
    await writeState(actor, own, {yinYangUsed:[...state.yinYangUsed, ident(item)]}, {sync:false});
    speak(actor, `${esc(item.name)}: the partner with the opposite Seal must spend their reaction and their own resource, otherwise the art fails. Usable again after a full rest.`);
  }
  if (PHASES.includes(ident(item)) && kinds.includes("yin")) await writeState(actor, "yin", {phase:ident(item)});
}

/* ------------------------------------------------------------ */
/* Turns, time, rests                                           */
/* ------------------------------------------------------------ */
async function turnStart(actor) {
  for (const kind of getSealKinds(actor)) {
    const state = readState(actor, kind), level = getLevel(actor, kind); if (!state.active || level < 3) continue;
    if (kind === "yin" && find(actor, "the-avenger")) {
      const allies = alliesWithin(actor).filter(token => !(level >= 5 && find(actor, "inside-the-yin-yang") && isSoulmate(token, "yin")));
      if (!allies.length) { const charges = find(actor, "yin-charges"); if (usesOf(charges).spent > 0) { await changeUses(charges, 1); speak(actor, "The Avenger: no ally within 30 ft – regained 1 Yin Charge."); } }
    }
    if (kind === "yang" && find(actor, "the-savior")) {
      const allies = alliesWithin(actor).filter(token => token.actor?.type !== "npc" || token.actor?.system?.details?.type?.value !== "construct");
      if (allies.length) { const pool = find(actor, "yang-chakra"); const before = usesOf(pool).value; await changeUses(pool, 3 * allies.length); speak(actor, `The Savior: ${allies.length} all${allies.length === 1 ? "y" : "ies"} within 30 ft – regained ${usesOf(pool).value - before} Yang Chakra.`); }
    }
  }
}
async function expire(actor) {
  for (const kind of getSealKinds(actor)) {
    const state = readState(actor, kind), t = now(), patch = {}, notes = [];
    if (state.active && state.until && t >= state.until) { Object.assign(patch, {active:false, until:0, chakraMode:false, chakraModeUntil:0}); notes.push(`${KINDS[kind].label} Release ends.`); }
    else if (state.chakraMode && state.chakraModeUntil && t >= state.chakraModeUntil) { Object.assign(patch, {chakraMode:false, chakraModeUntil:0}); notes.push("Yang Chakra Mode ends."); }
    if (state.variant && state.variantUntil && t >= state.variantUntil) { Object.assign(patch, {variant:"", variantUntil:0, variantBonus:0, variantOrbs:0, yangCharges:0}); notes.push(`${VARIANTS[kind][state.variant]?.label ?? "Variant"} ends.`); }
    if (Object.keys(patch).length) { await writeState(actor, kind, patch); speak(actor, notes.join(" ")); }
  }
}
async function rest(actor, type) {
  for (const kind of getSealKinds(actor)) {
    const state = readState(actor, kind);
    if (type === "full") {
      await writeState(actor, kind, {active:false, until:0, chakraMode:false, chakraModeUntil:0, lockedDice:0, variant:"", variantUntil:0, variantBonus:0, variantOrbs:0, variantsUsed:[], yangCharges:0, yinYangUsed:[]});
      if (kind === "yang") { const pool = find(actor, "yang-chakra"); await changeUses(pool, usesOf(pool).spent); }
    } else {
      await writeState(actor, kind, {active:false, until:0, chakraMode:false, chakraModeUntil:0});
      if (state.lockedDice) await enforceLockedDice(actor, state.lockedDice);
    }
  }
}

/* ------------------------------------------------------------ */
/* UI                                                           */
/* ------------------------------------------------------------ */
function cardMarkup(actor, kind) {
  const def = KINDS[kind], s = readState(actor, kind), level = getLevel(actor, kind), resource = usesOf(find(actor, def.resource));
  const orbs = kind === "yang" ? usesOf(find(actor, "yang-truth-seeking-orbs")) : null;
  const minutes = s.active ? Math.max(0, Math.ceil((s.until - now()) / 60)) : 0;
  const variants = Object.entries(VARIANTS[kind]).filter(([id]) => find(actor, id));
  const allies = s.active ? alliesWithin(actor) : [];
  return `<section class="ys-card" style="--ys-accent:${def.color}">
    <header><strong><i class="fas ${def.icon}"></i> ${def.label} · level ${level}</strong><span class="${s.active ? "on" : ""}">${s.active ? `active · ~${minutes} min` : "inactive"}</span></header>
    <div class="ys-stats">
      <div><span>${kind === "yin" ? "Yin Charges" : "Yang Chakra"}</span><strong>${resource.value} / ${resource.max}</strong></div>
      ${orbs ? `<div><span>Truth-Seeking Orbs</span><strong>${orbs.value} / ${orbs.max}</strong></div>` : ""}
      <div><span>Locked Chakra Dice</span><strong>${s.lockedDice}</strong></div>
      <div><span>Chakra Dice left</span><strong>${availableDice(actor)}</strong></div>
      ${kind === "yin" ? `<div><span>Moon Phase</span><strong>${esc(find(actor, s.phase)?.name ?? "—")}</strong></div>` : ""}
      ${s.variant ? `<div><span>Variant</span><strong>${esc(VARIANTS[kind][s.variant]?.label)}</strong></div>` : ""}
      ${kind === "yang" && s.yangCharges ? `<div><span>Yang Charges</span><strong>${s.yangCharges}</strong></div>` : ""}
    </div>
    ${kind === "yin" && level >= 5 && allies.some(t => !isSoulmate(t, "yin")) ? `<p class="ys-alert">Alone: allies within 30 ft – Yin benefits and arts are suppressed.</p>` : ""}
    <div class="ys-actions">
      <button type="button" data-action="release" data-kind="${kind}"><i class="fas ${def.icon}"></i> ${s.active ? "End Release" : "Seal Release (bonus action)"}</button>
      ${kind === "yang" && level >= 3 ? `<button type="button" data-action="chakra-mode"><i class="fas fa-fire"></i> ${s.chakraMode ? "End Chakra Mode" : "Yang Chakra Mode (action)"}</button>` : ""}
      ${variants.map(([id, v]) => `<button type="button" data-action="variant" data-kind="${kind}" data-variant="${id}" ${s.variantsUsed.includes(id) ? "disabled" : ""}>${v.label}</button>`).join("")}
      ${kind === "yin" && level >= 5 ? `<button type="button" data-action="charge" data-kind="yin">+1 Yin Charge (The Avenger)</button>` : ""}
      ${kind === "yang" && level >= 5 ? `<button type="button" data-action="savior">Save ally (−10 Yang Chakra)</button>` : ""}
      ${kind === "yang" && s.yangCharges ? `<button type="button" data-action="yang-charge">Spend 1 Yang Charge</button>` : ""}
      ${kind === "yang" ? `<button type="button" data-action="dice-recovery">Chakra Dice regained Chakra…</button>` : ""}
    </div>
    <div class="ys-counters">
      ${kind === "yin" ? `<label>Subsumed Wills <input type="number" min="0" data-input="wills" value="${s.wills}"></label><small>+2 Yin Charges each · Alone DC ${5 + s.wills}</small>`
                       : `<label>Bonds <input type="number" min="0" data-input="bonds" value="${s.bonds}"></label><small>+10 Yang Chakra each</small>`}
    </div>
  </section>`;
}
function trackerMarkup(actor) {
  return `<div class="n5eb-seal-tracker" data-seal-root><header class="ys-head"><h2>${esc(actor.name)} — Yin &amp; Yang Seals</h2></header>${getSealKinds(actor).map(kind => cardMarkup(actor, kind)).join("")}</div>`;
}
function bind(app, actor) {
  const root = app.element?.querySelector?.("[data-seal-root]"); if (!root || root.dataset.bound) return; root.dataset.bound = "1";
  root.addEventListener("click", async event => {
    const button = event.target.closest("button[data-action]"); if (!button) return;
    const {action, kind, variant} = button.dataset;
    try {
      if (action === "release") await toggleRelease(actor, kind);
      else if (action === "chakra-mode") await toggleChakraMode(actor);
      else if (action === "variant") await activateVariant(actor, kind, variant);
      else if (action === "charge") { await changeUses(find(actor, "yin-charges"), 1); speak(actor, "The Avenger: +1 Yin Charge."); }
      else if (action === "savior") {
        const pool = find(actor, "yang-chakra"); if (usesOf(pool).value < 10) return ui.notifications.warn("Not enough Yang Chakra.");
        await changeUses(pool, -10); speak(actor, "The Savior: spent 10 Yang Chakra – the ally drops to 1 HP instead of 0.");
      } else if (action === "yang-charge") { const s = readState(actor, "yang"); await writeState(actor, "yang", {yangCharges:Math.max(0, s.yangCharges - 1)}, {sync:false}); }
      else if (action === "dice-recovery") {
        const amount = await foundry.applications.api.DialogV2.prompt({window:{title:"Yang Chakra recovery"}, content:`<label>Chakra regained with Chakra Dice <input type="number" name="amount" min="0" value="0" autofocus></label>`, ok:{callback:(e, b) => Number(b.form.elements.amount.value) || 0}, rejectClose:false});
        if (amount) { const pool = find(actor, "yang-chakra"), before = usesOf(pool).value; await changeUses(pool, 2 * amount); speak(actor, `Yang Chakra +${usesOf(pool).value - before} (twice the ${amount} Chakra regained).`); }
      }
    } catch (error) { console.error(`${MODULE_ID} | seals`, error); ui.notifications.error(error.message); }
  });
  root.addEventListener("change", async event => {
    const input = event.target.dataset.input;
    if (input === "wills") await writeState(actor, "yin", {wills:Number(event.target.value)});
    if (input === "bonds") await writeState(actor, "yang", {bonds:Number(event.target.value)});
  });
}
export function openTracker(actor) {
  actor ??= canvas.tokens?.controlled?.[0]?.actor ?? game.user.character;
  if (!actor || !getSealKinds(actor).length) return ui.notifications.warn("No Yin or Yang Seal character is selected.");
  const existing = windows.get(actor.uuid); if (existing?.rendered) return existing.bringToFront?.();
  const app = createTrackerWindow({window:{title:`Seal Tracker — ${actor.name}`, icon:"fa-solid fa-yin-yang", resizable:true}, position:{width:600, height:"auto"}, classes:["n5eb-tracker-window", "n5eb-seal-window"]},
    () => trackerMarkup(actor), application => bind(application, actor));
  windows.set(actor.uuid, app); app.addEventListener?.("close", () => windows.delete(actor.uuid), {once:true});
  app.render({force:true}); return app;
}
function refreshUi(actor) { const app = windows.get(actor?.uuid); if (app?.rendered) app.render(); if (actor?.sheet?.rendered) actor.sheet.render(false); }
function renderStrip(app, html) {
  const actor = app?.actor ?? app?.document; if (actor?.documentName !== "Actor") return;
  const kinds = getSealKinds(actor); if (!kinds.length) return;
  const root = html?.querySelector ? html : html?.[0]?.querySelector ? html[0] : app.element?.querySelector ? app.element : null;
  if (!root || root.querySelector("[data-seal-strip]")) return;
  const target = root.querySelector(".jutsu-casting-overview") ?? root.querySelector(".sheet-body"); if (!target) return;
  const section = document.createElement("section"); section.className = "n5eb-seal-strip"; section.dataset.sealStrip = "true";
  section.innerHTML = `<button type="button" class="ys-title" data-action="open"><i class="fas fa-yin-yang"></i> Seals</button>` + kinds.map(kind => {
    const def = KINDS[kind], s = readState(actor, kind), r = usesOf(find(actor, def.resource));
    return `<button type="button" class="ys-mini ${s.active ? "on" : ""}" data-kind="${kind}" style="--ys-accent:${def.color}"><span>${def.label}</span><strong>${s.active ? "Active" : "Release"}</strong></button>
      <div class="ys-mini" style="--ys-accent:${def.color}"><span>${kind === "yin" ? "Yin Charges" : "Yang Chakra"}</span><strong>${r.value}/${r.max}</strong></div>`;
  }).join("");
  target.prepend(section);
  section.querySelector('[data-action="open"]').addEventListener("click", () => openTracker(actor));
  for (const button of section.querySelectorAll("button[data-kind]")) button.addEventListener("click", () => queue(actor, () => toggleRelease(actor, button.dataset.kind)));
}

/* ------------------------------------------------------------ */
/* Hooks                                                        */
/* ------------------------------------------------------------ */
Hooks.once("ready", async () => {
  const module = game.modules.get(MODULE_ID);
  if (module) module.api = {...(module.api ?? {}), seals:{openTracker, toggleRelease, toggleChakraMode, activateVariant, readState}};
  for (const actor of game.actors ?? []) if (actor.isOwner) for (const kind of getSealKinds(actor)) await queue(actor, () => syncActor(actor, kind));
});
Hooks.on("dnd5e.preUseActivity", activity => preUse(activity));
Hooks.on("dnd5e.postUseActivity", activity => {
  const item = getActivityItem(activity), actor = activity?.actor ?? item?.actor;
  if (actor && getSealKinds(actor).length) queue(actor, () => postUse(activity)).catch(error => console.error(`${MODULE_ID} | seals`, error));
});
Hooks.on("dnd5e.restCompleted", (actor, result) => { if (actor?.isOwner && getSealKinds(actor).length) queue(actor, () => rest(actor, result?.type)); });
Hooks.on("updateWorldTime", () => { if (game.user.isGM) for (const actor of game.actors ?? []) if (getSealKinds(actor).length) queue(actor, () => expire(actor)); });
Hooks.on("updateCombat", (combat, changes, options, userId) => {
  if (!game.user.isGM || userId !== game.user.id || (!Object.hasOwn(changes, "turn") && !Object.hasOwn(changes, "round"))) return;
  const actor = combat.combatant?.actor; if (actor && getSealKinds(actor).length) queue(actor, () => turnStart(actor));
});
Hooks.on("updateItem", (item, changes, options, userId) => {
  if (userId !== game.user.id || options?.[INTERNAL] || item.type !== "classmod" || !item.parent) return;
  const kind = Object.entries(KINDS).find(([, def]) => def.classMod === ident(item))?.[0];
  if (kind) queue(item.parent, () => syncActor(item.parent, kind));
});
for (const hook of ["createItem", "deleteItem", "updateItem"]) Hooks.on(hook, (item, ...args) => {
  const actor = item?.parent; if (actor?.documentName !== "Actor" || !getSealKinds(actor).length) return;
  const userId = args.at(-1);
  if (hook === "createItem" && userId === game.user.id && item.type === "classmod") {
    const kind = Object.entries(KINDS).find(([, def]) => def.classMod === ident(item))?.[0];
    if (kind) queue(actor, () => syncActor(actor, kind));
  }
  const app = windows.get(actor.uuid); if (app?.rendered) app.render();
});
Hooks.on("updateActor", actor => { const app = windows.get(actor?.uuid); if (app?.rendered) app.render(); });
Hooks.on("getActorSheetHeaderButtons", (sheet, buttons) => {
  const actor = sheet.actor ?? sheet.document; if (!getSealKinds(actor).length) return;
  buttons.unshift({label:"Seals", class:"n5eb-seal-tracker-button", icon:"fas fa-yin-yang", onclick:() => openTracker(actor)});
});
Hooks.on("renderActorSheet", renderStrip);
Hooks.on("renderCharacterActorSheet", renderStrip);
Hooks.on("renderApplicationV2", renderStrip);

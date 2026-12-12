import {createTrackerWindow} from "./tracker-window.js";

/*
 * Mangekyo Redux (Homebrewery, Kuma1562) automation.
 * - Mangekyo activation: bonus action, 10 minutes per activation, 60 minutes per long rest.
 * - Malefic Awakening budget (scale value + 30 with EMS + 20 restricted with Mastered Mangekyo).
 * - Malefic Burn: added on art use, threshold (+ Malefic Prodigy), rest recovery, Darkness and blindness.
 * - Susanoo manifestation: Susanoo HP, damage reduction, damage threshold, stacking, restore-half.
 */
const MODULE_ID = "n5eb-classmod-library";
const CLASSMOD_ID = "mangekyo-redux";
const TRACKER_FLAG = "mangekyoReduxTracker";
const TRACKER_VERSION = 1;
const INTERNAL = MODULE_ID;
const ICON = `modules/${MODULE_ID}/assets/mangekyo-redux.svg`;
const MANGEKYO_EFFECT_FLAG = "mangekyoReduxActiveEffect";
const SUSANOO_EFFECT_FLAG = "mangekyoReduxSusanooEffect";
const AWAKENING = {1:70, 2:100, 3:130, 4:150, 5:170};
const THRESHOLD = {1:10, 2:15, 3:20, 4:25, 5:30};
const ACTIVATION_SECONDS = 600;
const SUSANOO_SECONDS = 60;
const MINUTES_PER_LONG_REST = 60;
const FAMILY_LABELS = {amaterasu:"Amaterasu", kamui:"Kamui", tsukuyomi:"Tsukuyomi", telekinesis:"Telekinesis", susanoo:"Susanoo"};
const windows = new Map();
const queues = new Map();

/* ------------------------------------------------------------ */
/* Helpers                                                      */
/* ------------------------------------------------------------ */
const arr = value => value ? (Array.isArray(value) ? value : Array.from(value)) : [];
const esc = value => foundry.utils.escapeHTML(String(value ?? ""));
const clamp = (value, min, max) => Math.min(max, Math.max(min, Number(value) || 0));
const flag = (document, key) => document?.getFlag?.(MODULE_ID, key) ?? document?.flags?.[MODULE_ID]?.[key];
const now = () => Number(game.time?.worldTime ?? 0);
function queue(actor, task) {
  const key = actor?.uuid ?? actor?.id; if (!key) return Promise.resolve().then(task);
  const current = (queues.get(key) ?? Promise.resolve()).catch(() => {}).then(task);
  queues.set(key, current); return current.finally(() => { if (queues.get(key) === current) queues.delete(key); });
}
export function getClassMod(actor) { return arr(actor?.items).find(item => item.type === "classmod" && item.system?.identifier === CLASSMOD_ID) ?? null; }
export function getLevel(actor) { return clamp(getClassMod(actor)?.system?.levels ?? 0, 0, 5); }
const prof = actor => Math.max(0, Number(actor?.system?.attributes?.prof ?? 0));
const has = (actor, identifier) => arr(actor?.items).some(item => item.system?.identifier === identifier);
const isMangekyoItem = item => flag(item, "classMod") === CLASSMOD_ID;
const getActivityItem = activity => activity?.item ?? activity?.parent?.item ?? null;
function abilityMod(actor, key) {
  const ability = actor?.system?.abilities?.[key] ?? {};
  return Number.isFinite(Number(ability.mod)) ? Number(ability.mod) : Math.floor((Number(ability.value ?? 10) - 10) / 2);
}
function speakerContent(actor, html) { return ChatMessage.create({speaker:ChatMessage.getSpeaker({actor}), content:`<p><strong>${esc(actor.name)} — Mangekyo:</strong> ${html}</p>`}); }

/* ------------------------------------------------------------ */
/* Tracker state                                                */
/* ------------------------------------------------------------ */
function defaultSusanoo() { return {form:"", name:"", tier:0, hp:0, max:0, dr:0, threshold:0, sizeSteps:0, until:0}; }
function defaultTracker() {
  return {version:TRACKER_VERSION, active:false, activeUntil:0, minutesUsed:0, burn:0, darkness:0, overThreshold:false,
    shortRestUsed:false, longRestUsed:false, ems:false, masteredArt:"", blind:false, lockedOut:false, susanoo:defaultSusanoo()};
}
function normalize(value = {}) {
  const base = {...defaultTracker(), ...value};
  const s = {...defaultSusanoo(), ...(value.susanoo ?? {})};
  return {
    version:TRACKER_VERSION, active:Boolean(base.active), activeUntil:Number(base.activeUntil) || 0,
    minutesUsed:clamp(base.minutesUsed, 0, MINUTES_PER_LONG_REST), burn:Math.max(0, Math.floor(Number(base.burn) || 0)),
    darkness:clamp(Math.floor(Number(base.darkness) || 0), 0, 100), overThreshold:Boolean(base.overThreshold),
    shortRestUsed:Boolean(base.shortRestUsed), longRestUsed:Boolean(base.longRestUsed), ems:Boolean(base.ems),
    masteredArt:Object.hasOwn(FAMILY_LABELS, base.masteredArt) ? base.masteredArt : "", blind:Boolean(base.blind),
    lockedOut:Boolean(base.lockedOut),
    susanoo:{form:String(s.form ?? ""), name:String(s.name ?? ""), tier:Math.max(0, Number(s.tier) || 0), hp:Math.max(0, Math.floor(Number(s.hp) || 0)),
      max:Math.max(0, Math.floor(Number(s.max) || 0)), dr:Math.max(0, Number(s.dr) || 0), threshold:Math.max(0, Number(s.threshold) || 0),
      sizeSteps:Math.max(0, Number(s.sizeSteps) || 0), until:Number(s.until) || 0}
  };
}
export function readTracker(actor) { return normalize(actor?.getFlag?.(MODULE_ID, TRACKER_FLAG) ?? {}); }
async function writeTracker(actor, patch = {}, {effects = true, render = true} = {}) {
  if (!actor?.isOwner) return readTracker(actor);
  const current = readTracker(actor);
  const next = normalize({...current, ...patch, susanoo:{...current.susanoo, ...(patch.susanoo ?? {})}});
  if (JSON.stringify(actor.getFlag(MODULE_ID, TRACKER_FLAG) ?? null) !== JSON.stringify(next)) {
    await actor.update({[`flags.${MODULE_ID}.${TRACKER_FLAG}`]:next}, {[INTERNAL]:{mangekyo:true}});
  }
  if (effects) await syncEffects(actor, next);
  if (render) refreshUi(actor);
  return next;
}

/* ------------------------------------------------------------ */
/* Budget, threshold, art values                                */
/* ------------------------------------------------------------ */
export function getBudget(actor, state = readTracker(actor)) {
  const level = getLevel(actor);
  const base = (AWAKENING[level] ?? 0) + (state.ems ? 30 : 0);
  const owned = arr(actor?.items).filter(isMangekyoItem);
  const cost = item => Math.max(0, Number(flag(item, "awakeningCost") ?? 0));
  const spent = owned.reduce((total, item) => total + cost(item), 0);
  const restrictedMax = level >= 3 && state.masteredArt ? 20 : 0;
  const familySpent = owned.filter(item => flag(item, "artFamily") === state.masteredArt && item.system?.identifier !== state.masteredArt)
    .reduce((total, item) => total + cost(item), 0);
  const restrictedUsed = Math.min(restrictedMax, familySpent);
  return {base, spent, restrictedMax, restrictedUsed, restrictedRemaining:restrictedMax - restrictedUsed, remaining:base - (spent - restrictedUsed)};
}
export function getThreshold(actor, state = readTracker(actor)) {
  const level = getLevel(actor);
  const prodigy = has(actor, "malefic-prodigy") ? Math.floor(Math.max(0, getBudget(actor, state).remaining) / 5) : 0;
  return (THRESHOLD[level] ?? 0) + prodigy;
}
export function artValues(actor) { const level = getLevel(actor), p = prof(actor); return {save:12 + level + p, attack:2 * p + level}; }
async function ensureArtValues(actor) {
  const classMod = getClassMod(actor); if (!classMod || !actor.isOwner) return;
  const values = artValues(actor), updates = {};
  const expected = {
    "system.save.formula":"12+@classmods.mangekyo-redux.levels+@prof", "system.save.value":String(values.save), "system.save.scaling":"",
    "system.attackBonus.formula":"2*@prof+@classmods.mangekyo-redux.levels", "system.attackBonus.value":String(values.attack), "system.attackBonus.scaling":""
  };
  for (const [path, value] of Object.entries(expected)) if (String(foundry.utils.getProperty(classMod, path) ?? "") !== value) updates[path] = value;
  if (Object.keys(updates).length) await classMod.update(updates, {[INTERNAL]:{mangekyo:true}});
}

/* ------------------------------------------------------------ */
/* Effects                                                      */
/* ------------------------------------------------------------ */
async function upsertEffect(actor, flagKey, data) {
  const existing = arr(actor.effects).find(effect => flag(effect, flagKey));
  if (!data) { if (existing) await existing.delete({[INTERNAL]:{mangekyo:true}}); return; }
  data.flags = {[MODULE_ID]:{[flagKey]:true}};
  if (!existing) await actor.createEmbeddedDocuments("ActiveEffect", [data], {[INTERNAL]:{mangekyo:true}});
  else if (existing.name !== data.name || existing.disabled || JSON.stringify(existing.changes ?? []) !== JSON.stringify(data.changes ?? [])) await existing.update(data, {[INTERNAL]:{mangekyo:true}});
}
async function syncEffects(actor, state = readTracker(actor)) {
  if (!actor?.isOwner) return;
  const present = Boolean(getClassMod(actor));
  await upsertEffect(actor, MANGEKYO_EFFECT_FLAG, present && state.active ? {name:"Mangekyo Sharingan", img:ICON, disabled:false, transfer:false, changes:[], statuses:[]} : null);
  const s = state.susanoo;
  const susanoo = present && s.form && s.hp > 0 ? {
    name:`Susanoo — ${s.name || "Manifestation"}`, img:ICON, disabled:false, transfer:false, statuses:[],
    changes:s.dr ? [{key:"system.traits.dm.amount.ALL", mode:CONST.ACTIVE_EFFECT_MODES.ADD, value:String(-s.dr), priority:30}] : []
  } : null;
  await upsertEffect(actor, SUSANOO_EFFECT_FLAG, susanoo);
}

/* ------------------------------------------------------------ */
/* Mangekyo activation                                          */
/* ------------------------------------------------------------ */
export async function toggleMangekyo(actor) {
  if (!actor || !getClassMod(actor)) return ui.notifications.warn("No Mangekyo Redux character is selected.");
  const state = readTracker(actor);
  if (state.active) return writeTracker(actor, {active:false, activeUntil:0});
  if (state.blind) return ui.notifications.error(`${actor.name} is permanently blind – the Mangekyo is lost.`);
  if (state.lockedOut) return ui.notifications.warn(`${actor.name}: the Eternal Mangekyo shut itself off. Reduce Burn below ${2 * getThreshold(actor, state)} first.`);
  if (state.minutesUsed >= MINUTES_PER_LONG_REST) return ui.notifications.warn(`${actor.name}: the Mangekyo has already been used for 1 hour since the last long rest.`);
  const next = await writeTracker(actor, {active:true, activeUntil:now() + ACTIVATION_SECONDS, minutesUsed:Math.min(MINUTES_PER_LONG_REST, state.minutesUsed + 10)});
  speakerContent(actor, `Mangekyo Sharingan activated (10 minutes, ${MINUTES_PER_LONG_REST - next.minutesUsed} of 60 minutes left until the next long rest). Sharingan abilities: +2 uses while active.`);
  return next;
}

/* ------------------------------------------------------------ */
/* Burn                                                         */
/* ------------------------------------------------------------ */
export async function addBurn(actor, amount, reason = "") {
  amount = Math.max(0, Math.floor(Number(amount) || 0)); if (!amount) return readTracker(actor);
  const state = readTracker(actor), burn = state.burn + amount, threshold = getThreshold(actor, state), patch = {burn};
  let warning = "";
  if (state.ems) {
    if (burn > 2 * threshold && !state.lockedOut) {
      Object.assign(patch, {lockedOut:true, active:false, activeUntil:0});
      warning = ` Burn exceeds twice the threshold (${2 * threshold}): the Eternal Mangekyo deactivates itself; Mangekyo and Sharingan are unavailable until Burn drops below ${2 * threshold}.`;
    }
  } else if (burn > threshold && !state.overThreshold) {
    patch.overThreshold = true;
    warning = ` <strong>Burn threshold (${threshold}) exceeded</strong> – Burn can no longer be reduced until a full rest; the excess turns into Darkness.`;
  }
  const next = await writeTracker(actor, patch);
  speakerContent(actor, `+${amount} Burn${reason ? ` (${esc(reason)})` : ""}. Burn ${next.burn}/${threshold}.${warning}`);
  return next;
}

/* ------------------------------------------------------------ */
/* Susanoo                                                      */
/* ------------------------------------------------------------ */
async function manifestSusanoo(actor, item) {
  const form = flag(item, "susanooForm"); if (!form) return;
  const state = readTracker(actor), level = getLevel(actor);
  const bonus = has(actor, "unbreakable-susanoo") ? 3 * level : 0;
  const stacked = has(actor, "stacked-susanoo") && state.susanoo.hp > 0 && state.susanoo.tier === form.tier - 1;
  const hp = form.hp + (stacked ? state.susanoo.hp : 0);
  await writeTracker(actor, {susanoo:{form:form.key, name:item.name, tier:form.tier, hp, max:hp, dr:form.dr + bonus, threshold:form.threshold + bonus, sizeSteps:form.sizeSteps, until:now() + SUSANOO_SECONDS}});
  speakerContent(actor, `${esc(item.name)}: ${hp} Susanoo HP, DR ${form.dr + bonus}, damage threshold ${form.threshold + bonus}${form.sizeSteps ? `, counts as ${form.sizeSteps} size${form.sizeSteps > 1 ? "s" : ""} larger` : ""}.${stacked ? " Stacked Susanoo: previous Susanoo HP carried over." : ""}`);
  return stacked;
}
export async function endSusanoo(actor, reason = "") {
  const state = readTracker(actor); if (!state.susanoo.form) return;
  await writeTracker(actor, {susanoo:defaultSusanoo()});
  if (reason) speakerContent(actor, `Susanoo ends (${esc(reason)}).`);
}
export async function restoreSusanoo(actor) {
  const state = readTracker(actor), s = state.susanoo; if (!s.form) return ui.notifications.warn("No Susanoo is manifested.");
  const item = arr(actor.items).find(i => i.system?.identifier === s.form);
  const chakra = Math.ceil(Number(item?.system?.chakra?.cost ?? 0) / 2), burn = Math.ceil(Number(flag(item, "burnCost") ?? 0) / 2);
  const current = Number(actor.system?.attributes?.chakra?.value ?? 0);
  if (current < chakra) return ui.notifications.warn(`Restoring the Susanoo needs ${chakra} Chakra.`);
  await actor.update({"system.attributes.chakra.value":current - chakra}, {[INTERNAL]:{mangekyo:true}});
  await writeTracker(actor, {susanoo:{hp:Math.min(s.max, s.hp + Math.floor(s.max / 2))}});
  await addBurn(actor, burn, "restore Susanoo");
}

/* ------------------------------------------------------------ */
/* Art usage                                                    */
/* ------------------------------------------------------------ */
function checkArtUse(activity) {
  const item = getActivityItem(activity), actor = activity?.actor ?? item?.actor;
  if (!actor || !isMangekyoItem(item) || !flag(item, "maleficArt")) return;
  const state = readTracker(actor);
  if (state.blind) { ui.notifications.error(`${actor.name} is blind – Mangekyo arts are lost.`); return false; }
  if (state.lockedOut) { ui.notifications.warn(`${actor.name}: the Eternal Mangekyo is shut off until Burn drops below ${2 * getThreshold(actor, state)}.`); return false; }
  if (!state.active) { ui.notifications.warn(`${item.name}: activate the Mangekyo Sharingan first (bonus action).`); return false; }
}
async function processArtUse(activity) {
  const item = getActivityItem(activity), actor = activity?.actor ?? item?.actor;
  if (!actor || !isMangekyoItem(item)) return;
  if (flag(item, "mangekyoController")) return toggleMangekyo(actor);
  if (!flag(item, "maleficArt")) return;
  const state = readTracker(actor);
  let burn = Math.max(0, Number(flag(item, "burnCost") ?? 0)), chakraRefund = 0, extraChakra = 0;
  const notes = [];
  if (flag(item, "blazeRelease")) {
    if (has(actor, "kagutsuchi-ii")) notes.push("cast as a jutsu via Kagutsuchi II (no Amaterasu cost, no Malefic keyword)");
    else { burn += 3; extraChakra += 9; notes.push("Amaterasu cost paid (+9 Chakra, +3 Burn)"); }
  }
  if (flag(item, "tortureDoublesBurn")) {
    const torture = await foundry.applications.api.DialogV2.confirm({window:{title:item.name}, content:"<p>Use <strong>Torture</strong>? (Burn cost doubles.)</p>", rejectClose:false});
    if (torture) { burn *= 2; notes.push("Torture – double Burn"); }
  }
  if (flag(item, "susanooForm")) {
    const stacked = await manifestSusanoo(actor, item);
    if (stacked) { chakraRefund += Math.floor(Number(item.system?.chakra?.cost ?? 0) / 2); burn = Math.ceil(burn / 2); notes.push("Stacked Susanoo – half cost"); }
  }
  if (getLevel(actor) >= 3 && state.masteredArt && flag(item, "artFamily") === state.masteredArt) {
    chakraRefund += 2; burn = Math.max(0, burn - 1); notes.push("Mastered Mangekyo (−2 Chakra, −1 Burn)");
  }
  const chakraChange = chakraRefund - extraChakra;
  if (chakraChange) {
    const chakra = actor.system?.attributes?.chakra ?? {};
    const value = clamp(Number(chakra.value ?? 0) + chakraChange, 0, Number(chakra.max ?? 9999));
    await actor.update({"system.attributes.chakra.value":value}, {[INTERNAL]:{mangekyo:true}});
  }
  if (burn) await addBurn(actor, burn, [item.name, ...notes].join(" · "));
  else if (notes.length) speakerContent(actor, `${esc(item.name)}: ${esc(notes.join(" · "))}.`);
}

/* ------------------------------------------------------------ */
/* Talent validation                                            */
/* ------------------------------------------------------------ */
function validateCreate(item, data, options) {
  const actor = item?.parent;
  if (actor?.documentName !== "Actor" || !isMangekyoItem(item) || item.type === "classmod") return;
  if (options?.isAdvancement || options?.[INTERNAL]) return;
  const cost = Math.max(0, Number(flag(item, "awakeningCost") ?? 0));
  const prerequisites = arr(flag(item, "prerequisites"));
  if (!cost && !prerequisites.length) return;
  if (!getClassMod(actor)) { ui.notifications.warn(`${item.name} requires the Mangekyo Redux class mod.`); return false; }
  if (has(actor, item.system?.identifier)) { ui.notifications.warn(`${item.name} is already owned.`); return false; }
  const level = getLevel(actor), minimum = Number(flag(item, "minimumClassModLevel") ?? 1);
  if (level < minimum) { ui.notifications.warn(`${item.name} requires Mangekyo Redux level ${minimum}.`); return false; }
  const state = readTracker(actor);
  const missing = prerequisites.filter(id => id === "eternal-mangekyo" ? !state.ems : !has(actor, id));
  if (missing.length) { ui.notifications.warn(`${item.name} is missing prerequisites: ${missing.join(", ")}.`); return false; }
  const budget = getBudget(actor, state);
  const family = flag(item, "artFamily");
  const available = budget.remaining + (family && family === state.masteredArt && item.system?.identifier !== state.masteredArt ? budget.restrictedRemaining : 0);
  if (cost > available) { ui.notifications.warn(`${item.name} costs ${cost} Malefic Awakening; only ${available} remain.`); return false; }
}

/* ------------------------------------------------------------ */
/* Rests and time                                               */
/* ------------------------------------------------------------ */
async function handleRest(actor, type) {
  if (!getClassMod(actor)) return;
  const state = readTracker(actor), threshold = getThreshold(actor, state), con = Math.max(0, abilityMod(actor, "con"));
  const patch = {}, notes = [];
  let burn = state.burn;
  if (type === "short") {
    if (state.ems || (!state.overThreshold && !state.shortRestUsed)) {
      burn = Math.max(0, burn - con); if (!state.ems) patch.shortRestUsed = true;
      notes.push(`short rest: −${state.burn - burn} Burn`);
    }
  } else if (type === "long") {
    Object.assign(patch, {minutesUsed:0, active:false, activeUntil:0, shortRestUsed:false});
    if (state.ems || (!state.overThreshold && !state.longRestUsed)) {
      burn = Math.floor(burn / 2); if (!state.ems) patch.longRestUsed = true;
      notes.push(`long rest: Burn halved`);
    }
  } else if (type === "full") {
    Object.assign(patch, {minutesUsed:0, active:false, activeUntil:0, shortRestUsed:false, longRestUsed:false, overThreshold:false});
    if (state.overThreshold && !state.ems) {
      const gained = Math.floor(Math.max(0, burn - threshold) / 2);
      if (gained) { patch.darkness = Math.min(100, state.darkness + gained); notes.push(`+${gained} Darkness (now ${patch.darkness}/100)`); }
      if (patch.darkness >= 100) { patch.blind = true; patch.susanoo = defaultSusanoo(); notes.push("<strong>100 Darkness: permanently blind – Mangekyo and Sharingan are lost.</strong>"); }
    }
    burn = 0; notes.push("full rest: Burn cleared");
  }
  patch.burn = burn;
  if (state.ems && state.lockedOut && burn < 2 * threshold) { patch.lockedOut = false; notes.push("Eternal Mangekyo available again"); }
  if (!state.ems && state.overThreshold && burn <= threshold && type !== "full") notes.push("Burn stays locked until a full rest");
  await writeTracker(actor, patch);
  if (notes.length) speakerContent(actor, notes.join(" · "));
}
async function expireTimers(actor) {
  const state = readTracker(actor), t = now(), patch = {};
  if (state.active && state.activeUntil && t >= state.activeUntil) Object.assign(patch, {active:false, activeUntil:0});
  if (state.susanoo.form && state.susanoo.until && t >= state.susanoo.until) patch.susanoo = defaultSusanoo();
  if (Object.keys(patch).length) {
    await writeTracker(actor, patch);
    speakerContent(actor, [patch.active === false ? "Mangekyo Sharingan ends (10 minutes)." : "", patch.susanoo ? "Susanoo ends (1 minute)." : ""].filter(Boolean).join(" "));
  }
}

/* ------------------------------------------------------------ */
/* UI                                                           */
/* ------------------------------------------------------------ */
function bar(value, max, danger = false) {
  const pct = max ? clamp(value / max * 100, 0, 100) : 0;
  return `<div class="mr-bar${danger ? " danger" : ""}"><span style="width:${pct}%"></span></div>`;
}
function trackerMarkup(actor) {
  const s = readTracker(actor), b = getBudget(actor, s), threshold = getThreshold(actor, s), level = getLevel(actor), values = artValues(actor);
  const remainingMinutes = s.active ? Math.max(0, Math.ceil((s.activeUntil - now()) / 60)) : 0;
  const families = Object.keys(FAMILY_LABELS).filter(key => has(actor, key === "susanoo" ? "ribcage-manifestation" : key));
  const susanoo = s.susanoo;
  return `<div class="n5eb-mangekyo-tracker" data-mangekyo-root>
    <header class="mr-head"><img src="${ICON}" alt=""><div><h2>${esc(actor.name)}</h2><p>Mangekyo Redux level ${level} · Malefic DC ${values.save} · Malefic attack +${values.attack}</p></div></header>
    ${s.blind ? `<p class="mr-alert">Permanently blind (100 Darkness): the Mangekyo and the Sharingan are lost.</p>` : ""}
    <section class="mr-card"><header><strong>Mangekyo Sharingan</strong><span class="${s.active ? "on" : ""}">${s.active ? `active · ~${remainingMinutes} min left` : "inactive"}</span></header>
      <p>${MINUTES_PER_LONG_REST - s.minutesUsed} of 60 minutes left until the next long rest.${s.lockedOut ? " <strong>Eternal Mangekyo shut off (Burn too high).</strong>" : ""}</p>
      <div class="mr-actions"><button type="button" data-action="toggle"><i class="fas fa-eye"></i> ${s.active ? "Deactivate" : "Activate (bonus action)"}</button></div></section>
    <section class="mr-card"><header><strong>Malefic Burn</strong><span class="${s.overThreshold ? "danger" : ""}">${s.burn} / ${threshold}${s.ems ? ` (EMS shut-off at ${2 * threshold})` : ""}</span></header>
      ${bar(s.burn, s.ems ? 2 * threshold : threshold, s.overThreshold || s.lockedOut)}
      <small>${s.overThreshold ? "Threshold exceeded: no Burn recovery until a full rest; half the excess becomes Darkness." : `Short rest: −CON (${s.ems ? "every rest" : s.shortRestUsed ? "used" : "available"}) · Long rest: halve (${s.ems ? "every rest" : s.longRestUsed ? "used" : "available"}) · Full rest: clear.`}</small></section>
    <section class="mr-card"><header><strong>Darkness</strong><span class="${s.darkness >= 75 ? "danger" : ""}">${s.darkness} / 100</span></header>${bar(s.darkness, 100, s.darkness >= 75)}
      <small>${s.ems ? "Eternal Mangekyo: no Darkness can be gained." : "Permanent. At 100 the character goes blind."}</small></section>
    <section class="mr-card"><header><strong>Malefic Awakening</strong><span>${b.remaining} / ${b.base}${b.restrictedMax ? ` · Mastered: ${b.restrictedRemaining}/${b.restrictedMax}` : ""}</span></header>${bar(b.spent - b.restrictedUsed, b.base)}
      <small>${b.spent} points spent on owned arts and talents. Unspent points raise the Burn threshold by 1 per 5 (Malefic Prodigy).</small></section>
    <section class="mr-card"><header><strong>Susanoo</strong><span>${susanoo.form ? esc(susanoo.name) : "not manifested"}</span></header>
      ${susanoo.form ? `${bar(susanoo.hp, susanoo.max)}<p>${susanoo.hp} / ${susanoo.max} Susanoo HP · DR ${susanoo.dr} · threshold ${susanoo.threshold}${susanoo.sizeSteps ? ` · +${susanoo.sizeSteps} size` : ""}</p>
      <div class="mr-actions"><button type="button" data-action="restore-susanoo"><i class="fas fa-heart"></i> Restore half (half cost)</button><button type="button" data-action="end-susanoo"><i class="fas fa-xmark"></i> End</button></div>` : "<small>Use a Susanoo art to manifest it. Damage below the threshold is ignored; Susanoo HP absorb damage first.</small>"}</section>
    <section class="mr-card"><header><strong>Options</strong></header>
      <label><input type="checkbox" data-input="ems" ${s.ems ? "checked" : ""} ${level < 3 ? "disabled" : ""}> Eternal Mangekyo Sharingan obtained (level 3, eyes implanted)</label>
      <label>Mastered Mangekyo art <select data-input="mastered" ${level < 3 ? "disabled" : ""}><option value="">—</option>${families.map(key => `<option value="${key}" ${s.masteredArt === key ? "selected" : ""}>${FAMILY_LABELS[key]}</option>`).join("")}</select></label>
      ${game.user.isGM ? `<div class="mr-gm"><label>Burn <input type="number" min="0" data-input="burn" value="${s.burn}"></label><label>Darkness <input type="number" min="0" max="100" data-input="darkness" value="${s.darkness}"></label><button type="button" data-action="save-gm"><i class="fas fa-floppy-disk"></i> Save (GM)</button><button type="button" data-action="reset"><i class="fas fa-rotate-left"></i> Reset</button></div>` : ""}
    </section></div>`;
}
function bindTracker(app, actor) {
  const root = app.element?.querySelector?.("[data-mangekyo-root]"); if (!root || root.dataset.bound) return; root.dataset.bound = "1";
  root.addEventListener("click", async event => {
    const action = event.target.closest("button[data-action]")?.dataset.action; if (!action) return;
    try {
      if (action === "toggle") await toggleMangekyo(actor);
      else if (action === "restore-susanoo") await restoreSusanoo(actor);
      else if (action === "end-susanoo") await endSusanoo(actor, "ended manually");
      else if (action === "save-gm" && game.user.isGM) {
        const burn = Number(root.querySelector('[data-input="burn"]').value), darkness = Number(root.querySelector('[data-input="darkness"]').value);
        await writeTracker(actor, {burn, darkness, blind:darkness >= 100, overThreshold:!readTracker(actor).ems && burn > getThreshold(actor)});
      } else if (action === "reset" && game.user.isGM) await writeTracker(actor, defaultTracker());
    } catch (error) { console.error(`${MODULE_ID} | Mangekyo tracker`, error); ui.notifications.error(error.message); }
  });
  root.addEventListener("change", async event => {
    const input = event.target.dataset.input;
    if (input === "ems") await writeTracker(actor, event.target.checked ? {ems:true, darkness:0, overThreshold:false} : {ems:false});
    if (input === "mastered") await writeTracker(actor, {masteredArt:event.target.value});
  });
}
export function openTracker(actor) {
  actor ??= canvas.tokens?.controlled?.[0]?.actor ?? game.user.character;
  if (!actor || !getClassMod(actor)) return ui.notifications.warn("No Mangekyo Redux character is selected.");
  const key = actor.uuid; const existing = windows.get(key);
  if (existing?.rendered) return existing.bringToFront?.();
  const app = createTrackerWindow({window:{title:`Mangekyo Tracker — ${actor.name}`, icon:"fa-solid fa-eye", resizable:true}, position:{width:560, height:"auto"}, classes:["n5eb-tracker-window", "n5eb-mangekyo-window"]},
    () => trackerMarkup(actor), application => bindTracker(application, actor));
  windows.set(key, app); app.addEventListener?.("close", () => windows.delete(key), {once:true});
  app.render({force:true}); return app;
}
function refreshUi(actor) {
  const app = windows.get(actor?.uuid); if (app?.rendered) app.render();
  actor?.sheet?.rendered && actor.sheet.render(false);
}
function renderStrip(app, html) {
  const actor = app?.actor ?? app?.document; if (actor?.documentName !== "Actor" || !getClassMod(actor)) return;
  const root = html?.querySelector ? html : html?.[0]?.querySelector ? html[0] : app.element?.querySelector ? app.element : null;
  if (!root || root.querySelector("[data-mangekyo-strip]")) return;
  const target = root.querySelector(".jutsu-casting-overview") ?? root.querySelector(".sheet-body"); if (!target) return;
  const s = readTracker(actor), b = getBudget(actor, s), threshold = getThreshold(actor, s);
  const section = document.createElement("section"); section.className = "n5eb-mangekyo-strip"; section.dataset.mangekyoStrip = "true";
  section.innerHTML = `<button type="button" class="mr-title" data-action="open"><i class="fas fa-eye"></i> Mangekyo</button>
    <button type="button" class="mr-mini ${s.active ? "on" : ""}" data-action="toggle"><span>Status</span><strong>${s.blind ? "Blind" : s.active ? "Active" : "Inactive"}</strong></button>
    <div class="mr-mini ${s.overThreshold ? "danger" : ""}"><span>Burn</span><strong>${s.burn}/${threshold}</strong></div>
    <div class="mr-mini"><span>Darkness</span><strong>${s.darkness}</strong></div>
    <div class="mr-mini"><span>Awakening</span><strong>${b.remaining}/${b.base}</strong></div>
    <div class="mr-mini"><span>Susanoo</span><strong>${s.susanoo.form ? `${s.susanoo.hp}/${s.susanoo.max}` : "—"}</strong></div>`;
  target.prepend(section);
  section.querySelector('[data-action="open"]').addEventListener("click", () => openTracker(actor));
  section.querySelector('[data-action="toggle"]').addEventListener("click", () => toggleMangekyo(actor));
}

/* ------------------------------------------------------------ */
/* Hooks                                                        */
/* ------------------------------------------------------------ */
Hooks.once("ready", async () => {
  const module = game.modules.get(MODULE_ID);
  if (module) module.api = {...(module.api ?? {}), mangekyo:{openTracker, toggleMangekyo, addBurn, endSusanoo, restoreSusanoo, readTracker, getBudget, getThreshold}};
  for (const actor of game.actors ?? []) if (actor.isOwner && getClassMod(actor)) await queue(actor, async () => { await ensureArtValues(actor); await syncEffects(actor); });
});
Hooks.on("preCreateItem", (item, data, options) => validateCreate(item, data, options));
Hooks.on("dnd5e.preUseActivity", activity => checkArtUse(activity));
Hooks.on("dnd5e.postUseActivity", activity => {
  const item = getActivityItem(activity), actor = activity?.actor ?? item?.actor;
  if (actor && isMangekyoItem(item)) queue(actor, () => processArtUse(activity)).catch(error => { console.error(`${MODULE_ID} | Mangekyo art`, error); ui.notifications.error(`Mangekyo tracking failed: ${error.message}`); });
});
Hooks.on("dnd5e.restCompleted", (actor, result) => { if (actor?.isOwner && getClassMod(actor)) queue(actor, () => handleRest(actor, result?.type)); });
Hooks.on("updateWorldTime", () => {
  if (!game.user.isGM) return;
  for (const actor of game.actors ?? []) if (getClassMod(actor)) queue(actor, () => expireTimers(actor));
});
Hooks.on("createItem", (item, options, userId) => { if (userId === game.user.id && item.type === "classmod" && item.system?.identifier === CLASSMOD_ID && item.parent) queue(item.parent, () => ensureArtValues(item.parent)); });
Hooks.on("updateItem", (item, changes, options, userId) => { if (userId === game.user.id && !options?.[INTERNAL] && item.type === "classmod" && item.system?.identifier === CLASSMOD_ID && item.parent) queue(item.parent, () => ensureArtValues(item.parent)); });
Hooks.on("updateActor", (actor, changes, options, userId) => {
  if (userId !== game.user.id || options?.[INTERNAL] || !getClassMod(actor)) return;
  if (foundry.utils.hasProperty(changes, "system.details") || foundry.utils.hasProperty(changes, "system.attributes.prof")) queue(actor, () => ensureArtValues(actor));
  const s = readTracker(actor);
  if (s.susanoo.form && s.susanoo.hp <= 0) queue(actor, () => endSusanoo(actor, "Susanoo HP reduced to 0"));
});
// Susanoo damage threshold and Susanoo HP absorb incoming damage before temporary and normal HP.
Hooks.on("preUpdateActor", (actor, changes, options, userId) => {
  if (userId !== game.user.id || options?.[INTERNAL] || !getClassMod(actor)) return;
  const s = readTracker(actor).susanoo; if (!s.form || s.hp <= 0) return;
  const hp = actor.system?.attributes?.hp ?? {};
  const curHp = Number(hp.value ?? 0), curTemp = Number(hp.temp ?? 0);
  const newHp = Number(foundry.utils.getProperty(changes, "system.attributes.hp.value") ?? curHp);
  const newTemp = Number(foundry.utils.getProperty(changes, "system.attributes.hp.temp") ?? curTemp);
  const damage = Math.max(0, curHp - newHp) + Math.max(0, curTemp - newTemp);
  if (damage <= 0 || newHp > curHp || newTemp > curTemp) return;
  const state = readTracker(actor);
  if (damage < s.threshold) {
    foundry.utils.setProperty(changes, "system.attributes.hp.value", curHp);
    foundry.utils.setProperty(changes, "system.attributes.hp.temp", curTemp);
    ui.notifications.info(`${actor.name}: ${damage} damage is below the Susanoo damage threshold (${s.threshold}).`);
    return;
  }
  const absorbed = Math.min(s.hp, damage), remaining = damage - absorbed;
  const tempLoss = Math.min(curTemp, remaining);
  foundry.utils.setProperty(changes, "system.attributes.hp.temp", curTemp - tempLoss);
  foundry.utils.setProperty(changes, "system.attributes.hp.value", Math.max(0, curHp - (remaining - tempLoss)));
  foundry.utils.setProperty(changes, `flags.${MODULE_ID}.${TRACKER_FLAG}`, normalize({...state, susanoo:{...s, hp:s.hp - absorbed}}));
  ui.notifications.info(`${actor.name}'s Susanoo absorbed ${absorbed} damage${s.hp - absorbed <= 0 ? " and collapses" : ""}.`);
});
// Keep an open tracker window in sync when arts/talents are added or removed or the actor changes.
for (const hook of ["createItem", "deleteItem", "updateItem"]) Hooks.on(hook, item => {
  const app = windows.get(item?.parent?.uuid); if (app?.rendered) app.render();
});
Hooks.on("updateActor", actor => { const app = windows.get(actor?.uuid); if (app?.rendered) app.render(); });
Hooks.on("getActorSheetHeaderButtons", (sheet, buttons) => {
  const actor = sheet.actor ?? sheet.document; if (!getClassMod(actor)) return;
  const s = readTracker(actor);
  buttons.unshift({label:`Burn ${s.burn}/${getThreshold(actor, s)}`, class:"n5eb-mangekyo-tracker-button", icon:"fas fa-eye", onclick:() => openTracker(actor)});
});
Hooks.on("renderActorSheet", renderStrip);
Hooks.on("renderCharacterActorSheet", renderStrip);
Hooks.on("renderApplicationV2", renderStrip);

#!/usr/bin/env python3
"""Build data/mangekyo-redux.json from docs/Mangekyo-Redux-source.md (Homebrewery source).

Rules text comes from the source; mechanics (costs, burn, prerequisites, Susanoo values)
are declared in the tables below. Run:  python3 tools/build_mangekyo_redux.py
"""
import hashlib, html, json, re, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SOURCE = ROOT / "docs" / "Mangekyo-Redux-source.md"
OUT = ROOT / "data" / "mangekyo-redux.json"
MOD = "n5eb-classmod-library"
CM = "mangekyo-redux"
PACK = "Compendium.world.n5eb-custom-class-mods.Item."
ICON = f"modules/{MOD}/assets/mangekyo-redux.svg"
COLOR = "#b3122e"
VERSION = sys.argv[1] if len(sys.argv) > 1 else "0.20.0"


def hid(key):
    return hashlib.md5(f"{CM}:{key}".encode()).hexdigest()[:16]


def slug(name):
    return re.sub(r"[^a-z0-9]+", "-", name.lower().replace("&", "and")).strip("-")


# ----------------------------------------------------------------------------------
# Source parsing: every heading (### talent / #### art) becomes a block of markdown.
# ----------------------------------------------------------------------------------
def parse_sections(text):
    sections = {}
    current = None
    for line in text.splitlines():
        m = re.match(r"^(#{2,5})\s+\**\*?([^*#]+?)\**\*?\s*$", line.strip())
        if m:
            level = len(m.group(1))
            name = m.group(2).strip().rstrip(":")
            current = (level, name)
            sections.setdefault(current, [])
            continue
        if current:
            sections[current].append(line)
    return sections


def md_to_html(lines):
    out, para, items = [], [], []

    def inline(t):
        t = html.escape(t, quote=False)
        t = re.sub(r"\*\*(.+?)\*\*", r"<strong>\1</strong>", t)
        t = re.sub(r"\*(.+?)\*", r"<em>\1</em>", t)
        return t

    def flush_para():
        if para:
            out.append("<p>" + inline(" ".join(para)) + "</p>")
            para.clear()

    def flush_items():
        if items:
            out.append("<ul>" + "".join(f"<li>{inline(i)}</li>" for i in items) + "</ul>")
            items.clear()

    for raw in lines:
        line = raw.strip()
        if (not line or line.startswith("\\") or line.startswith("{{") or line.startswith("}}")
                or line.startswith("![") or line.startswith("<!--") or line.startswith("Use --")
                or line == "<br>" or line.startswith(":")):
            flush_para(); flush_items(); continue
        line = line.replace("<br>", "").strip()
        bullet = re.match(r"^>?-\s*(.*)$", line)
        if bullet:
            flush_para()
            if items and not bullet.group(1).strip():
                continue
            items.append(bullet.group(1).strip()); continue
        if line.startswith(">") and items:
            items[-1] += " " + line.lstrip("> ").strip(); continue
        if items:
            # continuation of a wrapped bullet line in the source
            if not re.match(r"^\*\*", line):
                items[-1] += " " + line; continue
            flush_items()
        para.append(line)
        if re.match(r"^\*\*[^*]+:\*\*", line):
            flush_para()
    flush_para(); flush_items()
    return "".join(out)


SECTIONS = parse_sections(SOURCE.read_text(encoding="utf-8"))


def text(level, name):
    for (lv, nm), lines in SECTIONS.items():
        if lv == level and nm.lower() == name.lower():
            return lines
    raise KeyError(f"{'#'*level} {name} not found in source")


def desc(*parts):
    """parts: (level, name) tuples or raw html strings."""
    chunks = []
    for p in parts:
        chunks.append(p if isinstance(p, str) else md_to_html(text(*p)))
    return "".join(chunks)


# ----------------------------------------------------------------------------------
# Item factories
# ----------------------------------------------------------------------------------
def base_flags(category, **extra):
    flags = {"managed": True, "category": category, "classMod": CM, "contentVersion": VERSION}
    flags.update({k: v for k, v in extra.items() if v is not None})
    return flags


def feat(name, description, folder, *, identifier=None, activation="none", **flags):
    identifier = identifier or slug(name)
    return {
        "_id": hid(identifier), "name": name, "type": "feat", "img": ICON, "folder": FOLDERS[folder]["_id"],
        "system": {
            "description": {"value": description, "chat": ""},
            "source": {"custom": "Mangekyo Redux Class Mod", "rules": "n5eb", "book": "Homebrew"},
            "activation": {"type": activation, "cost": 1 if activation not in ("none", "") else None, "condition": ""},
            "uses": {"value": None, "max": "", "per": None, "recovery": "", "prompt": True},
            "type": {"value": "classmod", "subtype": "", "nestedsubtype": ""},
            "requirements": "Mangekyo Redux", "prerequisites": {"level": None}, "identifier": identifier,
        },
        "effects": [], "sort": 0, "ownership": {"default": 0},
        "flags": {MOD: base_flags("feature", **flags)},
    }


def art(name, description, folder, *, identifier=None, activation="action", chakra=0, burn=0,
        rng=None, action_type="util", damage=None, save=None, keywords=("ninjutsu",), jtype="ninjutsu",
        family=None, **flags):
    identifier = identifier or slug(name)
    item = {
        "_id": hid(identifier), "name": name, "type": "spell", "img": ICON, "folder": FOLDERS[folder]["_id"],
        "system": {
            "description": {"value": description, "chat": ""},
            "source": {"custom": "Mangekyo Redux Class Mod", "rules": "n5eb", "book": "Homebrew"},
            "activation": {"type": activation, "cost": 1 if activation not in ("special", "none") else None, "condition": ""},
            "duration": {"value": "", "units": "inst"},
            "target": {"value": "", "width": None, "units": "", "type": "", "prompt": True},
            "range": {"value": rng, "long": None, "units": "ft" if rng else "self"},
            "uses": {"value": None, "max": "", "per": None, "recovery": "", "prompt": True},
            "ability": "art", "actionType": action_type,
            "damage": {"parts": [list(damage)] if damage else [], "versatile": ""},
            "formula": "",
            "save": {"ability": save or "", "dc": None, "scaling": "art"},
            "level": 0, "rank": "e", "school": "trs",
            "preparation": {"mode": "prepared", "prepared": False},
            "attack": {"bonus": "", "flat": False},
            "properties": [], "identifier": identifier,
            "jutsu": {"components": ["cm"], "keywords": list(keywords), "countsKnown": False, "ability": "", "type": jtype},
            "chakra": {"cost": str(chakra), "scaling": {"mode": "none", "value": 0},
                       "special": f"Malefic Art: {chakra} Chakra, {burn} Burn." if burn else ""},
            "method": "spell", "prepared": 0, "sourceItem": f"classmod:{CM}",
        },
        "effects": [], "sort": 0, "ownership": {"default": 0},
        "flags": {"n5eb": {"classmodArt": {"classmod": CM}},
                  MOD: base_flags("art", maleficArt=True, burnCost=burn, artFamily=family, **flags)},
    }
    return item


# ----------------------------------------------------------------------------------
# Folders
# ----------------------------------------------------------------------------------
FOLDER_DEFS = [
    ("root", "Mangekyo Redux", None), ("core", "Core Features", "root"), ("amaterasu", "Amaterasu", "root"),
    ("blaze", "Blaze Release", "amaterasu"), ("kamui", "Kamui", "root"), ("tsukuyomi", "Tsukuyomi", "root"),
    ("telekinesis", "Telekinesis", "root"), ("susanoo", "Susanoo", "root"), ("mastered", "Mastered Sharingan", "root"),
]
FOLDERS = {}
for key, name, parent in FOLDER_DEFS:
    FOLDERS[key] = {"_id": hid(f"folder:{key}"), "name": name, "type": "Item",
                    "folder": FOLDERS[parent]["_id"] if parent else None, "sorting": "a", "sort": 0,
                    "color": COLOR, "description": "", "flags": {MOD: {"managed": True, "classMod": CM, "folderKey": key}}}

items = []
add = items.append

# ---------------- Core features ----------------
add(feat("Mangekyo Sharingan", desc((3, "Mangekyo Sharingan")), "core", activation="bonus", mangekyoController=True))
add(feat("Malefic Arts / Talents", desc((3, "Malefic Arts / Talents")), "core", identifier="malefic-arts-talents"))
add(feat("Malefic Burn", desc((3, "Malefic Burn")), "core"))
add(feat("Malefic Prodigy", desc((3, "Malefic Prodigy")), "core"))
add(feat("Susanoo Arts", desc((2, "Susanoo")), "core", identifier="susanoo-arts"))
add(feat("Eternal Mangekyo Sharingan", desc((3, "Eternal Mangekyo Sharingan"),
         "<p><em>Automation: tick “Eternal Mangekyo” in the Mangekyo tracker once the eyes have been implanted.</em></p>"),
         "core"))
add(feat("Mastered Mangekyo", desc((3, "Mastered Mangekyo"),
         "<p><em>Automation: choose the mastered art in the Mangekyo tracker. The 20 bonus points can only pay for that art's talents; its Chakra cost is reduced by 2 and its Burn by 1.</em></p>"),
         "core"))
CORE_L1 = ["mangekyo-sharingan", "malefic-arts-talents", "malefic-burn", "malefic-prodigy"]

# ---------------- Amaterasu ----------------
add(art("Amaterasu", desc((4, "Amaterasu"), (2, "Amaterasu")), "amaterasu", activation="special", chakra=9, burn=3,
        keywords=("ninjutsu", "clash", "fire-release"), family="amaterasu", awakeningCost=18, prerequisites=[]))
BLAZE = []
for name, act, rng, atype, dmg, save in [
    ("Blaze Release: Amaterasu!", "action", 60, "save", ("3d10 + 3", "fire"), "dex"),
    ("Blaze Release: Flame Blade", "action", 20, "rsak", ("2d10", "fire"), None),
    ("Blaze Release: Onyx Infusion", "bonus", None, "util", ("2d8", "fire"), None),
    ("Blaze Release: Honoikazuchi", "reaction", None, "util", None, None),
    ("Blaze Release: Black Wall", "action", 30, "save", ("4d12", "fire"), "con"),
]:
    i = art(name, desc((4, name), (3, "Blaze Release")), "blaze", activation=act, chakra=4, burn=0, rng=rng,
            action_type=atype, damage=dmg, save=save, keywords=("hijutsu", "ninjutsu", "fire-release", "clash"),
            family="amaterasu", blazeRelease=True, grantedBy="kagutsuchi-i")
    BLAZE.append(i); add(i)
talents = [
    ("Kagutsuchi I", 6, ["amaterasu"]), ("Kagutsuchi II", 6, ["amaterasu", "kagutsuchi-i"]),
    ("Kagutsuchi III", 6, ["amaterasu", "kagutsuchi-ii"]), ("Dominating Flame I", 6, ["amaterasu"]),
    ("Dominating Flame II", 6, ["amaterasu", "dominating-flame-i"]), ("Eternal Flame", 6, ["amaterasu"]),
    ("Weaponized Flames", 6, ["amaterasu", "kagutsuchi-ii"]),
]
for name, cost, pre in talents:
    f = feat(name, desc((3, name)), "amaterasu", awakeningCost=cost, prerequisites=pre, artFamily="amaterasu")
    if name == "Kagutsuchi I":
        f["system"]["advancement"] = {"blaze": {"_id": hid("adv:kagutsuchi-blaze"), "type": "ItemGrant",
            "configuration": {"items": [{"uuid": PACK + b["_id"], "optional": False} for b in BLAZE], "optional": False, "spell": None},
            "value": {}, "level": 0, "title": "Blaze Release", "hint": ""}}
    add(f)

# ---------------- Kamui ----------------
add(art("Kamui", desc((4, "Kamui")), "kamui", chakra=15, burn=2, family="kamui", awakeningCost=18, prerequisites=[]))
for name, cost, pre, active in [
    ("Short Range Kamui I", 6, ["kamui"], None), ("Short Range Kamui II", 6, ["kamui", "short-range-kamui-i"], ("special", None, "save", None, "dex")),
    ("Defensive Kamui", 6, ["kamui", "short-range-kamui-i"], ("reaction", None, "util", None, None)),
    ("Long Ranged Kamui I", 6, ["kamui"], ("action", 90, "save", ("10d8", "force"), "dex")),
    ("Long Ranged Kamui II", 6, ["kamui", "long-ranged-kamui-i"], None),
    ("Reflexive Kamui I", 6, ["kamui", "long-ranged-kamui-i"], ("reaction", 90, "util", None, None)),
    ("Reflexive Kamui II", 6, ["kamui", "long-ranged-kamui-i"], ("reaction", 90, "util", None, None)),
]:
    extra = "<p><em>Defensive Kamui:</em> while using it, you are vulnerable to damage from creatures that hold their action to attack you from inside your Kamui.</p>" if name == "Defensive Kamui" else ""
    if active:
        act, rng, atype, dmg, save = active
        add(art(name, desc((3, name), extra), "kamui", activation=act, chakra=15, burn=2, rng=rng, action_type=atype,
                damage=dmg, save=save, family="kamui", talent=True, awakeningCost=cost, prerequisites=pre))
    else:
        add(feat(name, desc((3, name)), "kamui", awakeningCost=cost, prerequisites=pre, artFamily="kamui"))

# ---------------- Tsukuyomi ----------------
add(art("Tsukuyomi", desc((4, "Tsukuyomi")), "tsukuyomi", chakra=14, burn=3, rng=60, action_type="save", save="wis",
        keywords=("genjutsu", "visual"), jtype="genjutsu", family="tsukuyomi", awakeningCost=18, prerequisites=[],
        tortureDoublesBurn=True))
for name, cost in [("Informative Genjutsu", 7), ("Layered Tsukuyomi", 7), ("Unaware Tsukuyomi", 7)]:
    add(feat(name, desc((3, name)), "tsukuyomi", awakeningCost=cost, prerequisites=["tsukuyomi"], artFamily="tsukuyomi"))
add(art("Ochiru Tsuki", desc((3, "Ochiru Tsuki")), "tsukuyomi", chakra=14, burn=3, rng=60, action_type="save",
        damage=("8d10", "psychic"), save="wis", keywords=("genjutsu", "visual"), jtype="genjutsu", family="tsukuyomi",
        talent=True, awakeningCost=7, prerequisites=["tsukuyomi"]))
add(art("Tsukuhito", desc((3, "Tsukuhito")), "tsukuyomi", activation="bonus", chakra=14, burn=3, rng=60,
        keywords=("genjutsu", "visual"), jtype="genjutsu", family="tsukuyomi", talent=True, awakeningCost=7,
        prerequisites=["tsukuyomi"]))
add(art("Kotoamatsukami", desc((4, "Kotoamatsukami"), (3, "Kotoamatsukami")), "tsukuyomi", chakra=30, burn=10, rng=30,
        action_type="save", save="wis", keywords=("genjutsu", "visual", "unaware"), jtype="genjutsu", family="tsukuyomi",
        talent=True, awakeningCost=7, prerequisites=["tsukuyomi"]))

# ---------------- Telekinesis ----------------
add(art("Telekinesis", desc((4, "Telekinesis")), "telekinesis", chakra=9, burn=3, keywords=("ninjutsu", "bukijutsu"),
        family="telekinesis", awakeningCost=20, prerequisites=[]))
add(art("Velocity", desc((3, "Velocity"), "<p><em>Automation: each use adds 3 Burn (one damage-die step). Use it again for more steps.</em></p>"),
        "telekinesis", activation="bonus", chakra=0, burn=3, family="telekinesis", talent=True, awakeningCost=8,
        prerequisites=["telekinesis"]))
add(art("Weapon Storm", desc((3, "Weapon Storm")), "telekinesis", chakra=9, burn=3, rng=60, action_type="save", save="dex",
        family="telekinesis", talent=True, awakeningCost=8, prerequisites=["telekinesis"]))
add(art("Steel Torrent", desc((3, "Steel Torrent")), "telekinesis", activation="reaction", chakra=9, burn=3,
        family="telekinesis", talent=True, awakeningCost=8, prerequisites=["telekinesis"]))
add(feat("Reshaped Steel", desc((3, "Reshaped Steel")), "telekinesis", awakeningCost=8, prerequisites=["telekinesis"], artFamily="telekinesis"))
add(feat("Martial Telekinesis", desc((3, "Martial Telekinesis")), "telekinesis", awakeningCost=8,
         prerequisites=["telekinesis", "reshaped-steel"], artFamily="telekinesis"))

# ---------------- Susanoo ----------------
NOTE = desc((5, "Susanoo Hit Points"), (5, "Damage Threshold"))
FORMS = [  # name, chakra, burn, hp, dr, threshold, sizeSteps, awakening, prerequisites
    ("Ribcage Manifestation", 8, 2, 40, 5, 5, 0, 0, []),
    ("Skeletal Manifestation", 12, 3, 60, 10, 10, 1, 10, ["ribcage-manifestation"]),
    ("Partial Manifestation", 16, 4, 80, 15, 15, 2, 10, ["skeletal-manifestation"]),
    ("Armored Manifestation", 20, 5, 100, 20, 20, 2, 10, ["partial-manifestation"]),
    ("Full Body Manifestation", 24, 6, 120, 25, 25, 3, 10, ["armored-manifestation", "eternal-mangekyo"]),
]
for tier, (name, ch, burn, hp, dr, thr, size, cost, pre) in enumerate(FORMS, start=1):
    parts = [(4, name)]
    if tier > 1: parts.append((3, name))
    add(art(name, desc(*parts, NOTE), "susanoo", activation="bonus", chakra=ch, burn=burn, family="susanoo",
            susanooForm={"key": slug(name), "tier": tier, "hp": hp, "dr": dr, "threshold": thr, "sizeSteps": size},
            awakeningCost=cost or None, prerequisites=pre, minimumClassModLevel=2, susanooArt=True))
for name, cost, pre in [
    ("Susanoo Brawler", 6, ["ribcage-manifestation"]), ("Susanoo Brawler II", 6, ["ribcage-manifestation", "susanoo-brawler"]),
    ("Susanoo Weapon", 6, ["partial-manifestation"]), ("Susanoo Weapon II", 6, ["armored-manifestation", "susanoo-weapon"]),
    ("Winged Susanoo", 6, ["full-body-manifestation"]), ("Unbreakable Susanoo", 6, ["ribcage-manifestation"]),
    ("Stacked Susanoo", 6, ["skeletal-manifestation"]), ("Stacked Susanoo II", 6, ["full-body-manifestation"]),
    ("Susanoo accompaniment", 6, ["partial-manifestation"]), ("Reflexive Susanoo", 6, ["skeletal-manifestation"]),
    ("Susanoo Arrow", 6, ["armored-manifestation"]),
]:
    add(feat(name.replace("accompaniment", "Accompaniment"), desc((3, name)), "susanoo", identifier=slug(name),
             awakeningCost=cost, prerequisites=pre, artFamily="susanoo", minimumClassModLevel=2))

# ---------------- Mastered Sharingan ----------------
for name, cost, pre in [
    ("Eye of Insight II", 2, ["eye-of-insight"]), ("Sharingan Adaptation II", 4, ["sharingan-adaptation"]),
    ("Aggressive Foresight II", 4, ["aggressive-foresight"]), ("Genjutsu Counter III", 4, ["genjutsu-counter-2"]),
    ("Sharingan Dodge IV", 6, ["sharingan-dodge-3"]), ("Copy Wheel III", 7, ["copy-wheel-2"]),
    ("Aggressive Augmentation III", 8, ["aggressive-jutsu-augmentation-2"]), ("Hypnotic Eye III", 8, ["hypnotic-eye-2"]),
]:
    add(feat(name, desc((3, name)), "mastered", awakeningCost=cost, prerequisites=pre,
             artFamily="sharingan"))

# ---------------- Class mod item ----------------
by_id = {i["system"]["identifier"]: i for i in items}
def grant(ident_list, level, key):
    return {"_id": hid(f"adv:{key}"), "type": "ItemGrant",
            "configuration": {"items": [{"uuid": PACK + by_id[x]["_id"], "optional": False} for x in ident_list],
                              "optional": False, "spell": None},
            "value": {}, "level": level, "title": "", "hint": ""}
def scale(identifier, title, values):
    return {"_id": hid(f"adv:{identifier}"), "type": "ScaleValue",
            "configuration": {"identifier": identifier, "type": "number", "distance": {"units": ""},
                              "scale": {str(k): {"value": v} for k, v in values.items()}},
            "value": {}, "title": title, "hint": ""}

classmod = {
    "_id": hid("classmod"), "name": "Mangekyo Redux", "type": "classmod", "img": ICON, "folder": FOLDERS["root"]["_id"],
    "system": {
        "description": {"value": "<p>Mangekyo Redux class mod (Homebrewery, Kuma1562). Levels: 1 (character level 8), 2 (10), 3 (13), 4 (15), 5 (18).</p>"
                         "<p>Malefic Awakening total: 70 / 100 / 130 / 150 / 170. Burn threshold: 10 / 15 / 20 / 25 / 30.</p>"
                         "<p><strong>Malefic Art Save DC</strong> = 12 + class mod level + Proficiency. "
                         "<strong>Malefic Art Attack</strong> = 2 × Proficiency + class mod level.</p>"
                         "<p>Open the <strong>Mangekyo tracker</strong> from the sheet header to activate the Mangekyo, track Burn, Darkness, Susanoo and the Awakening budget.</p>", "chat": ""},
        "source": {"custom": "Mangekyo Redux Class Mod", "rules": "n5eb", "book": "Homebrew"},
        "identifier": CM, "levels": 1,
        "advancement": {
            "grant1": grant(CORE_L1, 1, "grant1"),
            "grant2": grant(["susanoo-arts", "ribcage-manifestation"], 2, "grant2"),
            "grant3": grant(["eternal-mangekyo-sharingan", "mastered-mangekyo"], 3, "grant3"),
            "awakening": scale("malefic-awakening", "Malefic Awakening Points", {1: 70, 2: 100, 3: 130, 4: 150, 5: 170}),
            "threshold": scale("burn-threshold", "Burn Threshold", {1: 10, 2: 15, 3: 20, 4: 25, 5: 30}),
        },
        "save": {"formula": "12+@classmods.mangekyo-redux.levels+@prof", "value": "12+@classmods.mangekyo-redux.levels+@prof", "scaling": ""},
        "attackBonus": {"formula": "2*@prof+@classmods.mangekyo-redux.levels", "value": "2*@prof+@classmods.mangekyo-redux.levels", "scaling": ""},
        "color": COLOR,
    },
    "effects": [], "sort": 0, "ownership": {"default": 0},
    "flags": {MOD: {"managed": True, "category": "classmod", "contentVersion": VERSION,
                    "minimumCharacterLevels": {"1": 8, "2": 10, "3": 13, "4": 15, "5": 18}}},
}
items.insert(0, classmod)

ids = [i["_id"] for i in items]
assert len(ids) == len(set(ids)), "duplicate ids"
idents = [i["system"]["identifier"] for i in items]
assert len(idents) == len(set(idents)), "duplicate identifiers"
known = set(idents) | {"eternal-mangekyo", "eye-of-insight", "sharingan-adaptation", "aggressive-foresight", "genjutsu-counter-2",
                       "sharingan-dodge-3", "copy-wheel-2", "aggressive-jutsu-augmentation-2", "hypnotic-eye-2"}
for i in items:
    for p in i["flags"][MOD].get("prerequisites", []) or []:
        assert p in known, f"{i['name']}: unknown prerequisite {p}"
bundle = {"id": CM, "version": VERSION, "label": "Mangekyo Redux", "folders": list(FOLDERS.values()), "items": items}
OUT.write_text(json.dumps(bundle, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
print(f"wrote {OUT.relative_to(ROOT)}: {len(items)} items, {len(FOLDERS)} folders")

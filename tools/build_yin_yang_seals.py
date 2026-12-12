#!/usr/bin/env python3
"""Build data/yin-yang-seals.json from a snapshot of the N5eB system class mod items.

The snapshot (tools/source/system-yin-yang-seals.json) keeps Yin Seal, Yang Seal and
Yin-Yang Release available even if the system authors remove them from their compendium.
Run:  python3 tools/build_yin_yang_seals.py [version]
"""
import hashlib, json, re, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SNAPSHOT = ROOT / "tools" / "source" / "system-yin-yang-seals.json"
OUT = ROOT / "data" / "yin-yang-seals.json"
MOD = "n5eb-classmod-library"
VERSION = sys.argv[1] if len(sys.argv) > 1 else "0.20.1"
PACK = "Compendium.world.n5eb-custom-class-mods.Item."
COLORS = {"yin-seal": "#7b4fd6", "yang-seal": "#f2c14e", "yin-yang-release": "#9aa0b4"}
FORMULAS = {
    "yin-seal": ("10+floor(@details.level/2)+@prof", "floor(@details.level/2)+@classmods.yin-seal.levels+@prof"),
    "yang-seal": ("10+floor(@details.level/2)+@prof", "floor(@details.level/2)+@classmods.yang-seal.levels+@prof"),
}
# Yin-Yang Arts use both casters' class mod levels and proficiency bonuses. The art is cast by one actor,
# so the partner is assumed to match the caster (own level and proficiency counted twice).
YY_SAVE = "6 + 2 * (@classmods.yin-seal.levels + @classmods.yang-seal.levels) + 2 * @prof"
YY_ATTACK = "2 * (@classmods.yin-seal.levels + @classmods.yang-seal.levels) + 2 * @prof"


def hid(key):
    return hashlib.md5(f"seals:{key}".encode()).hexdigest()[:16]


snapshot = json.loads(SNAPSHOT.read_text(encoding="utf-8"))["items"]
ids = {item["_id"] for item in snapshot}

folders, folder_ids = [], {}
def folder(key, name, parent=None, color="#6f6aa8"):
    fid = hid(f"folder:{key}")
    folders.append({"_id": fid, "name": name, "type": "Item", "folder": folder_ids.get(parent), "sorting": "a", "sort": 0,
                    "color": color, "description": "", "flags": {MOD: {"managed": True, "classMod": "yin-yang-seals", "folderKey": key}}})
    folder_ids[key] = fid
folder("root", "Yin & Yang Seals")
for cm, label in (("yin-seal", "Yin Seal"), ("yang-seal", "Yang Seal"), ("yin-yang-release", "Yin-Yang Release")):
    folder(cm, label, "root", COLORS[cm])
    folder(f"{cm}:features", "Class Mod Features", cm, COLORS[cm])
    folder(f"{cm}:arts", "Arts", cm, COLORS[cm])

def rewrite(text):
    # Point compendium links at our world pack copy.
    return re.sub(r"Compendium\.n5eb\.classmod\.Item\.([A-Za-z0-9]{16})",
                  lambda m: PACK + m.group(1) if m.group(1) in ids else m.group(0), text)

items = []
for source in snapshot:
    item = json.loads(rewrite(json.dumps(source)))
    cm = (item.get("flags", {}).get("n5eb", {}).get("classmodCompendium") or {}).get("classmod")
    is_art = bool(item.get("flags", {}).get("n5eb", {}).get("classmodArt")) or item["type"] == "spell"
    category = "classmod" if item["type"] == "classmod" else ("art" if is_art else "feature")
    item["folder"] = folder_ids[cm if item["type"] == "classmod" else f"{cm}:{'arts' if is_art else 'features'}"]
    item.setdefault("flags", {})[MOD] = {"managed": True, "category": category, "classMod": cm, "contentVersion": VERSION,
                                          "copiedFrom": f"Compendium.n5eb.classmod.Item.{source['_id']}"}
    stats = item.get("_stats", {})
    for key in ("compendiumSource", "duplicateSource", "exportSource"):
        stats.pop(key, None)
    item["ownership"] = {"default": 0}
    if item["type"] == "classmod" and cm in FORMULAS:
        save, attack = FORMULAS[cm]
        # The system reads `value`; the snapshot only carried `formula`, which made DC and attack show 0.
        item["system"]["save"] = {"formula": save, "value": save, "scaling": ""}
        item["system"]["attackBonus"] = {"formula": attack, "value": attack, "scaling": ""}
    if cm == "yin-yang-release" and item["type"] == "spell":
        for activity in (item["system"].get("activities") or {}).values():
            if activity.get("save"):
                activity["save"]["dc"] = {"calculation": "", "formula": YY_SAVE}
            if activity.get("attack"):
                activity["attack"]["bonus"] = YY_ATTACK
                activity["attack"]["flat"] = True
        desc = item["system"]["description"]
        desc["value"] = desc.get("value", "") + ("<p><em>Automation: the Yin-Yang save DC and attack count the caster's "
                                                 "own class mod level and proficiency twice (partner assumed equal). "
                                                 "Adjust the roll if the partner differs.</em></p>")
    items.append(item)

items.sort(key=lambda i: (i["type"] != "classmod", i["name"]))
assert len({i["_id"] for i in items}) == len(items)
OUT.write_text(json.dumps({"id": "yin-yang-seals", "version": VERSION, "label": "Yin & Yang Seals", "folders": folders, "items": items},
                          indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
print(f"wrote {OUT.relative_to(ROOT)}: {len(items)} items, {len(folders)} folders")

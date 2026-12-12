import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const bundle=JSON.parse(readFileSync(new URL('../data/yin-yang-seals.json',import.meta.url)));
const ids=new Set(bundle.items.map(i=>i._id)), byIdent=new Map(bundle.items.map(i=>[i.system.identifier,i]));
test('Yin and Yang Seal class mods carry art DC and attack values, not only formulas',()=>{
  for(const id of ['yin-seal','yang-seal']){
    const cm=byIdent.get(id); assert.equal(cm.type,'classmod');
    assert.equal(cm.system.save.value,'10+floor(@details.level/2)+@prof');
    assert.equal(cm.system.attackBonus.value,`floor(@details.level/2)+@classmods.${id}.levels+@prof`);
  }
});
test('all class mod links point at the world pack copy',()=>{
  const text=JSON.stringify(bundle.items);
  assert.ok(!/Compendium\.n5eb\.classmod\.Item/.test(text.replaceAll(/"copiedFrom":"[^"]+"/g,'')));
  for(const m of text.matchAll(/Compendium\.world\.n5eb-custom-class-mods\.Item\.([A-Za-z0-9]{16})/g)) assert.ok(ids.has(m[1]),m[1]);
});
test('Yin-Yang Arts use their own save DC formula',()=>{
  const art=bundle.items.find(i=>i.name==='Yin-Yang Release: Six-Paths: Chibaku Tensei');
  const save=Object.values(art.system.activities).find(a=>a.save).save;
  assert.equal(save.dc.calculation,''); assert.match(save.dc.formula,/@classmods\.yin-seal\.levels/);
});

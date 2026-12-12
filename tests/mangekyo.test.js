import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const bundle=JSON.parse(readFileSync(new URL('../data/mangekyo-redux.json',import.meta.url)));
const items=bundle.items, M='n5eb-classmod-library';
const byIdent=new Map(items.map(i=>[i.system.identifier,i])), ids=new Set(items.map(i=>i._id));
const f=(i,k)=>i.flags[M][k];
test('Mangekyo Redux class mod uses the Homebrewery progression and Malefic formulas',()=>{
  const cm=byIdent.get('mangekyo-redux');
  assert.equal(cm.type,'classmod');
  assert.deepEqual(Object.values(cm.system.advancement.awakening.configuration.scale).map(v=>v.value),[70,100,130,150,170]);
  assert.deepEqual(Object.values(cm.system.advancement.threshold.configuration.scale).map(v=>v.value),[10,15,20,25,30]);
  assert.equal(cm.system.save.formula,'12+@classmods.mangekyo-redux.levels+@prof');
  assert.equal(cm.system.attackBonus.formula,'2*@prof+@classmods.mangekyo-redux.levels');
  assert.deepEqual(f(cm,'minimumCharacterLevels'),{1:8,2:10,3:13,4:15,5:18});
});
test('every granted item and folder reference resolves inside the bundle',()=>{
  const folders=new Set(bundle.folders.map(x=>x._id));
  for(const item of items){
    assert.ok(folders.has(item.folder),item.name);
    for(const adv of Object.values(item.system.advancement??{})) for(const ref of adv.configuration?.items??[]) assert.ok(ids.has(ref.uuid.split('.').pop()),`${item.name} -> ${ref.uuid}`);
  }
});
test('art costs match the source',()=>{
  const expect={amaterasu:[18,9,3],kamui:[18,15,2],tsukuyomi:[18,14,3],telekinesis:[20,9,3],kotoamatsukami:[7,30,10],'ribcage-manifestation':[undefined,8,2],'full-body-manifestation':[10,24,6]};
  for(const [id,[awakening,chakra,burn]] of Object.entries(expect)){
    const i=byIdent.get(id); assert.equal(f(i,'awakeningCost'),awakening,id); assert.equal(i.system.chakra.cost,String(chakra),id); assert.equal(f(i,'burnCost'),burn,id);
  }
  assert.deepEqual(f(byIdent.get('full-body-manifestation'),'susanooForm'),{key:'full-body-manifestation',tier:5,hp:120,dr:25,threshold:25,sizeSteps:3});
});
test('Kagutsuchi I grants the five Blaze Release arts',()=>{
  const refs=Object.values(byIdent.get('kagutsuchi-i').system.advancement).flatMap(a=>a.configuration.items.map(r=>r.uuid.split('.').pop()));
  assert.equal(refs.length,5);
  for(const id of refs) assert.ok(f(items.find(i=>i._id===id),'blazeRelease'));
});

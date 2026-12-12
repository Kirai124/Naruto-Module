import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const merge=(a,b)=>{const o=structuredClone(a);for(const [k,v] of Object.entries(b??{})){o[k]=v&&typeof v==='object'&&!Array.isArray(v)&&o[k]&&typeof o[k]==='object'?merge(o[k],v):structuredClone(v);}return o;};
globalThis.Hooks={on(){},once(){}};
globalThis.foundry={utils:{mergeObject:(a,b)=>merge(a,b),escapeHTML:s=>s}};
globalThis.game={combat:null,time:{worldTime:0}};
const E=await import('../scripts/enten.js');
const state=patch=>E.normalize(merge(E.defaultTracker(),patch));
test('Kuro: extras need one range Droplet each and the Droplets must be available',()=>{
  assert.deepEqual(E.validateKuro(state({droplets:10}),{range:3,dice:2,crit:1}),{ok:true,range:3,dice:2,crit:1,cost:6});
  assert.equal(E.validateKuro(state({droplets:10}),{range:1,dice:1,crit:1}).ok,false);
  assert.equal(E.validateKuro(state({droplets:4}),{range:3,dice:2}).ok,false);
  assert.equal(E.validateKuro(state({droplets:40}),{range:10,dice:3,crit:3}).cost,16);
});
test('Kuro: at most 10 range Droplets and once per combat turn',()=>{
  globalThis.game.combat={started:true,id:'c',round:1,turn:0};
  const s=state({droplets:20,kuro:{turn:'c:1:0',used:true,rangeSpent:4}});
  assert.equal(E.validateKuro(s,{range:1}).ok,false);
  assert.equal(E.validateKuro(state({droplets:20,kuro:{turn:'c:1:0',used:false,rangeSpent:8}}),{range:3}).ok,false);
  globalThis.game.combat={started:true,id:'c',round:1,turn:1};
  assert.equal(E.validateKuro(s,{range:1}).ok,true);
  globalThis.game.combat=null;
});
test('critical range: Kuro extras plus one rank when Kuro was the last technique',()=>{
  assert.equal(E.critReduction(state({last:'kuro',kuro:{pending:{range:3,dice:0,crit:2}}})),3);
  assert.equal(E.critReduction(state({last:'aka'})),0);
});
test('Nishiki upkeep respects Understanding reductions',()=>{
  const s=state({config:{nishikiReduction:2,supportReduction:2}});
  assert.equal(E.nishikiCost(s,'offense'),3);assert.equal(E.nishikiCost(s,'support'),1);
  assert.equal(E.nishikiCost(state({config:{supportReduction:9}}),'support'),0);
});
test('Dexterity overflow grants twice the modifier as extra d20s',()=>{
  assert.equal(E.rerollMaximum({system:{abilities:{dex:{value:20,mod:5,max:20}}}}),10);
  assert.equal(E.rerollMaximum({system:{abilities:{dex:{value:16,mod:3,max:20}}}}),0);
});
test('Enten bundle item is recognised and keeps its identifier',()=>{
  const b=JSON.parse(readFileSync(new URL('../data/enten.json',import.meta.url)));
  assert.equal(b.items.length,1);const i=b.items[0];
  assert.equal(i.type,'weapon');assert.equal(i.system.identifier,'enten');
  assert.ok(E.isEnten({type:'weapon',system:{identifier:'enten'}}));
  assert.ok(!E.isEnten({type:'weapon',system:{identifier:'katana'}}));
});

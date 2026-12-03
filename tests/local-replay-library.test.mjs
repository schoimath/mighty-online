import test from 'node:test';
import assert from 'node:assert/strict';
import {createLocalReplayLibrary,indexedReplayStore} from '../local-replay-library.js';

const id=n=>'00000000-0000-0000-0000-'+n.toString(16).padStart(12,'0');
const A=id(1), B=id(2), H=id(13), at=Date.UTC(2026,11,3);
const make=(n,{handId=H,seat=1,final=false,partial=false,won=true}={})=>({
  format:1,kind:'official-personal',handId,seat,firstSeen:at,updatedAt:at+n,revision:n,
  status:final?'complete':'recording',partial,names:['가','나','다','라','마'],steps:[{
    phase:final?'result':'play',event:{type:final?'result':'play'},bid:{seat:0,points:16,suit:'H'},
    result:final?{won,points:18,target:16,declarer:0,friend:1}:null
  }]
});
const memory=()=>{
  const rows=new Map(), key=(a,h,s)=>JSON.stringify([a,h,s]);
  return {list:async a=>[...rows.values()].filter(r=>r.a===a).map(r=>r.head),
    get:async(a,h,s)=>rows.get(key(a,h,s))?.body ?? null,
    put:async(a,head,body)=>{rows.set(key(a,head.handId,head.seat),{a,head,body});},
    remove:async(a,h,s)=>{rows.delete(key(a,h,s));},
    clear:async a=>{ for(const [k,r] of rows) if(r.a===a)rows.delete(k); }};
};

test('draft resumes after a reload, but only a completed official replay enters the picker',async()=>{
  const store=memory(), first=createLocalReplayLibrary({store});
  const draft=make(1);
  assert.deepEqual(await first.save(A,draft),{persisted:true,temporary:false});
  draft.names[0]='변경됨';
  const reloaded=createLocalReplayLibrary({store});
  assert.deepEqual(await reloaded.list(A),[]);
  assert.equal((await reloaded.get(A,H,1)).names[0],'가');
  assert.equal(await reloaded.get(B,H,1),null);
  await reloaded.save(A,make(2,{final:true,partial:true}));
  const head=(await reloaded.list(A))[0];
  assert.deepEqual([head.target,head.suit,head.points,head.won,head.partial],[16,'H',18,true,true]);
  assert.ok(!('steps' in head) && !('owner' in head));
  assert.deepEqual(await reloaded.list(B),[]);
  await reloaded.save(A,make(3,{final:true,seat:3}));
  assert.deepEqual((await reloaded.list(A)).map(h=>[h.seat,h.won]),[[3,false],[1,true]]);
  const broken=make(5,{final:true,handId:id(15)}); broken.steps[0].event.type='bid';
  await reloaded.save(A,broken);
  assert.deepEqual((await reloaded.list(A)).map(h=>h.handId),[H,H]);
});

test('deleting one or all entries is restricted to the account and can exceed 30 completed hands',async()=>{
  const repo=createLocalReplayLibrary({store:memory()});
  for(let i=0;i<40;i++)await repo.save(A,make(i,{final:true,handId:id(i+200)}));
  await repo.save(B,make(35,{final:true,handId:id(205)}));
  assert.equal((await repo.list(A)).length,40);
  await repo.remove(A,id(205),1); assert.equal((await repo.list(A)).length,39);
  await repo.clear(A); assert.deepEqual(await repo.list(A),[]);
  assert.equal((await repo.list(B))[0].handId,id(205));
});

test('unsupported or full storage leaves an isolated volatile copy and reports the error',async()=>{
  const repo=createLocalReplayLibrary({store:indexedReplayStore(null)});
  const wait=repo.save(A,make(3,{final:true}));
  assert.deepEqual(await wait,{persisted:false,temporary:true});
  await repo.save(A,make(4));
  await repo.save(A,make(1,{final:true}));
  assert.equal((await repo.get(A,H,1)).revision,3);
  assert.equal((await repo.get(B,H,1)),null);
  assert.equal((await repo.list(A))[0].temporary,true);
  assert.equal(repo.storageUnavailable(),true);
  await repo.remove(A,H,1); assert.deepEqual(await repo.list(A),[]);
});

test('invalid identity, spectators and an unfiltered game response cannot be saved',async()=>{
  const repo=createLocalReplayLibrary({store:memory()});
  for (const [a,r] of [[null,make(1)],['',make(1)],[A,{...make(1),seat:-1}],[A,{kind:'practice',steps:[{}]}],
    [A,{...make(1),kind:'receipt',accountId:A,chat:['안녕']}],[A,{...make(1),handId:'abc'}]]) {
    assert.deepEqual(await repo.save(a,r),{persisted:false,temporary:false});
  }
  assert.deepEqual(await repo.list(A),[]); assert.equal(await repo.clear(''),false);
  const clean=make(4,{final:true});
  await repo.save(A,{...clean,chipBalance:420,accountId:A,chat:['안녕']});
  assert.deepEqual(await repo.get(A,H,1),clean);
});

test('a later successful write replaces a volatile entry after a transient quota error',async()=>{
  const store=memory(), persist=store.put;
  let writable=false;
  store.put=(...args)=>{ if(!writable) throw Error('quota'); return persist(...args); };
  const repo=createLocalReplayLibrary({store});
  await repo.save(A,make(1));
  assert.equal((await repo.get(A,H,1)).revision,1);
  writable=true;
  const finished=make(3,{final:true}); await repo.save(A,finished);
  assert.equal((await repo.list(A))[0].temporary,undefined);
  assert.deepEqual(await createLocalReplayLibrary({store}).get(A,H,1),finished);
});

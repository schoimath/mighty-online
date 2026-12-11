import assert from 'node:assert/strict';
import test from 'node:test';
import {AccountClient,forgetWithdrawnSession} from '../account-client.js';

const config={url:'https://app.invalid',publishableKey:'public'};
const session=id=>({access_token:'token-'+id,user:{id,email:id+'@example.invalid',email_confirmed_at:'2026-01-01',user_metadata:{nickname:id}}});
const ok=data=>({data,error:null});
const res=(data,status=200)=>({ok:status>=200&&status<300,status,json:async()=>data});
const pause=()=>{let resolve; const promise=new Promise(r=>{resolve=r;});return {promise,resolve};};
async function fixture(handler) {
  let current=session('first'), listener;
  const calls=[],cleared=[];
  const auth={getSession:async()=>ok({session:current}),onAuthStateChange:cb=>{listener=cb;},
    forgetWithdrawnUser(id){cleared.push(id);if(current?.user?.id===id)current=null;},
    signOut(){throw Error('must not log out an unpinned current session');}};
  const client=new AccountClient(config,{makeAuth:async()=>auth,fetcher:async(url,opts)=>{
    if(url.endsWith('/chip_wallet'))return res({balance:157,rank:2,tied:false});
    calls.push({url,opts});
    return handler?.(opts)??res({ok:true});
  }});
  await client.ready;
  return {client,auth,calls,cleared,get session(){return current;},
    switchTo(id){current=id?session(id):null;listener(current?'SIGNED_IN':'SIGNED_OUT',current);},
    staleEvent(id){listener('TOKEN_REFRESHED',session(id));}};
}
test('deletion requires confirmation and a nonempty password, and cannot target a different member',async()=>{
  const f=await fixture();
  for(const args of [['first','secret',false],['first','',true],['second','secret',true]])
    await assert.rejects(f.client.withdrawAccount(...args));
  f.auth.getSession=async()=>ok({session:session('other')});
  await assert.rejects(f.client.withdrawAccount('first','secret','hall-name-v1'),/로그인/);
  assert.equal(f.calls.length,0);assert.equal(f.client.state.user.id,'first');
});
test('successful departure authenticates only the original session and clears the member and wallet',async()=>{
  const f=await fixture();
  await f.client.withdrawAccount('first',' current secret ','hall-name-v1');
  const [{url,opts}]=f.calls;
  assert.equal(url,config.url+'/functions/v1/account-withdrawal');
  assert.equal(opts.headers.Authorization,'Bearer token-first');assert.equal(opts.headers.apikey,'public');
  assert.deepEqual(JSON.parse(opts.body),{password:' current secret ',confirm:'hall-name-v1'});
  assert.equal(opts.redirect,'error');assert.equal(opts.cache,'no-store');
  assert.deepEqual(f.cleared,['first']);assert.equal(f.client.state.user,null);
  assert.equal(f.client.state.balance,null);assert.equal(f.client.state.chipRank,null);
  f.staleEvent('first');assert.equal(f.client.state.user,null);assert.equal(await f.client.accessToken(),null);
});
test('retries and failures do not remove the account or disclose backend errors',async()=>{
  for(const code of ['invalid_password','active_hand','rate_limited','unavailable','login_required','toString']){
    const f=await fixture(()=>res({code,error:'internal@example.invalid'},403));
    await assert.rejects(f.client.withdrawAccount('first','x','hall-name-v1'),e=>e instanceof Error&&!e.message.includes('@'));
    assert.equal(f.client.state.user.id,'first');assert.equal(f.client.state.balance,157);assert.deepEqual(f.cleared,[]);
  }
  const f=await fixture(()=>res({ok:false}));
  await assert.rejects(f.client.withdrawAccount('first','x','hall-name-v1'),/결과를 확인/);
  assert.deepEqual(f.cleared,[]);
});
test('a different member signing in during withdrawal stays signed in',async()=>{
  const sent=pause(),response=pause(), f=await fixture(()=>{sent.resolve();return response.promise;});
  const retiring=f.client.withdrawAccount('first','x','hall-name-v1');await sent.promise;
  await assert.rejects(f.client.withdrawAccount('first','x','hall-name-v1'),/이미/);
  f.switchTo('second');response.resolve(res({ok:true}));await retiring;
  assert.equal(f.calls.length,1);assert.deepEqual(f.cleared,['first']);
  assert.equal(f.client.state.user.id,'second');assert.equal(f.session.user.id,'second');
  f.staleEvent('first');assert.equal(f.client.state.user.id,'second');
});
test('device cleanup removes only the withdrawn owner’s persisted session',()=>{
  const storage=new Map(), s={getItem:k=>storage.get(k)??null,removeItem:k=>storage.delete(k)};
  storage.set('key',JSON.stringify(session('first')));storage.set('key-code-verifier','in-progress');
  forgetWithdrawnSession(s,'key','other');assert.equal(storage.size,2);
  forgetWithdrawnSession(s,'key','first');assert.equal(storage.has('key'),false);assert.equal(storage.get('key-code-verifier'),'in-progress');
});
test('a fresh client using the bundled Auth SDK cannot restore a withdrawn account on reload',async t=>{
  const key='mighty-auth-sdk.example.invalid', storage=new Map(), user=session('original').user;
  const saved={access_token:'fixture-token',refresh_token:'fixture-refresh',expires_in:3600,
    expires_at:Math.floor(Date.now()/1000)+3600,token_type:'bearer',user};
  storage.set(key,JSON.stringify(saved));
  const previous=Object.getOwnPropertyDescriptor(globalThis,'localStorage');
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{getItem:k=>storage.get(k)??null,
    setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)}});
  t.after(()=>{if(previous)Object.defineProperty(globalThis,'localStorage',previous);else delete globalThis.localStorage;});
  const fetcher=async(url)=>url.endsWith('/chip_wallet')?res({balance:15}):res({ok:true});
  const cfg={url:'https://sdk.example.invalid',publishableKey:'test-key'};
  const account=new AccountClient(cfg,{fetcher});await account.ready;
  assert.equal(account.state.user?.id,user.id);
  await account.withdrawAccount(user.id,'x','hall-name-v1');
  assert.equal(storage.has(key),false);
  const fresh=new AccountClient(cfg,{fetcher});await fresh.ready;
  assert.equal(fresh.state.user,null);assert.equal(await fresh.accessToken(),null);
});

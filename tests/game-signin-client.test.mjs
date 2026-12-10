import assert from 'node:assert/strict';
import test from 'node:test';
import {AccountClient,forgetGameSession} from '../account-client.js';
const config={url:'https://offline.invalid',publishableKey:'example'},a=crypto.randomUUID(),b=crypto.randomUUID();
const u=crypto.randomUUID(), make=(sid,id=u)=>({user:{id,email:'test@example.invalid',email_confirmed_at:'now'},
  access_token:'eyJ0eXAiOiJKV1QifQ.'+Buffer.from(JSON.stringify({session_id:sid,sub:id})).toString('base64url')+'.sig'});
const pause=()=>new Promise(resolve=>setTimeout(resolve,10));
const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {resolve,promise};};
async function browser() {
  let stored=make(a),change,removed,check=()=>Response.json({id:u}),forget=()=>{};
  const client=new AccountClient(config,{makeAuth:async()=>({
    getSession:async()=>({data:{session:stored}}),onAuthStateChange:f=>change=f,onStoredSignOut:f=>removed=f,
    forgetGameSession:sid=>forget(sid),
  }),fetcher:(url,opts)=>url.endsWith('mighty_game_session')?check(opts):Response.json({balance:25})});
  await client.ready;
  return {client,check:f=>check=f,forget:f=>forget=f,remove:(...args)=>removed(...args),
    emit:(event,session)=>change(event,session),set:session=>stored=session};
}
test('revocation clears the old login and publishes its notice in the same browser update even if storage fails',async()=>{
  const x=await browser(),events=[];x.client.subscribe(s=>events.push(s));
  x.check(()=>Response.json({replaced:true}));x.forget(()=>{throw Error('storage unavailable');});
  await x.client.checkGameSession();
  assert.equal(events.filter(s=>s.user===null).length,1);assert.match(events.at(-1).sessionNotice,/다른 기기/);
  x.emit('TOKEN_REFRESHED',make(a));assert.equal(x.client.state.user,null);assert.equal(await x.client.accessToken(),null);
});
test('a delayed rejection, stale refresh and unsigned sign-out notification never displace a newer login',async()=>{
  const x=await browser(),entered=deferred(),release=deferred(),notices=[];let count=0;
  x.client.subscribe(s=>{if(s.sessionNotice)notices.push(s.sessionNotice);});
  x.check(()=>{count++;entered.resolve();return release.promise;});
  const one=x.client.checkGameSession(),two=x.client.checkGameSession();await entered.promise;assert.equal(count,1);
  x.set(make(b));x.emit('SIGNED_IN',make(b));x.emit('TOKEN_REFRESHED',make(a));
  x.check(()=>Response.json({id:u}));x.emit('SIGNED_OUT',null);x.remove(u,a,true);
  release.resolve(Response.json({replaced:true}));await Promise.all([one,two]);await pause();
  assert.equal(x.client.state.user.id,u);assert.equal(x.client.state.sessionId,b);assert.equal(x.client.state.sessionNotice,null);
  assert.deepEqual(notices,[]);
  assert.equal(await x.client.accessToken(),make(b).access_token);
});
test('separate tabs show a replacement notice, and Auth refresh expiry has a visible fallback',async()=>{
  const x=await browser();x.set(null);x.remove(u,a,true);await pause();
  assert.equal(x.client.state.user,null);assert.match(x.client.state.sessionNotice,/다른 기기/);
  const y=await browser();y.set(null);y.emit('SIGNED_OUT',null);await pause();
  assert.equal(y.client.state.user,null);assert.match(y.client.state.sessionNotice,/로그인이 만료/);
});
test('a restored tab never switches to an unknown earlier ID from a delayed cross-tab sign-in',async()=>{
  const x=await browser();x.emit('SIGNED_IN',make(b));await pause();
  assert.equal(x.client.state.sessionId,a);assert.equal(await x.client.accessToken(),make(a).access_token);
});
test('local credential cleanup marks only the actual replaced session and preserves freshly stored credentials',()=>{
  const map=new Map(),storage={getItem:k=>map.get(k),setItem:(k,v)=>map.set(k,v),removeItem:k=>map.delete(k)};
  storage.setItem('auth',JSON.stringify(make(b)));forgetGameSession(storage,'auth',a);
  assert.equal(map.has('auth-replaced'),false);assert.ok(storage.getItem('auth'));
  forgetGameSession(storage,'auth',b);assert.equal(storage.getItem('auth-replaced'),b);assert.equal(map.has('auth'),false);
});

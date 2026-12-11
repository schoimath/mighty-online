import test from 'node:test';
import assert from 'node:assert/strict';
import {withdrawalHandler} from '../supabase/functions/account-withdrawal/handler.js';

const url='https://local.invalid', publicKey='sb_publishable_test', serviceKey='sb_secret_test';
const id='00000000-0000-4000-8000-000000000001', other='00000000-0000-4000-8000-000000000002';
const user={id,email:'member@example.invalid',email_confirmed_at:'2026-12-01T00:00:00Z'};
const input={confirm:'hall-name-v1',password:' exact sample ! '};
const json=(v,status=200)=>new Response(JSON.stringify(v),{status});
const request=(v=input,opts={})=>new Request(url+'/functions/v1/account-withdrawal',{
  method:'POST',headers:{authorization:'Bearer original','content-type':'application/json'},body:JSON.stringify(v),...opts});
const stages={session:'/auth/v1/user',ready:'/rest/v1/rpc/mighty_withdrawal_ready',proof:'/auth/v1/token?grant_type=password',
  remove:'/auth/v1/admin/users/'+id,clean:'/auth/v1/logout?scope=local'};
function setup(overrides={},adminKey=serviceKey){
  const calls=[];
  const actions={
    session:()=>json(user),ready:()=>json(true),
    proof:()=>json({user,access_token:'temporary',refresh_token:'do-not-expose'}),
    remove:()=>json({id,email:user.email}),status:()=>json(user),clean:()=>new Response(null,{status:204}),...overrides
  };
  const handler=withdrawalHandler({url,serviceKey:adminKey,publicKey,send:async(target,o)=>{
    const path=target.slice(url.length);
    const stage=path===stages.remove&&!o.method?'status':Object.keys(stages).find(s=>stages[s]===path);
    assert.ok(stage,'unexpected destination');
    calls.push([stage,o]);return actions[stage](o);
  }});
  return {calls,handler,stages:()=>calls.map(([s])=>s)};
}
const result=async(s,r=request())=>{const resp=await s.handler(r);return [resp.status,await resp.json()]};
const code=async(s,r=request())=>{const [status,v]=await result(s,r);return [status,v.code]};

test('self-withdrawal requires an authenticated user, current password and explicit confirmation',async()=>{
  for(const key of [serviceKey,'legacy-service-key']){
    const s=setup({},key);assert.deepEqual(await result(s),[200,{ok:true}]);
    assert.deepEqual(s.stages(),['session','ready','proof','remove']);
    const [session,ready,proof,remove]=s.calls.map(([,o])=>o);
    assert.equal(session.headers.authorization,'Bearer original');
    assert.equal(session.headers.apikey,publicKey);
    assert.equal(proof.headers.apikey,publicKey);assert.equal(proof.headers.authorization,undefined);
    assert.deepEqual(JSON.parse(proof.body),{email:user.email,password:input.password});
    assert.deepEqual(JSON.parse(remove.body),{should_soft_delete:false});
    for(const admin of [ready,remove]){
      assert.equal(admin.headers.apikey,key);
      assert.equal(admin.headers.authorization,key===serviceKey?undefined:'Bearer '+key);
      assert.ok(!JSON.stringify(admin).includes(input.password));
    }
    assert.ok(s.calls.every(([,o])=>o.redirect==='error'&&o.cache==='no-store'&&o.signal));
  }
});
test('malformed or unsigned requests cannot trigger password verification or a deletion',async()=>{
  const s=setup();
  for(const v of [null,{},[],{confirm:true},{confirm:false,password:'x'},{confirm:true,password:''},
    {...input,userId:other},{...input,email:'other@example.invalid'}, {...input,password:'x'.repeat(8193)}])
    assert.deepEqual(await code(s,request(v)),[400,'invalid']);
  assert.deepEqual(await code(s,request(input,{body:'{'})),[400,'invalid']);
  assert.deepEqual(await code(s,request(input,{headers:{authorization:'Bearer original','content-type':'text/plain'}})),[400,'invalid']);
  assert.deepEqual(await code(s,request(input,{headers:{'content-type':'application/json'}})),[401,'login_required']);
  for(const method of ['GET','OPTIONS'])assert.equal((await s.handler(new Request(url,{method}))).status,method==='GET'?405:204);
  assert.deepEqual(await code(s,request({...input,confirm:true})),[409,'notice_changed']);
  assert.deepEqual(s.stages(),[]);
});
test('an expired token, unverified account, missing database protections or a wrong password cannot delete',async()=>{
  for(const [overrides,expected,stages] of [
    [{session:()=>json({},403)},[401,'login_required'],['session']],
    [{session:()=>json({...user,email_confirmed_at:null})},[401,'login_required'],['session']],
    [{session:()=>json({...user,deleted_at:'2026-12-01'})},[401,'login_required'],['session']],
    [{session:()=>json({...user,factors:[{status:'verified'}]})},[403,'mfa_required'],['session']],
    [{ready:()=>json(false)},[503,'unavailable'],['session','ready']],
    [{ready:()=>json({},404)},[503,'unavailable'],['session','ready']],
    [{proof:()=>json({error_code:'invalid_credentials'},400)},[403,'invalid_password'],['session','ready','proof']],
    [{proof:()=>json({},429)},[429,'rate_limited'],['session','ready','proof']],
    [{proof:()=>json({msg:'internal detail'},502)},[503,'unavailable'],['session','ready','proof']]
  ]){
    const s=setup(overrides);assert.deepEqual(await code(s),expected);assert.deepEqual(s.stages(),stages);
  }
});
test('a different user from password proof can never be targeted, even with the same email',async()=>{
  for(const wrong of [{...user,id:other},{...user,email:'other@example.invalid'}]){
    const s=setup({proof:()=>json({user:wrong,access_token:'temp-other'})});
    assert.deepEqual(await code(s),[409,'account_changed']);
    assert.deepEqual(s.stages(),['session','ready','proof','clean']);
    assert.equal(s.calls.at(-1)[1].headers.authorization,'Bearer temp-other');
  }
});
test('concurrent deletion or a lost reply can succeed only on an authoritative user_not_found for that UUID',async()=>{
  for(const remove of [()=>{throw new Error('network error')},()=>json({},502),()=>json({error_code:'user_not_found'},404)]){
    const s=setup({remove,status:()=>json({error_code:'user_not_found'},404)});
    assert.deepEqual(await result(s),[200,{ok:true}]);assert.ok(!s.stages().includes('clean'));
    assert.equal(s.stages().filter(n=>n==='remove').length,1);
  }
});
test('a failed deletion suppresses upstream details, ends only the temporary proof and can be retried',async()=>{
  for(const status of [()=>json(user),()=>json({message:'route not found'},404),()=>{throw Error('gateway error')}]){
    const s=setup({remove:()=>json({email:user.email,refresh_token:'private-data'},503),status});
    const [http,response]=await result(s);assert.equal(http,503);assert.equal(response.code,'unavailable');
    assert.doesNotMatch(JSON.stringify(response),/member@example|private-data|temporary|gateway/);
    assert.deepEqual(s.stages(),['session','ready','proof','remove','status','clean']);
    assert.deepEqual(s.calls.at(-1)[1].headers,{apikey:publicKey,authorization:'Bearer temporary'});
  }
});

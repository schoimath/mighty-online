import assert from 'node:assert/strict';
import test from 'node:test';
import {nicknameError,reservedNickname} from '../nickname.js';
import {AccountClient} from '../account-client.js';
import {HostSession} from '../session.js';
import {operateLobby} from '../supabase/functions/public-lobby/lobby.js';
import {chipManifestDigest} from '../supabase/functions/chip-hand/hand.js';

test('human nicknames reserve only a leading AI across case, width and invisible prefix characters',()=>{
  for(const name of ['AI','aI 마이티',' Ａｉ','𝐀𝐈민','A\u2060i','\u00adai']) assert.match(nicknameError(name),/AI 선수 전용/);
  for(const name of ['마이AI','아이','하늘','나의ＡＩ','A 팀',' Sea ']) assert.equal(nicknameError(name),'');
  assert.equal(reservedNickname(null),false);
});
test('reserved human names cannot join as host, guest, spectator or a real chip seat; ranked bots still can',async()=>{
  const id=crypto.randomUUID(),name='Ａｉ테스트';
  const s=new HostSession('친구');
  assert.match(s.addGuest('z',name,'watch'),/AI 선수 전용/);
  assert.match(s.addGuest('z',name,'play'),/AI 선수 전용/);
  for(const account of [null,id]) await assert.rejects(operateLobby({op:'join',slot:1,name,credential:'f'.repeat(64)},account,{}),/AI 선수 전용/);
  const spec={room:'ABC123',host:id,seats:[id,null,null,null,null],names:[name,'AI 달','AI 구름','AI 해','AI 별'],models:Array(5).fill('heuristic'),firstSeat:0};
  assert.throws(()=>chipManifestDigest(spec),/AI 선수 전용/);
  assert.match(await chipManifestDigest({...spec,names:['나의AI',...spec.names.slice(1)]}),/^[0-9a-f]{64}$/);
});
test('the account rejects reserved signups locally and retries the same paid request after a lost reply',async()=>{
  const user={id:crypto.randomUUID(),email:'me@example.invalid',email_confirmed_at:'2026-01-01',user_metadata:{nickname:'원래'}};
  const session={user,access_token:'own-token'},ok=data=>({data,error:null});
  const posts=[];
  let observer;
  const auth={getSession:async()=>ok({session}),onAuthStateChange:cb=>{observer=cb;},
    signUp:()=>assert.fail('invalid signup reached auth'),refreshSession:async()=>{user.user_metadata.nickname='미래AI';observer('TOKEN_REFRESHED',session);return ok({session});}};
  const client=new AccountClient({url:'https://example.invalid',publishableKey:'public'}, {makeAuth:async()=>auth,
    fetcher:async(url,options)=>{
      if(url.endsWith('/chip_wallet'))return {ok:true,json:async()=>({balance:posts.length?900:1000})};
      assert.ok(url.endsWith('/mighty_change_nickname'));assert.equal(options.headers.Authorization,'Bearer own-token');
      const payload=JSON.parse(options.body);posts.push(payload); if(posts.length===1)throw new TypeError('lost reply');
      return {ok:true,json:async()=>({nickname:'미래AI',balance:900})};
    }});
  await client.ready;
  await assert.rejects(client.signUp('x@example.invalid','pwd','ai 회원'),/AI 선수 전용/);
  await assert.rejects(client.changeNickname('AI회원'),/AI 선수 전용/);
  await assert.rejects(client.changeNickname('원래'),/현재 닉네임/);
  await assert.rejects(client.changeNickname(' 미래AI '));
  await client.changeNickname('미래AI');
  assert.deepEqual(posts[0],posts[1]);assert.equal(posts[0].p_expected_nickname,'원래');assert.equal(posts[0].p_nickname,'미래AI');
  assert.equal(client.state.user.nickname,'미래AI');assert.equal(client.state.balance,900);
});

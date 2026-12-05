// Disposable PostgreSQL verification. Never connects to a game service.
import assert from 'node:assert/strict';
import {randomUUID as uuid} from 'node:crypto';
import {readFile,readdir} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {reservedNickname} from '../../nickname.js';
const lib=await import(process.argv[2]?pathToFileURL(resolve(process.argv[2])).href:'@electric-sql/pglite');
const db=new (lib.PGlite??lib.default.PGlite)(), dir=new URL('../migrations/',import.meta.url);
const files=await readdir(dir);
const migration=async name=>db.exec(await readFile(new URL(files.find(f=>f.endsWith('_'+name+'.sql')),dir),'utf8'));
const one=async(sql,args=[]) => (await db.query(sql,args)).rows[0]?.v;
const make=(id,name)=>db.query("insert into auth.users(id,email,email_confirmed_at,raw_user_meta_data) values($1,'x@example.invalid',now(),jsonb_build_object('nickname',$2::text))",[id,name]);
const call=(user,name,prev,req=uuid(),role='authenticated')=>db.transaction(async tx=>{
  await tx.exec('set local role '+role);
  await tx.query("select set_config('request.jwt.claim.sub',$1,true)",[user]);
  return (await tx.query('select public.mighty_change_nickname($1,$2,$3) v',[name,prev,req])).rows[0].v;
});
const fees=async id=>one("select count(*)::int v from mighty_private.chip_entries where user_id=$1 and kind='nickname_change'",[id]);
try {
  await db.exec(`create schema auth; create role anon; create role authenticated; create role service_role;
    create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz,deleted_at timestamptz,updated_at timestamptz,raw_user_meta_data jsonb);
    create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;`);
  await migration('chip_wallets');
  await migration('admin_chip_adjustments');
  const legacy=uuid(); await make(legacy,'AI 이전');
  await migration('reserve_ai_nicknames');
  for (const nick of ['AI 달',' ai123','Ａｉ','𝐀𝐈 민','\u200bA\u2060i','\u3000Ai','A\ufe0fi','\tAI']) {
    assert(reservedNickname(nick)); await assert.rejects(make(uuid(),nick),/nickname prefix AI/);
  }
  const owner=uuid(), peer=uuid();
  await make(owner,'나의AI'); await make(peer,'뒷AI가 아님');
  const active=uuid();
  await db.query("insert into mighty_private.hands(id,room,host_id,seats,manifest,state) values($1,'TEST01',$2,array[$2::uuid,null,null,null,null],repeat('f',64),'{}')",[active,owner]);
  await db.query('update mighty_private.wallets set active_hand=$2 where user_id=$1',[owner,active]);
  await db.query("update auth.users set raw_user_meta_data=raw_user_meta_data||'{\"other\":true}'::jsonb where id=$1",[legacy]);
  for(const expr of ["'{}'::jsonb", "jsonb_build_object('nickname','다른 이름')","jsonb_build_object('nickname',null)"])
    await assert.rejects(db.query('update auth.users set raw_user_meta_data='+expr+' where id=$1',[owner]),/game account page/);
  const rid=uuid();
  assert.deepEqual(await call(owner,' 바다 ','나의AI',rid),{nickname:'바다',balance:900});
  assert.deepEqual(await call(owner,'바다','나의AI',rid),{nickname:'바다',balance:900});
  await assert.rejects(call(owner,'다른이름','나의AI',rid),/nickname_request_reused/);
  await assert.rejects(call(owner,'같이','나의AI'),/nickname_changed/);
  await assert.rejects(call(owner,'바다','바다'),/same_nickname/);
  await assert.rejects(call(owner,'ＡＩ 달','바다'),/nickname prefix AI/);
  await assert.rejects(call(owner,'😃'.repeat(9),'바다'),/invalid_nickname/);
  await assert.rejects(call(owner,'손님','바다',uuid(),'anon'),e=>e.code==='42501');
  await assert.rejects(db.query("insert into auth.users(id,raw_user_meta_data) values($1,'{\"nickname\":[\"AI 대역\"]}')",[uuid()]),/nickname must be text/);
  assert.equal(await fees(owner),1);
  const two=await Promise.allSettled([call(owner,'나비','바다'),call(owner,'구름','바다')]);
  assert.equal(two.filter(r=>r.status==='fulfilled').length,1);
  assert.equal(await fees(owner),2);
  assert.equal(await one('select active_hand v from mighty_private.wallets where user_id=$1',[owner]),active);
  assert.equal((await call(legacy,'사람','AI 이전')).balance,900);
  await db.query('update mighty_private.wallets set balance=100 where user_id=$1',[peer]);
  assert.equal((await call(peer,'사람','뒷AI가 아님')).balance,0);
  assert.equal(await one('select recover_on=(now() at time zone \'Asia/Seoul\')::date+1 v from mighty_private.wallets where user_id=$1',[peer]),true);
  await assert.rejects(call(peer,'부족','사람'),/insufficient_chips/);
  assert.equal(await fees(peer),1);
  assert.equal(await one("select raw_user_meta_data->>'nickname' v from auth.users where id=$1",[peer]),'사람');
  assert.equal(await one('select count(*)::int v from mighty_private.nickname_changes where not applied or entry_id is null'),0);
  console.log('PASS signup, Unicode AI prefix, paid changes for all accounts, direct Auth writes, idempotent retries, stale names, failed charges, zero balance recovery and duplicate charges');
} finally {await db.close();}

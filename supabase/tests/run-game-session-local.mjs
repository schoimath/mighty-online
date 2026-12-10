// Run against an in-memory PostgreSQL instance. Optional argument: PGlite module path.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readdir,readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
const {PGlite}=await import(process.argv[2]?pathToFileURL(resolve(process.argv[2])).href:'@electric-sql/pglite');
const db=new PGlite(), migrations=new URL('../migrations/',import.meta.url);
const q=(sql,args)=>db.query(sql,args),one=async(sql,args)=>(await q(sql,args)).rows[0].v;
const users=Array.from({length:3},()=>randomUUID()),[a,b,pending]=users;
const [old,current,older,unrelated,unverified,outsider]=Array.from({length:6},()=>randomUUID());
const claims=(role,sub,sid,sql='select public.mighty_game_session() as v')=>db.transaction(async tx=>{
  assert.ok(['anon','authenticated','service_role'].includes(role));await tx.exec('set local role '+role);
  await tx.query("select set_config('request.jwt.claim.sub',$1,true),set_config('request.jwt.claims',$2,true)",
    [sub??'',JSON.stringify({sub,session_id:sid})]);
  return (await tx.query(sql)).rows[0]?.v;
});
const auth=(sub,sid,sql)=>claims('authenticated',sub,sid,sql);
const denied=promise=>assert.rejects(promise,e=>e.code==='42501');
const wallet='select public.chip_wallet() as v';
const readLobby=n=>one('select jsonb_build_object(\'rev\',revision,\'state\',state) as v from mighty_private.public_lobbies where slot=$1',[n]);
try{
  await db.exec(`create role anon;create role authenticated;create role service_role bypassrls;
    create schema auth;grant usage on schema auth to anon,authenticated,service_role;
    create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz,deleted_at timestamptz,raw_user_meta_data jsonb,
      banned_until timestamptz,updated_at timestamptz,created_at timestamptz,last_sign_in_at timestamptz);
    create table auth.sessions(id uuid primary key,user_id uuid references auth.users on delete cascade,created_at timestamptz,not_after timestamptz);
    create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
    create function auth.jwt() returns jsonb language sql stable as $$select nullif(current_setting('request.jwt.claims',true),'')::jsonb$$;
    create schema cron;create function cron.schedule(text,text,text) returns integer language sql as $$select 1$$;
    create schema vault;create function vault.create_secret(text,text) returns uuid language sql as $$select gen_random_uuid()$$;`);
  const files=(await readdir(migrations)).sort();
  const end=Math.max(...['_guard_hand_requests.sql','_hall_actual_weekly_rankings.sql','_hand_chip_caps.sql'].map(suffix=>{const i=files.findIndex(f=>f.endsWith(suffix));assert.ok(i>=0,suffix);return i;}));

  for(const file of files.slice(0,end+1)){
    if(!file.endsWith('.sql')||file.includes('_chip_clock.sql'))continue;
    try{await db.exec(await readFile(new URL(file,migrations),'utf8'));}catch(e){throw new Error(file+': '+e.message,{cause:e});}
  }
  for(const uid of users)await q("insert into auth.users(id,email,email_confirmed_at) values($1,'example@example.invalid',case when $2 then now() end)",[uid,uid!==pending]);
  for(const [uid,sid,n] of [[a,older,1],[a,old,2],[a,current,3],[b,unrelated,1],[pending,unverified,1]]){
    await q("insert into auth.sessions values($1,$2,'2026-01-01'::timestamptz+$3::integer*interval '1 day',null)",[sid,uid,n]);
  }
  await denied(claims('anon',null,null));
  await denied(claims('service_role',null,null));
  assert.deepEqual(await auth(null,null),{replaced:true});
  assert.equal((await auth(pending,unverified)).email_confirmed_at,null);
  await denied(auth(pending,unverified,wallet));
  assert.equal(await one('select count(*)::int v from mighty_private.game_signins'),0);
  assert.equal((await auth(a,old)).id,a);assert.equal((await auth(b,unrelated)).id,b);
  const lobby1={stage:'playing',members:{first:{accountId:a,seenAt:123,seat:2},second:{accountId:b,seenAt:456,seat:3}}};
  const lobby2={stage:'waiting',members:{another:{accountId:b,seenAt:789}}};
  await q("update mighty_private.public_lobbies set state=$1,revision=9 where slot=1",[lobby1]);
  await q("update mighty_private.public_lobbies set state=$1,revision=7 where slot=2",[lobby2]);
  assert.deepEqual(await auth(a,older),{replaced:true});
  assert.deepEqual(await auth(a,unrelated),{replaced:true});
  assert.deepEqual(await auth(a,outsider),{replaced:true});
  assert.deepEqual(await readLobby(1),{rev:9,state:lobby1});
  assert.equal((await auth(a,current)).id,a);
  const expired=structuredClone(lobby1);expired.members.first.seenAt=0;
  assert.deepEqual(await readLobby(1),{rev:10,state:expired});
  assert.deepEqual(await readLobby(2),{rev:7,state:lobby2});
  // Model a request authenticated immediately before replacement and committing
  // afterwards. The new login passes the guard; the -1 CAS intentionally misses.
  const commit=(id,sid,role='service_role')=>db.transaction(async tx=>{
    await tx.exec('set local role '+role);
    return (await tx.query("select public.mighty_lobby_session_commit($1,$2,1,-1,null,null,null,null,null,null,null) v",[id,sid])).rows[0].v;
  });
  await assert.rejects(commit(a,old),e=>e.code==='P0001'&&e.detail==='SESSION_REPLACED');
  await assert.rejects(commit(a,unrelated),e=>e.detail==='SESSION_REPLACED');
  assert.equal((await commit(a,current)).applied,false);
  assert.equal((await commit(b,unrelated)).applied,false);
  await denied(commit(a,current,'authenticated'));
  const missingHand=randomUUID();
  const getHand=(sid,role)=>db.transaction(async tx=>{
    await tx.exec('set local role '+role);
    return (await tx.query("select public.mighty_session_hand_rpc($1,$2,'chips_read_hand',$3::jsonb) v",[a,sid,{p_hand:missingHand}])).rows[0].v;
  });
  await assert.rejects(getHand(old,'service_role'),e=>e.detail==='SESSION_REPLACED');
  assert.equal(await getHand(current,'service_role'),null);
  for(const role of ['anon','authenticated'])await denied(getHand(current,role));
  assert.deepEqual(await readLobby(1),{rev:10,state:expired});
  assert.equal(await one('select count(*)::int v from auth.sessions where id=$1',[old]),0);
  assert.equal(await one('select count(*)::int v from auth.sessions where id=$1',[unrelated]),1);
  for(const sid of [old,older]){
    assert.deepEqual(await auth(a,sid),{replaced:true});
    await denied(auth(a,sid,wallet));
  }
  assert.equal((await auth(a,current,wallet)).balance,1000);
  assert.equal((await auth(b,unrelated,wallet)).balance,1000);
  assert.equal((await auth(a,current)).id,a);
  assert.deepEqual(await readLobby(1),{rev:10,state:expired});
  assert.equal(await one('select relrowsecurity v from pg_class where oid=\'mighty_private.game_signins\'::regclass'),true);
  for(const role of ['anon','authenticated','service_role']){
    await denied(claims(role,a,current,'select 1 as v from mighty_private.game_signins'));
  }
  console.log('PASS newer login, delayed session and stale wallet access, independent accounts, one-time lobby expiration and revision, verified identity and role permissions');
}finally{await db.close();}

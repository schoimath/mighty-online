// Isolated end-to-end PostgreSQL check of the local administrator's read-only report.
import assert from 'node:assert/strict';
import {randomUUID as id} from 'node:crypto';
import {readFile,readdir} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
const {PGlite}=await import(process.argv[2]?pathToFileURL(resolve(process.argv[2])).href:'@electric-sql/pglite');
const db=new PGlite(), dir=new URL('../migrations/',import.meta.url), files=await readdir(dir);
const apply=async n=>db.exec(await readFile(new URL(files.find(f=>f.endsWith('_'+n+'.sql')),dir),'utf8'));
const admin=id(),member=id(),sid=id(),other=id(), key='audit-test-only'.padEnd(43,'x');
const fields='humanAccounts rankedAiAccounts humanBalance rankedAiBalance poolBalance accountCount targetByAccounts totalBalance grossIssued grossBurned netIssued extraNetIssued difference baselineDifference'.split(' ').sort();
async function read(role,user,session,localKey=key) {
  return db.transaction(async tx=>{
    await tx.exec('set transaction read only; set local role '+role);
    await tx.query("select set_config('request.jwt.claim.sub',$1,true),set_config('request.jwt.claims',$2,true),set_config('request.headers',$3,true)",
      [user,JSON.stringify({sub:user,session_id:session}),JSON.stringify({'x-mighty-admin-key':localKey})]);
    return (await tx.query('select public.mighty_admin_chip_issuance() v')).rows[0].v;
  });
}
try {
  await db.exec(`create role anon;create role authenticated;create role service_role bypassrls;
    create schema auth;grant usage on schema auth to anon,authenticated,service_role;
    create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz,deleted_at timestamptz,raw_user_meta_data jsonb,banned_until timestamptz,updated_at timestamptz,created_at timestamptz,last_sign_in_at timestamptz);
    create table auth.sessions(id uuid primary key,user_id uuid,created_at timestamptz,not_after timestamptz);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    create function auth.jwt() returns jsonb language sql stable as $$ select current_setting('request.jwt.claims',true)::jsonb $$;`);
  for(const n of ['chip_wallets','local_admin_reports','admin_chip_adjustments','settlement_chip_recovery','hand_seat_balances','public_community_board','public_chip_leaderboard','virtual_leaderboard_profiles','rename_leaderboard_profiles','limit_chip_leaderboard_to_top_20','personal_chip_rank','room_chat_archive','chip_room_handoff','room_directory_slots','ranked_ai_players','series_ai_rosters','wide_misdeal_settlement','reserve_ai_nicknames','closed_chip_economy','chip_issuance_ledger','admin_chip_issuance_report'])await apply(n);
  for(const [u,s] of [[admin,sid],[member,other]]) {
    await db.query("insert into auth.users(id,email,email_confirmed_at,raw_user_meta_data) values($1,'fixture@example.invalid',now(),jsonb_build_object('nickname','테스트'))",[u]);
    await db.query('insert into auth.sessions(id,user_id,created_at) values($1,$2,now())',[s,u]);
  }
  await db.query("insert into mighty_private.admin_installations values($1,sha256(convert_to($2,'UTF8')))",[admin,key]);
  const r=await read('authenticated',admin,sid);
  assert.deepEqual(Object.keys(r).sort(),fields);assert.ok(fields.every(f=>typeof r[f]==='string'&&/^-?\d+$/.test(r[f])));
  assert.equal(r.humanAccounts,'2');assert.equal(r.rankedAiAccounts,'20');assert.equal(r.accountCount,'23');
  assert.equal(r.netIssued,r.totalBalance);assert.equal(r.difference,'0');assert.equal(r.baselineDifference,'0');
  for(const args of [['authenticated',member,other],['authenticated',admin,other],['authenticated',admin,sid,'wrong'],['anon',admin,sid],['service_role',admin,sid]])
    await assert.rejects(()=>read(...args),e=>e.code==='42501');
  for (const sql of ['select * from mighty_private.chip_issuance','select mighty_private.chip_issuance_status()']) {
    await assert.rejects(()=>db.transaction(async tx=>{await tx.exec('set local role authenticated');await tx.query(sql);}),e=>e.code==='42501');
  }
  await db.query("select mighty_private.post_chip_issuance($1,37,'fixture')",[id()]);
  await db.query("select mighty_private.post_chip_issuance($1,-13,'fixture')",[id()]);
  const next=await read('authenticated',admin,sid);assert.equal(next.extraNetIssued,'24');
  assert.equal(BigInt(next.grossIssued)-BigInt(r.grossIssued),37n);assert.equal(BigInt(next.grossBurned)-BigInt(r.grossBurned),13n);
  assert.equal(BigInt(next.netIssued)-BigInt(r.netIssued),24n);assert.equal(next.totalBalance,next.netIssued);
  console.log('PASS admin chip audit read-only transaction, real issuance and burns, aggregate-only response, local administrator, session and grant checks.');
} finally {await db.close();}

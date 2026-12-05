// Independent real-Postgres (PGlite) reconciliation. No production endpoints or credentials.
import assert from 'node:assert/strict';
import {randomUUID as uuid} from 'node:crypto';
import {readFile,readdir} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
const lib=await import(process.argv[2]?pathToFileURL(resolve(process.argv[2])).href:'@electric-sql/pglite');
const db=new lib.PGlite(), migrations=new URL('../migrations/',import.meta.url),files=await readdir(migrations);
const apply=async n=>db.exec(await readFile(new URL(files.find(f=>f.endsWith('_'+n+'.sql')),migrations),'utf8'));
const q=(s,p=[])=>db.query(s,p),one=async(s,p=[]) => (await q(s,p)).rows[0].v;
const num=(r,key)=>{assert.equal(typeof r[key],'string',key);assert.match(r[key],/^-?\d+$/,key);return BigInt(r[key]);};
const move=(id,n,reason)=>q('select mighty_private.post_chip_issuance($1,$2,$3)',[id,n,reason]);
const roleQuery=(role,s,p=[])=>db.transaction(async tx=>{await tx.exec('set local role '+role);return tx.query(s,p);});
const make=(id,name,verified)=>q("insert into auth.users(id,email,email_confirmed_at,raw_user_meta_data) values($1,'fixture@example.invalid',case when $2 then now() end,jsonb_build_object('nickname',$3::text))",[id,verified,name]);
const status=async()=>{
  const r=await one('select mighty_private.chip_issuance_status() v');
  for (const k of ['netIssued','totalBalance','difference','extraNetIssued','baselineDifference','grossIssued','grossBurned','poolBalance']) num(r,k);
  const holdings=await one(`select (coalesce((select sum(balance::numeric) from mighty_private.wallets where economy_counted),0)
    + coalesce((select sum(balance::numeric) from mighty_private.virtual_leaderboard_profiles where bot_no is not null),0)
    + coalesce((select sum(delta) from mighty_private.shared_ai_entries),0))::text v`);
  assert.equal(r.totalBalance,holdings,'independently summed balances must equal the displayed total');
  assert.equal(r.poolBalance,await one('select coalesce(sum(delta),0)::text v from mighty_private.shared_ai_entries'));
  assert.equal(num(r,'netIssued'),num(r,'totalBalance')); assert.equal(num(r,'difference'),0n);
  assert.equal(num(r,'netIssued'),num(r,'grossIssued')-num(r,'grossBurned'));
  assert.equal(num(r,'baselineDifference'),0n);
  assert.equal(num(r,'totalBalance'),num(r,'accountCount')*1000n+num(r,'extraNetIssued'));
  return r;
};
try {
  await db.exec(`create role anon;create role authenticated;create role service_role bypassrls;
    create schema auth;grant usage on schema auth to anon,authenticated,service_role;
    create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz,deleted_at timestamptz,
      raw_user_meta_data jsonb,banned_until timestamptz,updated_at timestamptz,created_at timestamptz,last_sign_in_at timestamptz);
    create table auth.sessions(id uuid primary key,user_id uuid,created_at timestamptz,not_after timestamptz);
    create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
    create function auth.jwt() returns jsonb language sql stable as $$select nullif(current_setting('request.jwt.claims',true),'')::jsonb$$;`);
  for(const n of ['chip_wallets','local_admin_reports','admin_chip_adjustments','settlement_chip_recovery','hand_seat_balances',
    'public_community_board','public_chip_leaderboard','virtual_leaderboard_profiles','rename_leaderboard_profiles','limit_chip_leaderboard_to_top_20',
    'personal_chip_rank','room_chat_archive','chip_room_handoff','room_directory_slots','ranked_ai_players','series_ai_rosters','wide_misdeal_settlement','reserve_ai_nicknames']) await apply(n);
  await make(uuid(),'기존',true);
  await apply('closed_chip_economy'); await apply('chip_issuance_ledger');
  const baseline=await status();assert.equal(num(baseline,'extraNetIssued'),0n);assert.equal(num(baseline,'baselineDifference'),0n);
  assert.equal(num(baseline,'grossIssued'),20908n+1000n+1000n,'original 20 ranked AI holdings, pool endowment, human endowment');
  assert.equal(num(baseline,'grossBurned'),908n,'cutover correction for the 20 original AI players');
  assert.equal(num(baseline,'netIssued'),22000n);
  const member=uuid();
  await make(member,'처음',false);
  assert.deepEqual(await status(),baseline,'pending signup is not an issuance');
  await q('update auth.users set email_confirmed_at=now() where id=$1',[member]);
  const joined=await status();assert.equal(num(joined,'netIssued')-num(baseline,'netIssued'),1000n);
  assert.equal(num(joined,'grossIssued')-num(baseline,'grossIssued'),1000n);
  assert.equal(num(joined,'poolBalance'),num(baseline,'poolBalance'));
  await q('update auth.users set email_confirmed_at=email_confirmed_at where id=$1',[member]);
  assert.deepEqual(await status(),joined);
  const feeReq=uuid();
  const rename=()=>db.transaction(async tx=>{await tx.exec('set local role authenticated');await tx.query("select set_config('request.jwt.claim.sub',$1,true)",[member]);
    return tx.query("select public.mighty_change_nickname('변경','처음',$1)",[feeReq]);});
  for(const role of ['anon','authenticated','service_role']){
    for(const s of ['select mighty_private.chip_issuance_status()', "select mighty_private.post_chip_issuance(gen_random_uuid(),1,'no')",
      'select * from mighty_private.shared_ai_entries','select * from mighty_private.chip_issuance',
      'select * from mighty_private.nickname_changes'])
      await assert.rejects(roleQuery(role,s),e=>e.code==='42501');
  }
  await rename();await rename();
  const fee=await status();
  await assert.rejects(roleQuery('anon','select * from mighty_private.chip_issuance'),e=>e.code==='42501');
  assert.equal(await one('select balance::text v from mighty_private.wallets where user_id=$1',[member]),'900');
  for(const k of ['netIssued','grossIssued','grossBurned','extraNetIssued','totalBalance']) assert.equal(fee[k],joined[k],k);
  assert.equal(num(fee,'poolBalance')-num(joined,'poolBalance'),100n);
  const id=uuid(),burnId=uuid();await move(id,50,'테스트 추가 발행');
  const minted=await status();
  for(const k of ['netIssued','grossIssued','totalBalance','poolBalance','extraNetIssued']) assert.equal(num(minted,k)-num(fee,k),50n,k);
  assert.equal(num(minted,'grossBurned'),num(fee,'grossBurned'));
  await move(id,50,'테스트 추가 발행');
  for(const [delta,why] of [[51,'테스트 추가 발행'],[50,'다른 사유']]) await assert.rejects(move(id,delta,why));
  assert.deepEqual(await status(),minted);
  await move(burnId,-10,'테스트 소각');await move(burnId,-10,'테스트 소각');
  const burnt=await status();
  for(const k of ['netIssued','totalBalance','poolBalance','extraNetIssued']) assert.equal(num(burnt,k)-num(fee,k),40n,k);
  assert.equal(num(burnt,'grossBurned')-num(minted,'grossBurned'),10n);
  assert.equal(num(burnt,'grossIssued'),num(minted,'grossIssued'));
  for(const [v,reason] of [[0,'유효하지 않음'],[5,' ']]) await assert.rejects(move(uuid(),v,reason));
  assert.deepEqual(await status(),burnt);
  // Leaving after paying a fee retires exactly one membership unit; it does not burn 900 or 1100 chips.
  await q('update auth.users set deleted_at=now() where id=$1',[member]);
  const gone=await status();
  assert.equal(num(gone,'grossBurned')-num(burnt,'grossBurned'),1000n);
  assert.equal(num(gone,'netIssued')-num(burnt,'netIssued'),-1000n);
  assert.equal(num(gone,'extraNetIssued'),40n);
  // Prove that the reconciliation signals a discrepancy rather than defining net issuance from total balances.
  await db.exec('begin');
  await q('update mighty_private.virtual_leaderboard_profiles set balance=balance+7 where bot_no=1');
  const drift=await one('select mighty_private.chip_issuance_status() v');
  assert.equal(num(drift,'difference'),7n);assert.equal(num(drift,'baselineDifference'),7n);
  assert.equal(drift.netIssued,gone.netIssued);
  await db.exec('rollback');assert.deepEqual(await status(),gone);
  console.log('PASS independent issuance and wallet reconciliation: migration baseline, verified membership, private 100-chip fee, +50 mint, −10 burn, duplicates, conflicts, denied roles and member retirement');
} finally {await db.close();}

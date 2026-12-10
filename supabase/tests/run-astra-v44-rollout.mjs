// Disposable PostgreSQL only. Optional --native <pg-bin-dir> <pg-module> or
// <installed-PGlite-entry>; deliberately accepts no remote DB connection details.
import assert from 'node:assert/strict';
import {readFile,readdir} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
const db=process.argv[2]==='--native'
  ? await (await import('./native-chip-economy-db.mjs')).localNativeDB(process.argv[3],process.argv[4])
  : new (await import(process.argv[2]?pathToFileURL(resolve(process.argv[2])).href:'@electric-sql/pglite')).PGlite();
const dir=new URL('../migrations/',import.meta.url),files=await readdir(dir);
const migration=async n=>db.exec(await readFile(new URL(files.find(f=>f.endsWith('_'+n+'.sql')),dir),'utf8'));
const val=async(q,p=[])=>(await db.query(q,p)).rows[0].v;
const patch441=process.argv.includes('--v441');
const generation43='astra_62_v4_3',generation44='astra_62_v4_4';
const a=patch441?generation44:generation43,b=patch441?'astra_62_v4_4_1':generation44;
const beforeEpoch=patch441?44:43,afterEpoch=patch441?441:44,keepError=patch441?/아스트라 v4\.4 모델/:/아스트라 v4\.3 모델/;
const c='opus_v4_1',formerAstra='astra_62_v4_1',formerOpus='claude_opus55_v4';
const uid=()=>val('select pg_temp.series_user() v');
const table=(u,code)=>val('select pg_temp.series_table($1,$2) v',[u,code]);
const seats=u=>[u,null,null,null,null],models=(m)=>[c,m,c,m,c];
const start=(t,n,u,m,scoped=true,actualSeats=seats(u))=>
  val('select pg_temp.series_start($1,$2,10,$3::uuid[],$4::text[],$5) v',[t,n,actualSeats,models(m),scoped]);
const settle=(r,d=[0,0,0,0,0])=>val('select pg_temp.series_settle($1::jsonb,$2::jsonb) v',[JSON.stringify(r),JSON.stringify(d)]);
const read=id=>val('select public.chips_read_hand($1) v',[id]);
const snapshot=()=>val(`select jsonb_build_object(
  'profiles',(select jsonb_agg((to_jsonb(p)-'model_id') order by bot_no) from mighty_private.virtual_leaderboard_profiles p),
  'rosters',(select jsonb_agg(to_jsonb(r) order by series_id) from mighty_private.ranked_ai_series r),
  'seats',(select jsonb_agg(to_jsonb(s) order by hand_id,seat) from mighty_private.ranked_ai_seats s),
  'hands',(select jsonb_agg(to_jsonb(h) order by id) from mighty_private.hands h),
  'entries',(select jsonb_agg(to_jsonb(e) order by id) from mighty_private.ranked_ai_entries e),
  'wallets',(select jsonb_agg(to_jsonb(w) order by user_id) from mighty_private.wallets w),
  'economy',mighty_private.chip_issuance_status()) v`);
async function reject(starting,match){
  await db.exec('savepoint expected_rejection');
  try{await assert.rejects(starting,match);}
  finally{await db.exec('rollback to expected_rejection;release expected_rejection');}
}
try{
  await db.exec(`create role anon;create role authenticated;create role service_role bypassrls;
    create schema auth;grant usage on schema auth to authenticated,anon,service_role;
    create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz,deleted_at timestamptz,raw_user_meta_data jsonb);
    create table auth.sessions(id uuid primary key,user_id uuid,created_at timestamptz);
    create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
    create function auth.jwt() returns jsonb language sql stable as $$select current_setting('request.jwt.claims',true)::jsonb$$;`);
  for(const n of ['chip_wallets','local_admin_reports','admin_chip_adjustments','settlement_chip_recovery','hand_seat_balances',
    'public_community_board','public_chip_leaderboard','virtual_leaderboard_profiles','rename_leaderboard_profiles',
    'limit_chip_leaderboard_to_top_20','personal_chip_rank','room_chat_archive','chip_room_handoff','room_directory_slots',
    'ranked_ai_players','series_ai_rosters','wide_misdeal_settlement','reserve_ai_nicknames','closed_chip_economy','chip_issuance_ledger'])
    await migration(n);
  // Use the same transaction-scoped public start/settle/consent harness as the
  // existing series regression. A rollback restores even the local test data.
  const fixtures=await readFile(new URL('./series_ai_roster.sql',import.meta.url),'utf8');
  const fixtureEnd=fixtures.indexOf('do $test$');assert.ok(fixtureEnd>0);
  // Commit the test clock's table DDL before measuring the migration's own
  // lock mode; otherwise the fixture holds ACCESS EXCLUSIVE until rollback.
  const clockDDL='alter table mighty_private.hands alter column created_at set default clock_timestamp();';
  const helpers=fixtures.slice(0,fixtureEnd);assert.ok(helpers.includes(clockDDL));
  await db.exec(clockDDL);await db.exec(helpers.replace(clockDDL,''));
  const u=await uid(),v=await uid(),w=await uid(),guest=await uid(),x=await uid();
  const t=await table(u,'A44T01'),other=await table(v,'A44T02'),legacy=await table(w,'A44T03'),newt=await table(x,'A44T04');
  // A table opened before either rollout retains both original generations.
  const oldHost=await uid(), oldest=await table(oldHost,'A44T05');
  const oldMix=[formerAstra,formerOpus,formerAstra,formerOpus,formerAstra];
  const oldStart=n=>val('select pg_temp.series_start($1,$2,10,$3::uuid[],$4::text[],true) v',[oldest,n,seats(oldHost),oldMix]);
  const beforeAstra=await oldStart(1);await settle(beforeAstra);
  await migration('astra_v43_rollout');
  // The middle table uses v4.3 Astra and the older Opus v4, prior to the
  // later Claude rollout. Verify both model epochs independently.
  const middleHost=await uid(), middle=await table(middleHost,'A44T06');
  const midMix=[generation43,formerOpus,generation43,formerOpus,generation43];
  const midStart=n=>val('select pg_temp.series_start($1,$2,10,$3::uuid[],$4::text[],true) v',[middle,n,seats(middleHost),midMix]);
  const mid1=await midStart(1);await settle(mid1);
  await migration('opus_v41_rollout');
  // This table crossed both the v4.4 and v4.4.1 boundaries without
  // starting a new series. Its next hand must still use Astra v4.3.
  const legacy1=await start(legacy,1,w,generation43,false);await settle(legacy1);
  if(patch441)await migration('astra_v44_rollout');
  // The advisory probe must measure only this rollout's relation lock.
  await db.exec('commit;begin;set local plpgsql.check_asserts=on');
  const r1=await start(t,1,u,a);await settle(r1,[4,-1,-1,-1,-1]);
  const active=await start(t,2,u,a);assert.deepEqual(active.rankedBots,r1.rankedBots);
  const initial=await snapshot(),idmodels=()=>val('select jsonb_object_agg(bot_no,model_id) v from mighty_private.virtual_leaderboard_profiles');
  const oldIds=await idmodels();
  await migration(patch441?'astra_v441_rollout':'astra_v44_rollout');
  assert.deepEqual(await snapshot(),initial);
  if(db.connect){
    // The migration transaction is intentionally still open in this fixture.
    // Reads remain possible, but another updater cannot pass the hand lock.
    const concurrent=await db.connect();
    try{await concurrent.query("set statement_timeout='3s'");await concurrent.query('select count(*) from mighty_private.hands');
      await concurrent.query('begin');
      await assert.rejects(()=>concurrent.query('lock table mighty_private.hands in row share mode nowait'),e=>e.code==='55P03');
    }finally{await concurrent.query('rollback');await concurrent.end();}
  }
  const ids=await idmodels();assert.equal(Object.keys(ids).length,20);
  assert.equal(Object.keys(ids).filter(k=>oldIds[k]===a&&ids[k]===b).length,10);
  assert.equal(Object.keys(ids).filter(k=>oldIds[k]===c&&ids[k]===c).length,10);
  assert.equal((await read(active.hand)).state.models[1],a);
  const fresh=await start(other,1,v,b);assert.equal(fresh.state.opusRosterEpoch,41);assert.equal(fresh.state.astraRosterEpoch,afterEpoch);
  assert.ok(fresh.rankedBots.slice(1).every((bot,i)=>bot?.model===models(b)[i+1]));
  assert.ok(fresh.rankedBots.slice(1).every(bot=>!active.rankedBots.some(z=>z?.nickname===bot.nickname)));
  await reject(()=>start(newt,1,x,a),/새로고침/);
  await reject(()=>start(newt,1,x,a,false),/새로고침/);
  await reject(()=>start(newt,4,x,a),/새로고침/);
  assert.equal(await val('select count(*)::int v from mighty_private.ranked_ai_series where room_id=$1',[newt]),0);
  await reject(()=>start(newt,1,x,formerAstra),/새로고침/);
  if(patch441)await reject(()=>start(newt,1,x,generation43),/새로고침/);
  // A stale ID solely in a human seat would otherwise survive until takeover.
  const staleHuman=[a,b,c,b,c];
  await reject(()=>val('select pg_temp.series_start($1,1,10,$2::uuid[],$3::text[],true) v',[newt,seats(x),staleHuman]),/새로고침/);
  const mid2=await midStart(2);assert.equal(mid2.state.astraRosterEpoch,43);assert.equal(mid2.state.opusRosterEpoch,4);
  assert.deepEqual(mid2.rankedBots,mid1.rankedBots);await settle(mid2);
  const oldNext=await oldStart(2);assert.equal(oldNext.state.astraRosterEpoch,41);assert.equal(oldNext.state.opusRosterEpoch,4);
  assert.deepEqual(oldNext.rankedBots,beforeAstra.rankedBots);await settle(oldNext);
  // A later substitution should draw from the same 10 Astra identities.
  await val('select pg_temp.series_close($1) v',[middle]);
  const beforeActive=(await read(active.hand)).seatBalances[1];
  await settle(active,[beforeActive,-beforeActive,0,0,0]);
  const keep=await start(t,3,u,a,false);assert.equal(keep.state.opusRosterEpoch,41);assert.equal(keep.state.astraRosterEpoch,beforeEpoch);
  assert.notEqual(keep.rankedBots[1].nickname,active.rankedBots[1].nickname);
  assert.equal(keep.rankedBots[1].model,a);
  assert.deepEqual(keep.rankedBots.slice(2),active.rankedBots.slice(2));
  assert.ok(keep.rankedBots.slice(1).every(bot=>!fresh.rankedBots.some(z=>z?.nickname===bot.nickname)));
  await settle(keep);
  const changedSeats=[u,guest,null,null,null];
  const human=await start(t,4,u,a,true,changedSeats);assert.equal(human.rankedBots[1],null);
  assert.deepEqual(human.rankedBots.slice(2),keep.rankedBots.slice(2));await settle(human);
  await reject(()=>start(t,5,u,b),keepError);
  const rep=await start(t,5,u,a);assert.equal(rep.rankedBots[1].model,a);
  assert.deepEqual(rep.rankedBots.slice(2),keep.rankedBots.slice(2));await settle(rep);
  const joined=await start(legacy,2,w,generation43,false);assert.equal(joined.state.astraRosterEpoch,43);
  assert.ok(joined.rankedBots.slice(1).every((bot,i)=>bot?.model===models(generation43)[i+1]));await settle(joined);
  assert.equal(keep.state.astraRosterEpoch,beforeEpoch);
  await reject(()=>start(t,6,u,formerAstra),keepError);
  await settle(fresh);
  await reject(()=>start(other,2,v,a),/새로고침|모델/);
  if(patch441){
    await reject(()=>start(other,2,v,a),/아스트라 v4\.4\.1 모델/);
    const second=await start(other,2,v,b);
    assert.deepEqual(second.rankedBots,fresh.rankedBots); assert.equal(second.state.astraRosterEpoch,441);
    await settle(second);
  }
  const retry=await val('select public.chips_start_hand($1,$2,$3,$4::jsonb,$5::jsonb) v',
    [r1.hand,'A44T01',u,JSON.stringify(seats(u)),JSON.stringify(r1.state)]);
  assert.equal(retry.settled,true);assert.deepEqual(retry.rankedBots,r1.rankedBots);
  assert.equal(await val('select count(*)::int v from mighty_private.ranked_ai_entries where hand_id=$1',[r1.hand]),4);
  const econ=await val('select mighty_private.chip_issuance_status() v');assert.equal(+econ.difference,0);
  const acl=await val(`select not has_function_privilege('authenticated','mighty_private.allocate_ranked_ai(mighty_private.hands)','execute')
    and not has_function_privilege('anon','mighty_private.allocate_ranked_ai(mighty_private.hands)','execute') v`);assert.ok(acl);
  console.log('PASS 10 Astra upgraded to '+b+', 10 Claude unchanged, legacy model pairs preserved, exact pre-upgrade hands/wallets/history, active + legacy series, bankruptcy and human substitution, cross-room uniqueness, stale fresh clients rejected, idempotent settlement, balanced issuance.');
}finally{await db.close();}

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
const eq=assert.deepEqual;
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

  await migration('astra_v43_rollout'); await migration('opus_v41_rollout');
  const fixtures=await readFile(new URL('./series_ai_roster.sql',import.meta.url),'utf8');
  await db.exec(fixtures.slice(0,fixtures.indexOf('do $test$')));
  const user=()=>val('select pg_temp.series_user() v');
  const table=(u,code)=>val('select pg_temp.series_table($1,$2) v',[u,code]);
  const model=Array(5).fill('opus_v4_1'), seats=u=>[u,null,null,null,null];
  const start=(t,u,n=1,roster=seats(u))=>val('select pg_temp.series_start($1,$2,10,$3::uuid[],$4::text[]) v',[t,n,roster,model]);
  const settle=(r,delta)=>val('select pg_temp.series_settle($1::jsonb,$2::jsonb) v',[JSON.stringify(r),JSON.stringify(delta)]);
  // Test-only administrator funding with the same locked wallet/ledger postings.
  await db.exec(`create function pg_temp.adjust(u uuid,n bigint) returns void language plpgsql as $$
    declare after_balance bigint;begin
      update mighty_private.wallets set balance=balance+n where user_id=u returning balance into strict after_balance;
      insert into mighty_private.chip_entries(user_id,kind,delta,balance_after,admin_actor_id,admin_request_id,admin_reason)
        values(u,'admin_adjustment',n,after_balance,u,gen_random_uuid(),'local test');end;$$;`);
  const adjust=(u,n)=>db.query('select pg_temp.adjust($1,$2)',[u,n]);
  const old=await user();const oldTable=await table(old,'CAPS00');await adjust(old,-999);
  const grandfather=await start(oldTable,old);
  await migration('hand_chip_caps');
  const stakes=(r)=>val('select to_jsonb(chip_stakes) v from mighty_private.hands where id=$1',[r.hand]);
  eq(await stakes(grandfather),null);
  const legacy=await settle(grandfather,[16,-4,-4,-4,-4]);eq(legacy.seatBalances[0],17);
  eq(legacy.state.chipDeltas,undefined);
  const cap=(d,c)=>val('select to_jsonb(mighty_private.capped_chip_deltas($1::bigint[],$2::bigint[])) v',[d,c]);
  eq(await cap([10,5,-9,-6,0],[8,0,2,1,0]),[3,0,-2,-1,0]);
  eq(await cap([10,5,-9,-6,0],[1,15,30,30,0]),[1,5,-4,-2,0]);
  eq(await cap([7,7,-14,0,0],[10,10,3,0,0]),[2,1,-3,0,0]);
  eq(await cap([0,0,0,0,0],[null,null,null,null,null]),[0,0,0,0,0]);
  eq(await cap([8,-2,-2,-2,-2],[0,null,null,null,null]),[0,0,0,0,0]);
  eq(await val("select mighty_private.capped_chip_deltas(array[9223372036854775807,1,-9223372036854775808,0,0]::bigint[],array[null,null,1,null,null]::bigint[])::text v"),'{1,0,-1,0,0}');
  assert.ok(await val(`select bool_and((select sum(v)=0 from unnest(d) v)
    and (select bool_and(sign(d[i]) in (0,sign(s[i])) and abs(d[i])<=abs(s[i]) and abs(d[i])<=c[i])
      from generate_series(1,5) i)) v from (
      select s,c,mighty_private.capped_chip_deltas(s,c) d from (
        select array[a,b,-a-b-2,3,-1]::bigint[] s,
          array[x,3,y,6,7]::bigint[] c from generate_series(-6,6)a,generate_series(-6,6)b,
            generate_series(0,3)x,generate_series(0,3)y) samples) checked`));
  const u=await user(),v=await user(),t=await table(u,'CAPS01');await adjust(u,-999);
  const r=await start(t,u,1,[u,v,null,null,null]);eq((await stakes(r))[0],1);
  await adjust(u,4); // Mid-hand top-up leaves the opening win limit at 1.
  const raw=[16,-4,-4,-4,-4], z=await settle(r,raw);
  eq(z.state.scoreDeltas,raw);eq(z.state.chipDeltas,[1,-1,0,0,0]);eq(z.seatBalances[0],6);
  eq(z.seatBalances[1],r.seatBalances[1]-1);
  eq(await val("select count(*)::int v from mighty_private.chip_entries where kind='settlement' and hand_id=$1",[r.hand]),2);
  eq(await val("select sum(delta)::int v from mighty_private.ranked_ai_entries where hand_id=$1",[r.hand]),0);
  const n=await start(t,u,2);eq((await stakes(n))[0],6);await adjust(u,-5);
  const broke=await settle(n,[-24,6,6,6,6]);eq(broke.state.chipDeltas,[-1,1,0,0,0]);eq(broke.seatBalances[0],0);
  assert.ok(await val("select active_hand is null and recover_on=(now() at time zone 'Asia/Seoul')::date+1 v from mighty_private.wallets where user_id=$1",[u]));
  eq(broke.seatBalances[1],n.seatBalances[1]+1);
  // Simulate Seoul midnight. The actual recovery function transfers 100 once.
  await db.query("update mighty_private.wallets set recover_on=(now() at time zone 'Asia/Seoul')::date where user_id=$1",[u]);
  await db.query('select mighty_private.recover($1)',[u]);await db.query('select mighty_private.recover($1)',[u]);
  eq(await val('select balance::int v from mighty_private.wallets where user_id=$1',[u]),100);
  const w=await user(), botTable=await table(w,'CAPS02'),botGame=await start(botTable,w);
  const opening=await stakes(botGame), botNo=await val('select bot_no v from mighty_private.ranked_ai_seats where hand_id=$1 and seat=1',[botGame.hand]);
  // The previous settled hand supplies the debit and keeps the test economy balanced.
  const prep=await settle(botGame,[opening[1]-1,1-opening[1],0,0,0]);
  assert.ok(prep.seatBalances[1]>=1);
  // If the human could not accept the entire amount, finish across later hands.
  let box=prep.seatBalances[1],nBot=2;
  while(box>1){const next=await start(botTable,w,nBot++);const amt=box-1;
    const tmp=await settle(next,[amt,-amt,0,0,0]);box=tmp.seatBalances[1];}
  const oneBot=await start(botTable,w,nBot++);eq((await stakes(oneBot))[1],1);
  const reverse=await settle(oneBot,[-12,12,0,0,0]);eq(reverse.state.chipDeltas,[-1,1,0,0,0]);
  eq(await val('select balance::int v from mighty_private.virtual_leaderboard_profiles where bot_no=$1',[botNo]),2);
  // Older clients with no ranked roster use ordinary AI and its single common wallet.
  const x=await user();await adjust(x,-999);
  await db.query("select set_config('request.jwt.claim.sub',$1,true)",[x]);
  const plain=await val(`with id as(select gen_random_uuid() h),ready as materialized(
    select id.h,public.chips_ready(id.h,'CAPS03',0,repeat('a',64)) from id)
    select public.chips_start_hand(ready.h,'CAPS03',$1,jsonb_build_array(($1::uuid)::text,null,null,null,null),
      jsonb_build_object('manifest',repeat('a',64),'round','{"result":null}'::jsonb)) v from ready`,[x]);
  eq(await stakes(plain),[1,null,null,null,null]);const settled=await settle(plain,[16,-4,-4,-4,-4]);
  eq(settled.state.chipDeltas,[1,-1,0,0,0]);
  eq(await val("select delta::int v from mighty_private.shared_ai_entries where kind='settlement' and source_key=$1",[plain.hand]),-1);
  const raceUser=await user(),raceTable=await table(raceUser,'CAPS04'),race=await start(raceTable,raceUser);
  await db.exec('commit');
  if(db.connect){
    const other=await db.connect();
    try{
      const q='select public.chips_update_hand($1,$2,$3::jsonb,$4::jsonb) v',
        args=[race.hand,race.revision,JSON.stringify(race.state),JSON.stringify(raw)];
      const results=await Promise.all([db.query(q,args),other.query(q,args)]);
      eq(results.map(x=>x.rows[0].v.applied).sort(),[false,true]);
      eq(await val("select count(*)::int v from mighty_private.chip_entries where kind='settlement' and hand_id=$1",[race.hand]),1);
    }finally{await other.end();}
  }else{await settle(race,raw);}
  eq(+(await val('select mighty_private.chip_issuance_status() v')).difference,0);
  // Roll forward on a disposable instance. A hand dealt under the prior rule
  // must settle under that rule, even when its final request arrives after migration.
  // Finish the previous fixture block's room leases before opening new tables.
  await db.exec("update mighty_private.directory_slots set expires_at=clock_timestamp()-interval '2 days' where room_id is not null; select mighty_private.expire_ai_series()");
  const legacy1=await user(),lt=await table(legacy1,'FULL01');await adjust(legacy1,-999);
  const inFlight=await start(lt,legacy1);
  await migration('astra_v44_rollout'); await migration('astra_v441_rollout');
  await migration('full_score_chip_settlement');
  const capped=await settle(inFlight,raw);eq(capped.seatBalances[0],2);eq(capped.state.chipDeltas,[1,-1,0,0,0]);
  const fresh=await user(),ft=await table(fresh,'FULL02');await adjust(fresh,-999);
  const plus=await start(ft,fresh);eq(await stakes(plus),null);
  const win=await settle(plus,raw);eq(win.seatBalances[0],17);
  const zero=await start(ft,fresh,2);eq((await settle(zero,[-17,5,4,4,4])).seatBalances[0],0);
  const insufficient=e=>e.detail==='insufficient_chips';
  await assert.rejects(start(ft,fresh,3),insufficient); // entrant with zero chips
  await assert.rejects(db.query("select public.chips_start_hand(gen_random_uuid(),'FULL02',$1::uuid,jsonb_build_array(($1::uuid)::text,null,null,null,null),jsonb_build_object('manifest',repeat('a',64)))",[fresh]),insufficient);
  await db.query("update mighty_private.wallets set recover_on=(now() at time zone 'Asia/Seoul')::date where user_id=$1",[fresh]);
  await db.query('select mighty_private.recover($1)',[fresh]);await adjust(fresh,-99);
  const atOne=await start(ft,fresh,3);eq(atOne.seatBalances[0],1);
  const minus=await settle(atOne,[-16,4,4,4,4]);eq(minus.seatBalances[0],-15);
  await assert.rejects(start(ft,fresh,4),insufficient);
  eq(await val("select delta::int v from mighty_private.chip_entries where hand_id=$1 and user_id=$2",[atOne.hand,fresh]),-16);
  const rankHuman=await user(),rt=await table(rankHuman,'FULL03'),firstAI=await start(rt,rankHuman);
  const originalAI=await val('select bot_no v from mighty_private.ranked_ai_seats where hand_id=$1 and seat=1',[firstAI.hand]);
  const bank=firstAI.seatBalances[1];await settle(firstAI,[bank,-bank,0,0,0]);
  eq(await val('select balance::int v from mighty_private.virtual_leaderboard_profiles where bot_no=$1',[originalAI]),0);
  const nextAI=await start(rt,rankHuman,2);
  eq(await val('select not exists(select from mighty_private.ranked_ai_seats where hand_id=$1 and seat=1 and bot_no=$2) v',[nextAI.hand,originalAI]),true);
  await settle(nextAI,[0,0,0,0,0]);
  await db.query("update mighty_private.wallets set recover_on=(now() at time zone 'Asia/Seoul')::date where user_id=$1",[fresh]);
  await db.query('select mighty_private.recover($1)',[fresh]);eq(await val('select balance::int v from mighty_private.wallets where user_id=$1',[fresh]),100);
  eq(+(await val('select mighty_private.chip_issuance_status() v')).difference,0);
  console.log('PASS full signed settlement, old-hand compatibility, zero and negative balance exclusion, recovery and conserved chips.');
  console.log('PASS legacy hands, 2704 cap combinations, one-chip human and ranked AI payouts, mid-hand adjustments, zero-sum common wallet, recovery, idempotent settlement and issuance'+(db.connect?', real simultaneous settlement.':'.'));
}finally{await db.close();}

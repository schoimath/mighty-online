// Offline PostgreSQL fixtures only. No account or hand from the live site is used.
import assert from 'node:assert/strict';
import {randomUUID as uuid} from 'node:crypto';
import {readFile,readdir} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
const native=process.argv[2]==='--native';
const db=native?await (await import('./native-chip-economy-db.mjs')).localNativeDB(process.argv[3],process.argv[4]):
  new (await import(process.argv[2]?pathToFileURL(resolve(process.argv[2])).href:'@electric-sql/pglite')).PGlite();
const dir=new URL('../migrations/',import.meta.url),files=await readdir(dir);
const migration=async n=>db.exec(await readFile(new URL(files.find(f=>f.endsWith('_'+n+'.sql')),dir),'utf8'));
const q=(s,p=[])=>db.query(s,p),val=async(s,p=[])=>(await q(s,p)).rows[0].v;
const user=async(id=uuid(),confirmed=true)=>{await q("insert into auth.users(id,email,email_confirmed_at) values($1,'fixture@example.invalid',case when $2 then now() end)",[id,confirmed]);return id;};
const control=async(u)=>q("select set_config('request.jwt.claim.sub',$1,false)",[u]);
const verify=async(msg)=>{
  const r=(await q('select * from mighty_private.chip_economy_status()')).rows[0];
  const supply=await val('select mighty_private.chip_issuance_status() v');
  assert.equal(+supply.difference,0,msg);assert.equal(+supply.baselineDifference,0,msg);
  assert.equal(+supply.grossIssued - +supply.grossBurned,+supply.netIssued);
  assert.equal(+r.difference,+supply.extraNetIssued,msg);assert.equal(+r.expected_total,+r.account_count*1000);
  assert.equal(+r.actual_total,+r.human_balance + +r.ranked_ai_balance + +r.shared_ai_balance);
  return r;
};
const amount=(kind,key)=>val('select coalesce(sum(delta),0)::text v from mighty_private.shared_ai_entries where kind=$1 and ($2::text is null or source_key=$2)',[kind,key??null]);
const count=(kind,key)=>val('select count(*)::int v from mighty_private.shared_ai_entries where kind=$1 and ($2::text is null or source_key=$2)',[kind,key??null]);
const balance=u=>val('select balance::text v from mighty_private.wallets where user_id=$1',[u]);
const snapshot=()=>val("select jsonb_object_agg(user_id,balance) v from mighty_private.wallets");
const roster=()=>val("select jsonb_agg(bot_no order by balance desc,bot_no) v from mighty_private.virtual_leaderboard_profiles where bot_no is not null");
const a='astra_62_v4_1',unknown='legacy-unranked',key='local-fixture-only-'.padEnd(43,'x');
let admin,session,seq=0;
async function adjustment(u,n,rid=uuid()){
  await control(admin);
  await q("select set_config('request.jwt.claims',$1,false),set_config('request.headers',$2,false)",[JSON.stringify({sub:admin,session_id:session}),JSON.stringify({'x-mighty-admin-key':key})]);
  return await val("select public.mighty_admin_adjust($1,$2,'fixture',$3) v",[u,n,rid]);
}
async function start(u,models=Array(5).fill(unknown)){
  const id=uuid(),room='Q'+String(++seq).padStart(5,'0'),manifest=id.replaceAll('-','').repeat(2);
  await control(u);await q("select public.chips_ready($1,$2,0,$3)",[id,room,manifest]);
  const state={manifest,rankedAI:1,models,names:['Human','AI 1','AI 2','AI 3','AI 4'],
    bots:[false,true,true,true,true],round:{result:null},gameRecord:{seats:['human','ai','ai','ai','ai'].map(initial=>({initial}))}};
  await q("select public.chips_start_hand($1,$2,$3,$4::jsonb,$5::jsonb)",[id,room,u,JSON.stringify([u,null,null,null,null]),JSON.stringify(state)]);
  return {id,state:await val('select state v from mighty_private.hands where id=$1',[id])};
}
const settle=async(h,deltas)=>val("select public.chips_update_hand($1,0,$2::jsonb,$3::jsonb) v",
  [h.id,JSON.stringify({...h.state,round:{result:{won:true,declarer:0,friend:null}}}),JSON.stringify(deltas)]);
try{
  await db.exec(`create role anon;create role authenticated;create role service_role bypassrls;
    create schema auth;grant usage on schema auth to authenticated,anon,service_role;
    create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz,deleted_at timestamptz,
      raw_user_meta_data jsonb,banned_until timestamptz,created_at timestamptz,updated_at timestamptz,last_sign_in_at timestamptz);
    create table auth.sessions(id uuid primary key,user_id uuid,created_at timestamptz,not_after timestamptz);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    create function auth.jwt() returns jsonb language sql stable as $$ select current_setting('request.jwt.claims',true)::jsonb $$;`);
  for(const n of ['chip_wallets','local_admin_reports','admin_chip_adjustments','settlement_chip_recovery','hand_seat_balances',
    'public_community_board','public_chip_leaderboard','virtual_leaderboard_profiles','rename_leaderboard_profiles',
    'limit_chip_leaderboard_to_top_20','personal_chip_rank','room_chat_archive','chip_room_handoff','room_directory_slots',
    'ranked_ai_players','series_ai_rosters','wide_misdeal_settlement','reserve_ai_nicknames'])await migration(n);
  const host=await user(); admin=await user();session=uuid();
  await q('insert into auth.sessions(id,user_id,created_at) values($1,$2,now())',[session,admin]);
  await q("insert into mighty_private.admin_installations values($1,sha256(convert_to($2,'UTF8')))",[admin,key]);
  const retired=await user();await adjustment(retired,23);await q('delete from auth.users where id=$1',[retired]);
  const past=await start(host,[a,a,unknown,unknown,unknown]);await settle(past,[120,-10,-40,-30,-40]);
  // Leave a different game open through the migration.
  const pending=await start(host),priorWallets=await snapshot(),order=await roster();
  const pendingState=await val('select to_jsonb(h) v from mighty_private.hands h where id=$1',[pending.id]);
  await migration('closed_chip_economy');
  await migration('chip_issuance_ledger');
  assert.deepEqual(await snapshot(),priorWallets);assert.deepEqual(await roster(),order);
  assert.deepEqual(await val('select to_jsonb(h) v from mighty_private.hands h where id=$1',[pending.id]),pendingState);
  assert.equal(await amount('opening'),'1000');assert.equal(await amount('prior_unranked_settlement'),'-110');
  assert.equal(await amount('prior_member_admin_adjustment'),'-23');assert.equal(await amount('prior_retired_members'),'23');
  const opening=await verify('historical backfill');assert.equal(+opening.shared_ai_balance,890);
  assert.equal(+opening.account_count,23);assert.equal(+opening.ranked_ai_count,20);
  assert.ok(await val('select count(*)=20 and max(delta)-min(delta)<=1 v from mighty_private.ranked_ai_opening_adjustments'));
  assert.equal(await val('select mighty_private.initialize_chip_economy() v'),false);assert.deepEqual(await verify(),opening);
  const fresh=await user(undefined,false);assert.equal(+(await verify()).account_count,23);
  await q('update auth.users set email_confirmed_at=now() where id=$1',[fresh]);assert.equal(await balance(fresh),'1000');
  assert.equal(+(await verify('new member')).account_count,24);assert.equal(await count('wallets_join'),1);
  await q('update auth.users set email=email where id=$1',[fresh]);assert.equal(await count('wallets_join'),1);
  await settle(pending,[-1200,300,300,300,300]);assert.equal(await amount('settlement',pending.id),'1200');
  assert.equal((await settle(pending,[-1200,300,300,300,300])).applied,false);assert.equal(await count('settlement',pending.id),1);
  await verify('1 human + 4 unranked seats');
  await q("update mighty_private.wallets set recover_on=current_date-1 where user_id=$1",[host]);
  await q('select public.chips_recover_due()');assert.equal(await balance(host),'100');assert.equal(await amount('member_recovery'),'-180');
  await q('select public.chips_recover_due()');assert.equal(await count('member_recovery'),1);await verify('member recovery');
  const first=uuid();await adjustment(host,300,first);await adjustment(host,300,first);await adjustment(host,-25);
  assert.equal(await balance(host),'375');assert.equal(await amount('member_admin_adjustment'),'-275');
  const transaction=await verify('idempotent grants & revocations');
  await assert.rejects(db.transaction(async tx=>{await tx.query("select public.mighty_admin_adjust($1,500,'fixture',$2)",[host,uuid()]);throw Error('cancel');}));
  assert.deepEqual(await verify('rolled-back adjustment'),transaction);
  const full=await start(host,Array(5).fill(a));await settle(full,[20,-5,-5,-5,-5]);
  assert.equal(await amount('settlement',full.id),'0');await verify('all seats funded individually');
  const mixed=await start(host,[a,a,unknown,unknown,a]);await settle(mixed,[105,-1500,1205,165,25]);
  assert.equal(await amount('settlement',mixed.id),'1370');await verify('mixed individual and unranked seats');
  await q('update mighty_private.virtual_leaderboard_profiles set recover_on=current_date-1 where recover_on is not null');
  await q('select public.chips_recover_due()');assert.equal(await count('ai_recovery'),1);await verify('ranked AI recovery');
  const beforeExit=await balance(host),abandoned=await start(host);
  await q('update auth.users set deleted_at=now() where id=$1',[host]);await verify('soft deletion during an active hand');
  assert.equal(await amount('wallets_leave'),String(Number(beforeExit)-1000));
  await settle(abandoned,[120,-20,-40,-20,-40]);assert.equal(await amount('settlement',abandoned.id),'0');
  assert.equal(await balance(host),String(Number(beforeExit)+120));await verify('retired owner still settles original hand');
  await q('update auth.users set deleted_at=null where id=$1',[host]);await verify('restoration');
  await q('update auth.users set email_confirmed_at=null where id=$1',[host]);await verify('unconfirmed');
  await q('update auth.users set email_confirmed_at=now() where id=$1',[host]);await verify('reconfirmed');
  await q('delete from auth.users where id=$1',[host]);assert.equal(+(await verify('hard deletion')).account_count,23);
  const mint=uuid(),burn=uuid();
  await q("select mighty_private.post_chip_issuance($1,90,'board issuance')",[mint]);
  await q("select mighty_private.post_chip_issuance($1,90,'board issuance')",[mint]);
  await adjustment(fresh,90);assert.equal(+(await verify('mint from board, then transfer to human')).difference,90);
  await q("select mighty_private.post_chip_issuance($1,-35,'board retirement')",[burn]);
  assert.equal(+(await verify('explicit burn')).difference,55);
  await assert.rejects(q("select mighty_private.post_chip_issuance($1,91,'board issuance')",[mint]),e=>e.code==='22023');
  for(const role of ['anon','authenticated','service_role'])await assert.rejects(db.transaction(async tx=>{
    await tx.exec('set local role '+role);await tx.query('select * from mighty_private.chip_economy_status()');
  }),e=>e.code==='42501');
  if(native){
    const clients=await Promise.all(Array.from({length:5},()=>db.connect()));
    try{
      const rid=uuid(),before=Number(await balance(fresh));
      for(const c of clients)await c.query("select set_config('request.jwt.claim.sub',$1,false),set_config('request.jwt.claims',$2,false),set_config('request.headers',$3,false)",
        [admin,JSON.stringify({sub:admin,session_id:session}),JSON.stringify({'x-mighty-admin-key':key})]);
      const receipts=await Promise.all(clients.map(c=>c.query("select public.mighty_admin_adjust($1,13,'simultaneous',$2) v",[fresh,rid])));
      assert.equal(new Set(receipts.map(r=>r.rows[0].v.entryId)).size,1);assert.equal(Number(await balance(fresh)),before+13);
      await verify('five simultaneous admin requests');
      const mintID=uuid();
      await Promise.all(clients.map(c=>c.query("select mighty_private.post_chip_issuance($1,17,'board concurrent')",[mintID])));
      assert.equal(await amount('explicit_issuance',mintID),'17');assert.equal(+(await verify('concurrent issuance')).difference,72);
      const renameID=uuid(),original=Number(await balance(fresh));
      await Promise.all(clients.map(c=>c.query("select set_config('request.jwt.claim.sub',$1,false)",[fresh])));
      await Promise.all(clients.map(c=>c.query("select public.mighty_change_nickname('새호칭','플레이어',$1)",[renameID])));
      assert.equal(Number(await balance(fresh)),original-100);assert.equal(await amount('member_nickname_change'),'100');
      await verify('concurrent rename is one transfer and no issuance');
      for(const deletionFirst of [false,true]){
        const hand=await start(fresh),[first,second]=clients;
        const settleSql="select public.chips_update_hand($1,0,$2::jsonb,'[80,-20,-20,-20,-20]'::jsonb)",
          settleArgs=[hand.id,JSON.stringify({...hand.state,round:{result:{won:true,declarer:0,friend:null}}})];
        const removeSql='update auth.users set deleted_at=now() where id=$1';
        await first.query('begin');
        if(deletionFirst)await first.query(removeSql,[fresh]);else await first.query(settleSql,settleArgs);
        const pid=(await second.query('select pg_backend_pid() pid')).rows[0].pid;
        const pending=deletionFirst?second.query(settleSql,settleArgs):second.query(removeSql,[fresh]);
        // Wait for the server to confirm the second session actually blocked.
        let locked=false;
        for(let n=0;n<100&&!locked;n++){locked=await val("select exists(select 1 from pg_stat_activity where pid=$1 and wait_event_type='Lock') v",[pid]);if(!locked)await new Promise(r=>setTimeout(r,10));}
        await first.query('commit');await pending;assert.equal(locked,true);
        assert.equal(await amount('settlement',hand.id),deletionFirst?'0':'-80');
        await verify('overlapping settlement + retirement');await q('update auth.users set deleted_at=null where id=$1',[fresh]);await verify('restore after race');
      }
      console.log('PASS native independent sessions: concurrent admin, issuance and nickname requests; both lock orders for member deletion vs. settlement');
    }finally{await Promise.all(clients.map(c=>c.end()));}
  }
  console.log('PASS opening redistribution, prior unranked hands and retained wallets, rank and active-hand preservation, pool posts, admin retries/rollback, human and AI recovery, ranked/mixed/unranked seats, inactive ownership, private totals');
}finally{await db.close();}

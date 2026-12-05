// Offline only. Pass the installed @electric-sql/pglite Node entry point (0.6.0).
// Runs the actual wallet, leaderboard and AI migrations on a disposable PostgreSQL
// database. No project URL, token, Edge deployment or external DB is used.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile,readdir} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {chipManifest} from '../../chip-play.js';
import {operateHand} from '../functions/chip-hand/hand.js';
import {repository} from '../functions/chip-hand/handler.js';
const module=await import(process.argv[2]?pathToFileURL(resolve(process.argv[2])).href:'@electric-sql/pglite');
const PGlite=module.PGlite??module.default.PGlite;
const db=new PGlite(),files=new URL('../migrations/',import.meta.url);
const names=await readdir(files);
const astr='astra_62_v4_1',opus='claude_opus55_v4';
const scopes=['chip_wallets','settlement_chip_recovery','hand_seat_balances','public_community_board',
  'public_chip_leaderboard','virtual_leaderboard_profiles','rename_leaderboard_profiles','limit_chip_leaderboard_to_top_20','personal_chip_rank',
  'room_chat_archive','chip_room_handoff','room_directory_slots'];
const sql=(q,params=[])=>db.query(q,params);
const one=async(q,p)=>(await sql(q,p)).rows[0].v;
const msql=async name=>db.exec(await readFile(new URL(name,files),'utf8'));
try {
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; grant usage on schema auth to authenticated,anon,service_role;
    create table auth.users (id uuid primary key,email text,email_confirmed_at timestamptz,deleted_at timestamptz,raw_user_meta_data jsonb);
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;`);
  for(const suffix of scopes)await msql(names.find(f=>f.endsWith('_'+suffix+'.sql')));
  const before=await one('select jsonb_object_agg(nickname,balance) v from mighty_private.virtual_leaderboard_profiles');
  assert.equal(Object.keys(before).length,20);
  await msql('20261204140542_ranked_ai_players.sql');
  const seriesMigration=names.filter(f=>f>'20261204140542_ranked_ai_players.sql' && /series|roster/.test(f));
  for(const file of seriesMigration.sort())await msql(file);
  await msql(names.find(f=>f.endsWith('_wide_misdeal_settlement.sql')));
  assert.deepEqual(await one('select jsonb_object_agg(nickname,balance) v from mighty_private.virtual_leaderboard_profiles'),before);
  if(!process.argv.includes('--engine-only')){
    for(const test of ['chips','public_chip_leaderboard','personal_chip_rank','chip_leaderboard_top_20','ranked_ai_players',
        ...(seriesMigration.length?['series_ai_roster']:[]),'wide_misdeal_settlement']){
      await db.exec(await readFile(new URL(test+'.sql',import.meta.url),'utf8'));
      console.log('PASS',test);
    }
  }
  const host=randomUUID(), handId=randomUUID();
  await sql("insert into auth.users(id,email,email_confirmed_at) values($1,'local-game@example.invalid',now())",[host]);
  const placeholder={chips_ready:['uuid','text','integer','text'],chips_start_hand:['uuid','text','uuid','jsonb','jsonb'],
    chips_read_hand:['uuid'],chips_update_hand:['uuid','integer','jsonb','jsonb']};
  const send=async(url,init)=>{
    const name=url.split('/').at(-1);assert.ok(Object.hasOwn(placeholder,name),name);
    const body=JSON.parse(init.body);
    const fields=Object.entries(body);
    const args=fields.map(([key,val],i)=>{assert.match(key,/^p_[a-z]+$/);return key+' => $'+(i+1)+'::'+placeholder[name][i]});
    const values=fields.map(([,val],i)=>placeholder[name][i]==='jsonb'&&val!==null?JSON.stringify(val):val);
    const service=name!=='chips_ready';
    const value=await db.transaction(async tx=>{
      await tx.exec('set local role '+(service?'service_role':'authenticated'));
      if(!service)await tx.query("select set_config('request.jwt.claim.sub',$1,true)",[host]);
      const r=await tx.query('select public.'+name+'('+args.join(',')+') v',values);return r.rows[0].v;
    });
    return {ok:true,json:async()=>value};
  };
  const api=repository('http://offline.invalid','public','secret','Bearer fictitious',send);
  const spec={room:'QARANK',host,handId,firstSeat:0,rankedAI:1,seats:[host,null,null,null,null],
    names:['테스트','기존1','기존2','기존3','기존4'],models:[astr,astr,opus,astr,opus]};
  let now=Date.now();const call=(op,who,extra={})=>operateHand({...spec,...extra,op},who,api,now);
  await call('ready',host);const first=await call('start',host);
  assert.equal(first.rankedBots.filter(Boolean).length,4);
  for(let i=1;i<5;i++){assert.equal(first.models[i],first.rankedBots[i].model);
    assert.equal(first.names[i],'AI '+first.rankedBots[i].nickname);assert.equal(first.seatBalances[i],before[first.rankedBots[i].nickname]);}
  assert.deepEqual((await call('start',host)).rankedBots,first.rankedBots);
  await call('leave',host,{finishIfAlone:true});
  let ended=false;
  for(let n=0;n<180&&!ended;n++){now+=30_000; ended=(await call('tick',null)).settled;}
  assert.equal(ended,true);
  const last=await call('view',host);const row=await api.read(handId);
  assert.equal(row.state.gameRecord.complete,true);
  const delta=row.state.gameRecord.result.deltas;
  assert.ok(row.state.gameRecord.deals.some(d=>d.events.some(e=>e.type==='substitution'&&e.seat===0)));
  assert.deepEqual(last.rankedBots,first.rankedBots);
  assert.deepEqual(last.seatBalances,first.seatBalances.map((b,i)=>b+delta[i]));
  assert.equal(delta.reduce((a,b)=>a+b),0);assert.ok(last.game.result);
  assert.equal(await one('select count(*)::int v from mighty_private.ranked_ai_entries where hand_id=$1',[handId]),4);
  assert.equal(await one("select count(*)::int v from mighty_private.chip_entries where hand_id=$1 and user_id=$2 and kind='settlement'",[handId,host]),1);
  const beforeRetry=last.seatBalances;await call('tick',null);
  assert.deepEqual((await call('view',host)).seatBalances,beforeRetry);
  for(let i=1;i<5;i++){
    const profile=first.rankedBots[i];const balance=await one("select balance::integer v from mighty_private.chip_rank_profiles where virtual_name=$1",[profile.nickname]);
    assert.equal(balance,last.seatBalances[i]);
    assert.equal(row.state.gameRecord.seats[i].nickname,profile.nickname);
    assert.equal(row.state.gameRecord.seats[i].model,profile.model);
    const result=row.state.gameRecord.result;
    const expected=(result.declarer===i||result.friend===i)===result.won;
    assert.equal(await one('select won v from mighty_private.ranked_ai_entries where hand_id=$1 and seat=$2',[handId,i]),expected);
  }
  console.log('PASS production Edge + PostgreSQL deal, participant leave, 4 named bots and one settlement per owner',
    JSON.stringify({models:spec.models,names:first.names,delta,before:first.seatBalances,after:beforeRetry}));
  if(seriesMigration.length){
    // Exercise a full ten-hand competition via the shipped browser-generated manifest,
    // both actual production policies, Edge handler and SQL. The previous single-hand
    // case remains an independent check of pre-series signed approvals.
    const room='EGSER1', archive=randomUUID(), proof='a'.repeat(64), members=new Map([[null,host]]);
    const plan={pace:'fast',seats:[{id:null,name:'검증',bot:false},...['달','별','구름','바다'].map((n,i)=>({id:i+1,name:'AI '+n,bot:true}))],
      models:[astr,astr,opus,astr,opus],firstSeat:0};
    let roster,previousBalances,duplicates=0;
    const opened=await db.transaction(async t=>{
      await t.query("select set_config('request.jwt.claim.sub',$1,true)",[host]);
      return (await t.query('select public.mighty_directory_open($1,$2,$3,null,$4,$4) v',[archive,proof,room,'검증'])).rows[0].v;
    });
    assert.ok(opened.claimed);
    for(let n=1;n<=10;n++){
      const offer=chipManifest({...plan,series:{roundNumber:n,roundLimit:10}},room,host,members);
      assert.equal(offer.seriesRoster,1);
      await db.transaction(async t=>{
        await t.query("select set_config('request.jwt.claim.sub',$1,true)",[host]);
        await t.query('select public.mighty_directory_refresh($1,$2,1,$3::jsonb)',
          [archive,proof,JSON.stringify({phase:'waiting',hostName:'검증',humanCount:1,spectatorCount:0,reservationCount:0,
            seats:['검증',null,null,null,null],roundNumber:n,roundLimit:10})]);
        await t.query('select public.mighty_room_chat_link_hand($1,$2,1,$3)',[archive,proof,offer.handId]);
      });
      const req=(op,who,extra={})=>operateHand({...offer,...extra,op},who,api,now);
      await req('ready',host);const initial=await req('start',host);
      assert.equal(initial.seriesRoster,1); assert.deepEqual(initial.series,offer.series);
      assert.equal(initial.rankedBots.filter(Boolean).length,4);
      roster??=initial.rankedBots;
      assert.deepEqual(initial.rankedBots,roster);
      if(previousBalances)assert.deepEqual(initial.seatBalances,previousBalances);
      // Hand over the human seat and let it finish. A retry may not add a ledger row.
      await req('leave',host,{finishIfAlone:true});
      let done=false;
      for(let steps=0;!done&&steps<180;steps++){now+=30_000;done=(await req('tick',null)).settled;}
      assert.ok(done,'full game did not complete');
      const receipt=await req('view',host), finalHand=await api.read(offer.handId);
      assert.deepEqual(receipt.rankedBots,roster);
      const result=finalHand.state.gameRecord.result;assert.equal(finalHand.state.gameRecord.complete,true);
      assert.deepEqual(receipt.seatBalances,initial.seatBalances.map((v,i)=>v+result.deltas[i]));
      await req('tick',null);duplicates++;
      for(let i=1;i<5;i++)assert.equal(finalHand.state.gameRecord.seats[i].nickname,roster[i].nickname);
      previousBalances=receipt.seatBalances;
    }
    assert.equal(await one('select count(*)::int v from mighty_private.ranked_ai_entries e join mighty_private.hands h on h.id=e.hand_id where h.room=$1',[room]),40);
    assert.equal(await one('select count(*)::int v from mighty_private.ranked_ai_series where room_id=$1',[archive]),0);
    console.log('PASS full 10-round competition with production browser offers, Edge, PostgreSQL and fixed named lineup',
      JSON.stringify({games:10,recordedAIResults:40,settlementRetries:duplicates,roster:roster.map(p=>p?.nickname??null)}));
  }
} catch(e){console.error(e.message,e.where??'',e.detail??'',e.code??'');process.exitCode=1;} finally {await db.close();}

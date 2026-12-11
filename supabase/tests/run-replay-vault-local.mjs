// Disposable real PostgreSQL (PGlite). No production data or network needed.
import assert from 'node:assert/strict';
import {randomUUID as uuid} from 'node:crypto';
import {readFile,readdir} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {DECK,legalPlays,pointsIn,sortHand} from '../../engine.js';
import {repository} from '../functions/chip-hand/handler.js';
import {operateHand} from '../functions/chip-hand/hand.js';
import {beginGameRecord} from '../functions/chip-hand/game-record.js';
import {vaultHandler} from '../functions/replay-vault/handler.js';
const m=await import(process.argv[2]?pathToFileURL(resolve(process.argv[2])).href:'@electric-sql/pglite');
const db=new (m.PGlite??m.default.PGlite)(), dir=new URL('../migrations/',import.meta.url);
const files=await readdir(dir),migration=async suffix=>db.exec(await readFile(new URL(files.find(f=>f.endsWith('_'+suffix+'.sql')),dir),'utf8'));
const one=async(q,params=[]) => (await db.query(q,params)).rows[0].v;
const call=(op,user=null,hand=null,entry=null,offset=0,role='service_role')=>db.transaction(async tx=>{
  await tx.exec('set local role '+role);
  return (await tx.query('select public.mighty_replay_vault($1,$2,$3,$4,$5) v',[op,user,hand,entry,offset])).rows[0].v;
});
const me=uuid(),other=uuid(); let ordinal=0;
async function finish(user,score,{exponent=0,sub=false,complete=true,names,realState,bookedAt,rawPoints}={}){
  const id=uuid(),r={won:score>0,points:score>0?20:5,target:16,declarer:0,friend:null,...(exponent?{misdealDoubles:exponent}:{})};
  const state={bots:[sub,true,true,true,true],names:names??['SECRET owner','AI 두','AI 셋','AI 넷','AI 다섯'],round:{bid:{suit:'N',points:16},result:r},
    gameRecord:{format:1,complete,result:r,seats:[{initial:'human'},...Array(4).fill({initial:'ai'})]}};
  if(rawPoints!==undefined)state.scoreDeltas=[rawPoints,0,0,0,0];
  const at=bookedAt??new Date(Date.UTC(2026,11,5,0,ordinal++)).toISOString();
  await db.query("insert into mighty_private.hands(id,room,host_id,seats,manifest,state) values($1,'TEST01',$2,array[$2::uuid,null,null,null,null],repeat('0',64),$3::jsonb)",[id,user,JSON.stringify(realState??state)]);
  await db.query("insert into mighty_private.chip_entries(kind,hand_id,user_id,delta,balance_after,booked_at) values('settlement',$1,$2,$3,1000,$4)",[id,user,String(score*2**exponent),at]);
  await db.query('update mighty_private.hands set settled=true where id=$1',[id]);return id;
}
try{
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth;grant usage on schema auth to authenticated,anon,service_role;
    create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz,deleted_at timestamptz,raw_user_meta_data jsonb);
    create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;`);
  for(const suffix of ['chip_wallets','settlement_chip_recovery','hand_seat_balances','public_community_board',
    'public_chip_leaderboard','virtual_leaderboard_profiles','rename_leaderboard_profiles','limit_chip_leaderboard_to_top_20',
    'personal_chip_rank','room_chat_archive','chip_room_handoff','room_directory_slots','ranked_ai_players','series_ai_rosters'])
    await migration(suffix);
  for(const u of [me,other])await db.query("insert into auth.users(id,email,email_confirmed_at) values($1,'a@example.invalid',now())",[u]);
  const old=await finish(me,40,{exponent:2});
  const missing=await finish(me,999,{complete:false});
  const lost=await finish(me,-10);
  await migration('replay_vault');
  await migration('wide_misdeal_settlement');
  let self=await call('mine',me);assert.equal(self.top.length,1);assert.equal(self.top[0].handId,old);
  assert.equal(self.top[0].score,'40');assert.equal(self.top[0].settledScore,'160');
  const oldEntry=self.top[0].entryId;
  assert.deepEqual(await call('save',me,old),{ok:true});assert.deepEqual(await call('save',me,old),{ok:true});
  assert.deepEqual(await call('save',me,missing),{failure:'unavailable'});
  await finish(me,999,{sub:true});await finish(other,60);
  for(const n of [55,70,75,80,90])await finish(me,n);
  self=await call('mine',me);
  assert.deepEqual(self.top.map(r=>Number(r.score)),[90,80,75,70,55]);assert.equal(self.bookmarks.length,1);
  assert.equal(self.bookmarks[0].handId,old);assert.deepEqual(await call('public-replay',null,null,oldEntry),{failure:'unavailable'});
  const pub=await call('hall');assert.equal(pub.rows.length,6);
  assert.deepEqual(pub.rows.map(r=>r.place),[1,2,3,4,5,6]);assert.ok(!JSON.stringify(pub).includes('SECRET'));
  for(const r of pub.rows){assert.equal(r.handId,undefined);assert.equal(r.owner,undefined);assert.equal(r.nickname,'플레이어 1');}
  const live=await call('public-replay',null,null,pub.rows[0].entryId);assert.equal(live.seat,0);
  assert.equal((await call('replay',me,old)).handId,old);assert.deepEqual(await call('replay',other,old),{failure:'unavailable'});
  assert.deepEqual(await call('save',other,old),{failure:'unavailable'});assert.deepEqual(await call('replay',null,old),{failure:'login_required'});
  for(const role of ['anon','authenticated']){
    await assert.rejects(()=>call('public-replay',me,null,pub.rows[0].entryId,0,role),e=>e.code==='42501');
    await assert.rejects(()=>db.transaction(async tx=>{await tx.exec('set local role '+role);await tx.query('select * from mighty_private.replay_entries');}),e=>e.code==='42501');
  }
  assert.deepEqual(await call('save',me,lost),{ok:true});
  for(let i=0;i<18;i++)assert.deepEqual(await call('save',me,await finish(me,-2)),{ok:true});
  assert.deepEqual(await call('save',me,await finish(me,-4)),{failure:'bookmark_limit'});
  assert.deepEqual(await call('save',me,lost),{ok:true});
  assert.deepEqual(await call('remove',other,lost),{ok:true});assert.equal((await call('mine',me)).bookmarks.length,20);
  const top=self.top[0].handId;
  await call('remove',me,lost);await call('save',me,top);await call('remove',me,top);
  assert.equal((await call('replay',me,top)).handId,top);assert.deepEqual(await call('replay',me,lost),{failure:'unavailable'});
  await db.query('update auth.users set deleted_at=now() where id=$1',[other]);assert.equal((await call('hall')).rows.length,5);
  assert.equal(await one("select relrowsecurity v from pg_class where oid='mighty_private.replay_entries'::regclass"),true);
  // End-to-end: real accepted events, SQL trigger, private service RPC and the
  // same HTTP handler the site calls. With no live Supabase or customer data.
  let signedUser=null;
  const api=vaultHandler({url:'https://offline.invalid',publicKey:'example',serviceKey:'sb_secret_example',send:async(url,opt)=>{
    if(url.endsWith('/mighty_game_session'))return Response.json({id:signedUser,email:'local@example.invalid',email_confirmed_at:'ok'});
    const p=JSON.parse(opt.body);return Response.json(await call(p.p_op,p.p_user,p.p_hand,p.p_entry,p.p_offset));
  }});
  const read=async(payload,auth=false)=>{const res=await api(new Request('https://offline.invalid',{method:'POST',
    headers:auth?{authorization:'Bearer local-test'}:{},body:JSON.stringify(payload)}));assert.equal(res.status,200);return res.json();};
  // Exercise the current chip repository and DB RPCs without bypassing wallet
  // settlement. Only the shuffled opening deal is fixed to permit a misdeal.
  const members=Array.from({length:5},()=>uuid()),handId=uuid(),now=Date.now();
  for(const [i,u] of members.entries())await db.query("insert into auth.users(id,email,email_confirmed_at,raw_user_meta_data) values($1,'qa@example.invalid',now(),$2::jsonb)",
    [u,JSON.stringify({nickname:i===0?'qa@example.invalid':i===2?u:'공개별명'+i})]);
  let actor=members[0];
  const args={chips_ready:['uuid','text','integer','text'],chips_start_hand:['uuid','text','uuid','jsonb','jsonb'],
    chips_read_hand:['uuid'],chips_update_hand:['uuid','integer','jsonb','jsonb']};
  const repo=repository('https://offline.invalid','example','sb_secret_example','Bearer example',async(url,opt)=>{
    const method=url.split('/').at(-1),body=Object.entries(JSON.parse(opt.body));assert.ok(args[method]);
    const placeholders=body.map(([k],i)=>k+' => $'+(i+1)+'::'+args[method][i]);
    const bindings=body.map(([,v],i)=>args[method][i]==='jsonb'&&v!==null?JSON.stringify(v):v);
    const v=await db.transaction(async tx=>{
      await tx.exec('set local role '+(method==='chips_ready'?'authenticated':'service_role'));
      if(method==='chips_ready')await tx.query("select set_config('request.jwt.claim.sub',$1,true)",[actor]);
      return (await tx.query('select public.'+method+'('+placeholders.join(',')+') v',bindings)).rows[0].v;
    });
    return {ok:true,json:async()=>v};
  });
  const start=repo.start;
  repo.start=(id,spec,state)=>{
    const deck=[...DECK].sort((a,b)=>Number(!!pointsIn([a])||a==='JK')-Number(!!pointsIn([b])||b==='JK'));
    state.round.hands=members.map((_,i)=>sortHand(deck.slice(i*10,i*10+10)));state.round.kitty=deck.slice(50);
    state.gameRecord=beginGameRecord(state.round,state.bots,state.models);
    return start(id,spec,state);
  };
  const spec={handId,room:'VAULT1',host:members[0],seats:members,names:members.map((_,i)=>'PRIVATE'+i),
    models:members.map(()=>'astra_62_v4_1'),firstSeat:0,rules:{doubleMisdeal:true}};
  for(const u of members){actor=u;await operateHand({...spec,op:'ready'},u,repo,now);}
  await operateHand({...spec,op:'start'},members[0],repo,now);
  let finalRow, time=now;
  for(let i=0;i<80;i++){
    const row=await repo.read(handId),r=row.state.round;
    if(r.result){finalRow=row;break;}
    const a=i===0?{type:'misdeal',dealNo:r.dealNo}:r.phase==='bid'?{type:'bid',suit:'N',points:20}:
      r.phase==='discard'?{type:'prepare',cards:r.hands[r.turn].slice(0,3),friend:{kind:'none'}}:
      {type:'play',...legalPlays(r,r.hands[r.turn])[0]};
    time+=i===1?5000:1;
    await operateHand({op:'act',handId,revision:row.revision,action:a},members[r.turn],repo,time);
  }
  assert.ok(finalRow?.settled);assert.equal(finalRow.state.round.result.misdealDoubles,1);
  const ledger=await db.query("select user_id,delta::text from mighty_private.chip_entries where kind='settlement' and hand_id=$1",[handId]);
  assert.equal(ledger.rows.length,5);
  for(const e of ledger.rows){
    const memberHall=await call('mine',e.user_id),score=Number(e.delta);
    signedUser=e.user_id;
    assert.deepEqual(await read({op:'save',handId},true),{ok:true});
    const privateFrame=(await read({op:'replay',handId},true)).record, seat=members.indexOf(e.user_id);
    assert.equal(privateFrame.steps[0].hands[seat].length,10);
    if(seat===finalRow.state.round.result.declarer)assert.equal(privateFrame.steps.at(-1).kitty.length,3);
    if(score>0){
      const best=memberHall.top[0];assert.equal(best.handId,handId);assert.equal(best.settledScore,e.delta);
      assert.equal(Number(best.score),score/2);
      const pub2=(await read({op:'public-replay',entryId:best.entryId})).record;
      assert.equal(pub2.seat,0);assert.ok(pub2.steps.every(step=>step.seat===0));
      assert.deepEqual(pub2.names,members.map((_,i)=>'플레이어 '+(i+1)));
      const isWinner=i=>+ledger.rows.find(e=>e.user_id===members[i]).delta>0;
      assert.deepEqual(pub2.winnerNames,members.map((_,i)=>!isWinner(i)?null:i===0||i===2?'플레이어 '+(i+1):'공개별명'+i));
      const summary=(await call('hall')).rows.find(r=>r.entryId===best.entryId);
      assert.equal(summary.nickname,pub2.winnerNames[seat]);
      assert.equal(pub2.steps.filter(s=>s.event.type==='deal').length,2);
      assert.equal(pub2.steps.filter(s=>s.event.type==='play').length,50);
      const data=JSON.stringify(pub2);
      for(const secret of [...members,handId,'PRIVATE','qa@example.invalid'])assert.ok(!data.includes(secret));
      assert.ok(pub2.steps.every(s=>!s.event.hand&&!s.event.cards&&s.hands.every(h=>h===null)&&s.kitty===null&&s.discarded===null));
    }else assert.equal(memberHall.top.length,0);
  }
  console.log('PASS replay vault migrations, automatic rank/backfill, normalization, eligibility, scope, private/public references, bookmark quotas, deletion and grants');
  // Seed under the old rule; recent rows 6..10 must be recovered from settled
  // hands, including rows which the previous five-entry retention removed.
  const a=uuid(), b=uuid(), c=uuid(), outsider=uuid();
  for(const [i,u] of [a,b,c,outsider].entries())await db.query(
    "insert into auth.users(id,email,email_confirmed_at,raw_user_meta_data) values($1,'rank@example.invalid',now(),$2)",
    [u,JSON.stringify({nickname:'Rank'+i})]);
  const pre=new Map();
  for(let n=1000;n<1012;n++)pre.set(n,await finish(a,n));
  await call('save',a,pre.get(1002)); // Retained through public and personal eviction.
  const low=await finish(outsider,600),lowId=(await call('mine',outsider)).top[0].entryId;
  const formerlyPublic=(await call('mine',a)).top[0].entryId;
  assert.equal((await call('mine',a)).top.length,5);
  assert.equal(await one('select count(*)::int v from mighty_private.replay_entries where owner=$1 and hand_id=$2',[a,pre.get(1003)]),0);
  await migration('global_replay_top_ten');
  const hof=async()=>await call('hall');
  const previousHall=await hof();
  await migration('hall_winner_ai');
  const currentHall=await hof();
  assert.deepEqual(currentHall.rows.map(({winnerIsAi,winnerIsTopScorer,...original})=>original),previousHall.rows);
  assert.ok(currentHall.rows.every(row=>row.winnerIsAi.length===row.winners.length));
  const globalScores=h=>h.rows.map(r=>+r.score);
  const unavailable={failure:'unavailable'};
  let g=await hof();
  assert.deepEqual(globalScores(g),[1011,1010,1009,1008,1007,1006,1005,1004,1003,1002]);
  assert.equal(g.more,false);assert.deepEqual(await call('hall',null,null,null,10),{rows:[],more:false});
  assert.deepEqual((await call('hall',null,null,null,5)).rows,g.rows.slice(5));
  assert.notEqual(g.rows[0].entryId,formerlyPublic);
  assert.equal((await call('public-replay',null,null,formerlyPublic)).handId,pre.get(1011)); // Previously shared link.
  assert.deepEqual((await call('mine',a)).top.map(r=>+r.score),[1011,1010,1009,1008,1007]);
  assert.equal((await call('mine',a)).bookmarks[0].handId,pre.get(1002));
  for(const r of g.rows){
    assert.deepEqual(r.winners,['Rank0']);assert.deepEqual(r.winnerIsAi,[false]);assert.deepEqual(r.winnerIsTopScorer,[true]);
    assert.ok(!('nickname' in r||'role' in r));
    assert.notEqual(r.entryId,pre.get(+r.score));
    assert.equal((await call('public-replay',null,null,r.entryId)).handId,pre.get(+r.score));
    assert.ok(!('handId' in r||'owner' in r||'seat' in r));
  }
  assert.deepEqual(await call('replay',a,pre.get(1003)),unavailable); // Global-only.
  assert.deepEqual(await call('public-replay',null,null,lowId),unavailable);
  assert.equal((await call('replay',outsider,low)).handId,low); // Private top below cutoff.
  const tenth=g.rows[9].entryId,tie=await finish(b,1002),tieId=(await call('mine',b)).top[0].entryId;
  assert.equal((await hof()).rows[9].entryId,tenth); // Earlier record wins the tied cutoff.
  assert.deepEqual(await call('public-replay',null,null,tieId),unavailable);
  const high=await finish(c,1010);
  g=await hof();assert.deepEqual(globalScores(g),[1011,1010,1010,1009,1008,1007,1006,1005,1004,1003]);
  assert.deepEqual(g.rows.map(r=>r.place),[1,2,2,4,5,6,7,8,9,10]);
  assert.equal((await call('public-replay',null,null,g.rows[2].entryId)).handId,high);
  assert.deepEqual(await call('public-replay',null,null,tenth),unavailable);
  assert.equal((await call('replay',a,pre.get(1002))).handId,pre.get(1002)); // Bookmark survives.
  assert.deepEqual(await call('replay',b,pre.get(1002)),unavailable);
  assert.deepEqual(await call('save',a,pre.get(1003)),{ok:true});
  assert.equal((await call('replay',a,pre.get(1003))).handId,pre.get(1003));
  await call('remove',a,pre.get(1003));assert.deepEqual(await call('replay',a,pre.get(1003)),unavailable);
  await finish(a,2001);await finish(a,2002); // Trigger maintains ten; an old bookmarked row leaves it.
  assert.equal(await one('select count(*)::int v from mighty_private.replay_entries where owner=$1 and hall',[a]),10);
  assert.equal((await call('replay',a,pre.get(1002))).handId,pre.get(1002));
  assert.equal((await call('mine',a)).top.length,5);
  await finish(outsider,9000,{sub:true});await finish(outsider,9001,{complete:false});
  assert.deepEqual(globalScores(await hof()).slice(0,2),[2002,2001]);
  // Account removal must refill the list, without exposing its old public links.
  await db.query('update auth.users set deleted_at=now() where id=$1',[a]);
  g=await hof();assert.equal((await call('public-replay',null,null,g.rows[0].entryId)).handId,high);
  assert.ok(g.rows.some(r=>r.winners.includes('Rank1')));assert.deepEqual(await call('public-replay',null,null,formerlyPublic),unavailable);
  await db.query('update auth.users set email_confirmed_at=null where id=$1',[c]);
  assert.equal((await call('public-replay',null,null,(await hof()).rows[0].entryId)).handId,tie);
  // Keep two individual bests, but publish just one game, listing both winners.
  const shared=uuid(),at=new Date(Date.UTC(2026,11,5,6)).toISOString();
  const result={won:true,points:19,target:15,declarer:0,friend:1};
  const state={round:{bid:{suit:'S',points:15},result},bots:[false,false,true,true,true],
    gameRecord:{format:1,complete:true,seats:['human','human','ai','ai','ai'].map(initial=>({initial}))}};
  await db.query("insert into mighty_private.hands(id,room,host_id,seats,manifest,state) values($1,'TEST01',$2,array[$2::uuid,$3::uuid,null,null,null],repeat('0',64),$4::jsonb)",[shared,b,outsider,JSON.stringify(state)]);
  for(const u of [b,outsider])await db.query("insert into mighty_private.chip_entries(kind,hand_id,user_id,delta,balance_after,booked_at) values('settlement',$1,$2,3000,4000,$3)",[shared,u,at]);
  await db.query('update mighty_private.hands set settled=true where id=$1',[shared]);
  g=await hof();
  const sharedId=g.rows[0].entryId;
  assert.equal(g.rows[0].place,1);assert.deepEqual(g.rows[0].winners,['Rank1','Rank3']);
  assert.deepEqual(g.rows[0].winnerIsTopScorer,[true,true]);
  // A retained public representative is enough to see all tied scorers,
  // including a player with no retained Hall entry for this hand.
  await db.query("update mighty_private.replay_entries set hall=false where owner=$1 and hand_id=$2",[outsider,shared]);
  assert.deepEqual((await hof()).rows[0].winnerIsTopScorer,[true,true]);
  await db.query("update mighty_private.replay_entries set hall=true where owner=$1 and hand_id=$2",[outsider,shared]);
  assert.equal(g.rows.filter(r=>r.score==='3000').length,1);
  assert.equal((await call('public-replay',null,null,sharedId)).handId,shared);
  assert.equal((await call('mine',b)).top[0].handId,shared);assert.equal((await call('mine',outsider)).top[0].handId,shared);
  assert.notEqual((await call('mine',b)).top[0].entryId,(await call('mine',outsider)).top[0].entryId);
  await db.query('update auth.users set deleted_at=now() where id=$1',[b]);
  g=await hof();assert.equal(g.rows[0].entryId,sharedId);
  assert.deepEqual(g.rows[0].winners,['플레이어 1','Rank3']);
  assert.deepEqual(g.rows[0].winnerIsAi,[false,false]);
  assert.deepEqual(g.rows[0].winnerIsTopScorer,[false,true]);
  await db.query('update auth.users set deleted_at=null where id=$1',[b]);
  // A defending team includes two humans and an original AI. Their highest
  // eligible normalized score determines the game's rank; the AI has no entry.
  const defense=uuid(), mixed={won:false,points:10,target:18,declarer:0,friend:3,misdealDoubles:1};
  const mixedState={round:{bid:{suit:'D',points:18},result:mixed},bots:[true,false,false,true,true],
    names:['AI loser','private seat 2','private seat 3','AI loser 2','AI old nickname'],
    gameRecord:{format:1,complete:true,seats:['ai','human','human','ai','ai'].map((initial,i)=>({initial,...(i===4?{nickname:'온새미'}:{})}))}};
  await db.query("insert into mighty_private.hands(id,room,host_id,seats,manifest,state) values($1,'TEST01',$2,array[null,$2::uuid,$3::uuid,null,null],repeat('0',64),$4::jsonb)",[defense,b,outsider,JSON.stringify(mixedState)]);
  for(const [u,delta] of [[b,6400],[outsider,6200]])await db.query("insert into mighty_private.chip_entries(kind,hand_id,user_id,delta,balance_after,booked_at) values('settlement',$1,$2,$3,8000,$4)",[defense,u,delta,at]);
  await db.query('update mighty_private.hands set settled=true where id=$1',[defense]);
  g=await hof();assert.equal(g.rows[0].score,'3200');assert.deepEqual(g.rows[0].winners,['Rank1','Rank3','AI 온새미']);
  assert.equal(g.rows.filter(r=>r.winners.includes('AI 온새미')).length,1);
  assert.ok(!JSON.stringify(g).match(/private seat|loser|old nickname/));
  assert.deepEqual(g.rows[0].winnerIsAi,[false,false,true]);
  assert.deepEqual(g.rows[0].winnerIsTopScorer,[true,false,false]); // 6400/2 beats 6200/2.
  // Historical humans can share exactly the same "AI …" name as an actual AI.
  // It remains a human seat if an automated substitute played for the account.
  await db.query("update auth.users set raw_user_meta_data=jsonb_build_object('nickname','AI 온새미') where id=$1",[b]);
  await db.query("update mighty_private.hands set state=jsonb_set(state,'{bots,1}','true') where id=$1",[defense]);
  let team=(await hof()).rows[0];
  assert.deepEqual(team.winners,['AI 온새미','Rank3','AI 온새미']);
  assert.deepEqual(team.winnerIsAi,[false,false,true]);assert.equal(team.winnerIsTopScorer[0],false);
  // An unknown non-member must not acquire AI styling from its saved name.
  await db.query("update mighty_private.hands set state=state#-'{gameRecord,seats,4,initial}' where id=$1",[defense]);
  team=(await hof()).rows[0];
  assert.deepEqual(team.winners,['AI 온새미','Rank3','플레이어 5']);
  assert.deepEqual(team.winnerIsAi,[false,false,false]);
  for(const role of ['anon','authenticated']) await assert.rejects(()=>db.transaction(async tx=>{
    await tx.exec('set local role '+role);await tx.query('select mighty_private.replay_hall_page(0)');
  }),e=>e.code==='42501');
  // Declarer and friend both win. The declarer's 2:1 payment is normalized
  // before comparing; only the friend's score counts if the declarer left.
  for(const substituted of [false,true]){
    const id=uuid(),sides={...state,bots:[substituted,false,true,true,true],
      round:{...state.round,result:{...result,misdealDoubles:1}}};
    await db.query("insert into mighty_private.hands(id,room,host_id,seats,manifest,state) values($1,'TEST01',$2,array[$2::uuid,$3::uuid,null,null,null],repeat('0',64),$4::jsonb)",[id,b,outsider,JSON.stringify(sides)]);
    for(const [u,n] of [[b,6800],[outsider,3400]])await db.query("insert into mighty_private.chip_entries(kind,hand_id,user_id,delta,balance_after,booked_at) values('settlement',$1,$2,$3,9000,$4)",[id,u,n,at]);
    await db.query('update mighty_private.hands set settled=true where id=$1',[id]);
    const publicId=await one('select mighty_private.replay_hall_id($1) v',[id]);
    const record=(await hof()).rows.find(r=>r.entryId===publicId);
    assert.equal(record.score,substituted?'1700':'3400');
    assert.deepEqual(record.winnerIsTopScorer,substituted?[false,true]:[true,false]);
  }
  // Ten unique hands remain available, even when all of them have two eligible winners.
  for(let j=0;j<11;j++){
    const id=uuid(),total=5000+j;
    await db.query("insert into mighty_private.hands(id,room,host_id,seats,manifest,state) values($1,'TEST01',$2,array[$2::uuid,$3::uuid,null,null,null],repeat('0',64),$4::jsonb)",[id,b,outsider,JSON.stringify(state)]);
    for(const u of [b,outsider])await db.query("insert into mighty_private.chip_entries(kind,hand_id,user_id,delta,balance_after,booked_at) values('settlement',$1,$2,$3,9000,$4)",[id,u,total,at]);
    await db.query('update mighty_private.hands set settled=true where id=$1',[id]);
  }
  g=await hof();assert.deepEqual(globalScores(g),Array.from({length:10},(_,j)=>5010-j));
  assert.equal(new Set(g.rows.map(r=>r.entryId)).size,10);assert.ok(g.rows.every(r=>r.winners.length===2));
  assert.deepEqual(await call('public-replay',null,null,sharedId),unavailable);
  // Read the real game again through the new public list and its spectator URL.
  // Isolate its five accounts so the intentionally huge fixture scores drop out.
  await db.query('update auth.users set deleted_at=now() where not (id=any($1::uuid[]))',[members]);
  const realList=(await read({op:'hall'})).rows;assert.equal(realList.length,1);
  const row=realList[0],spectator=(await read({op:'public-replay',entryId:row.entryId})).record;
  const winners=members.flatMap((u,i)=>Number(ledger.rows.find(e=>e.user_id===u).delta)>0
    ? [i===0||i===2?'플레이어 '+(i+1):'공개별명'+i]:[]);
  assert.deepEqual(row.winners,winners);assert.deepEqual(row.winnerIsAi,winners.map(()=>false));
  const winningAmounts=members.map(u=>Number(ledger.rows.find(e=>e.user_id===u).delta)).filter(n=>n>0);
  assert.deepEqual(row.winnerIsTopScorer,winningAmounts.map(n=>n===Math.max(...winningAmounts)));
  assert.deepEqual(spectator.winnerNames.filter(Boolean),winners);
  assert.equal(spectator.entryId,row.entryId);assert.equal(spectator.steps.filter(s=>s.event.type==='play').length,50);
  assert.ok(spectator.steps.every(s=>s.hands.every(h=>h===null)&&s.kitty===null&&s.discarded===null));
  for(const secret of [...members,handId,'PRIVATE','@'])assert.ok(!JSON.stringify([row,spectator]).includes(secret));
  assert.equal((await api(new Request('https://offline.invalid',{method:'POST',body:JSON.stringify({op:'public-replay',entryId:handId})}))).status,404);
  for(const role of ['anon','authenticated','service_role'])await assert.rejects(()=>db.transaction(async tx=>{
    await tx.exec('set local role '+role);await tx.query('select * from mighty_private.replay_global_top()');}),e=>e.code==='42501');
  console.log('PASS global ten distinct hands, human and AI winner rosters, stable hand references, historic backfill, personal five, bookmarks, eviction, deterministic ties, inactive accounts, service permissions');
  const owner=uuid();
  await db.query("insert into auth.users(id,email,email_confirmed_at) values($1,'week@example.invalid',now())",[owner]);
  const monday=new Date(await one("select date_trunc('week',now() at time zone 'Asia/Seoul') at time zone 'Asia/Seoul' v")).getTime();
  const boundary=new Date(monday).toISOString(), sunday=new Date(monday-1).toISOString();
  for(let i=0;i<11;i++)await finish(owner,22000+i,{bookedAt:sunday});
  // Pruned under the old per-account rule, but these should win their respective period.
  const doubled=await finish(owner,4000,{exponent:3,bookedAt:sunday});
  const weak=await finish(owner,100,{bookedAt:boundary}),same=await finish(owner,100,{bookedAt:boundary});
  assert.equal(await one('select count(*)::int v from mighty_private.replay_entries where hand_id=$1',[weak]),0);
  await call('save',owner,same);
  await migration('hall_actual_weekly_rankings');
  const baseline={};
  for(const op of ['hall','hall-weekly'])baseline[op]=(await read({op})).rows;
  await migration('hall_misdeal_chip_detail');
  for(const op of ['hall','hall-weekly']){
    const fresh=(await read({op})).rows;
    assert.deepEqual(fresh.map(({misdealDoubles,...unchanged})=>unchanged),baseline[op]);
    assert.ok(fresh.every(r=>Number.isInteger(r.misdealDoubles)));
  }
  const publicId=id=>one('select mighty_private.replay_hall_id($1) v',[id]);
  const all=(await read({op:'hall'})).rows, week=(await read({op:'hall-weekly'})).rows;
  assert.equal(all[0].misdealDoubles,3);
  assert.equal(all.length,10);assert.equal(all[0].score,'32000');assert.equal(all[0].entryId,await publicId(doubled));
  assert.equal(week.some(r=>r.entryId===all[0].entryId),false);
  const weakId=await publicId(weak), sameId=await publicId(same);
  const w1=week.find(r=>r.entryId===weakId),w2=week.find(r=>r.entryId===sameId);
  assert.equal(w1.misdealDoubles,0);assert.equal(w1.score,'100');assert.equal(w1.place,w2.place);
  assert.deepEqual(w1.winnerIsTopScorer,[true]);assert.deepEqual(w1.winnerIsAi,[false]);
  assert.equal((await call('public-replay',null,null,weakId)).handId,weak);
  assert.deepEqual(await call('replay',owner,weak),unavailable);
  const personal=await call('mine',owner);
  assert.equal(personal.top.length,5);assert.equal(personal.top[0].score,'32000');
  assert.equal(personal.bookmarks[0].handId,same);
  assert.ok(!all.some(r=>r.entryId===row.entryId));assert.ok(week.some(r=>r.entryId===row.entryId));
  const weeklyOnly=(await read({op:'public-replay',entryId:row.entryId})).record;
  assert.deepEqual(weeklyOnly,spectator);
  // Future balance-limited transfers still rank the original personal game points.
  const capped=await finish(owner,1,{rawPoints:40000,bookedAt:boundary});
  const champ=(await read({op:'hall-weekly'})).rows[0];assert.equal(champ.entryId,await publicId(capped));
  assert.equal(champ.score,'40000');assert.equal(champ.settledScore,'1');
  for(let i=0;i<10;i++)await finish(owner,200+i,{bookedAt:boundary});
  assert.deepEqual(await call('public-replay',null,null,weakId),unavailable);
  assert.deepEqual(await call('public-replay',null,null,sameId),unavailable);
  assert.equal((await call('replay',owner,same)).handId,same);
  for(const role of ['anon','authenticated']){
    await assert.rejects(()=>call('hall-weekly',null,null,null,0,role),e=>e.code==='42501');
  }
  console.log('PASS multiplied historical/weekly scores, KST Monday boundary, weekly-only masked replays, ties, evictions, personal bookmarks and capped chip amounts');

  {
  // Only already-public hands seed the two leaderboards. Historical names can
  // differ from the current account nickname; compare published ranks/points.
  const periods=['hall','hall-weekly'];
  const boardIds=async op=>(await call(op)).rows.map(r=>[r.entryId,r.place,r.score]);
  const previousBoards=await Promise.all(periods.map(boardIds));
  await migration('materialized_hall_top_ten');
  assert.deepEqual(await Promise.all(periods.map(boardIds)),previousBoards);
  const per=async()=>one("select max(n)::int v from (select count(*) n from mighty_private.hall_ranked_hands group by period) x");
  const current=async()=>one("select count(*)::int v from mighty_private.hall_ranked_hands");
  assert.equal(await per(),10);
  const total=await current();
  await finish(owner,1,{bookedAt:boundary});
  assert.equal(await current(),total);assert.deepEqual(await Promise.all(periods.map(boardIds)),previousBoards);
  const fresh=uuid();await db.query("insert into auth.users(id,email,email_confirmed_at,raw_user_meta_data) values($1,'proof@example.invalid',now(),$2)",[fresh,JSON.stringify({nickname:'현재이름'})]);
  const at=new Date(monday+60000).toISOString();
  const newHand=await finish(fresh,13000,{exponent:2,bookedAt:at,names:['대국별명','AI 두','AI 셋','AI 넷','AI 다섯']});
  const newId=await publicId(newHand);
  for(const op of periods){
    const rows=(await call(op)).rows;assert.equal(rows.length,10);assert.equal(rows[0].entryId,newId);
    assert.equal(rows[0].score,'52000');assert.equal(rows[0].misdealDoubles,2);
    assert.deepEqual(rows[0].winners,['대국별명']);assert.deepEqual(rows[0].winnerIsTopScorer,[true]);
  }
  const beforeDelete=await Promise.all(periods.map(boardIds));
  assert.equal((await call('public-replay',null,null,newId)).winnerNames[0],'대국별명');
  await db.query('update auth.users set deleted_at=now() where id=$1',[fresh]);
  assert.deepEqual(await Promise.all(periods.map(boardIds)),beforeDelete);
  for(const op of periods)assert.deepEqual((await call(op)).rows[0].winners,['대국별명 (탈퇴한 플레이어)']);
  await db.query('delete from auth.users where id=$1',[fresh]);
  const persisted=await call('public-replay',null,null,newId);
  assert.deepEqual(persisted.winnerNames,['대국별명 (탈퇴한 플레이어)',null,null,null,null]);
  assert.equal(persisted.names[0],'플레이어 1');assert.equal(persisted.handId,newHand);
  assert.equal(await one('select count(*)::int v from mighty_private.replay_entries where owner=$1',[fresh]),0);
  const wkOnly=await finish(owner,700,{bookedAt:at});
  const wkOnlyId=await publicId(wkOnly);
  assert(!(await call('hall')).rows.some(r=>r.entryId===wkOnlyId));assert((await call('hall-weekly')).rows.some(r=>r.entryId===wkOnlyId));
  assert.equal((await call('public-replay',null,null,wkOnlyId)).handId,wkOnly);
  // No public access from last week's board after the rollover.
  const pastHand=await finish(owner,100,{bookedAt:sunday}),pastId=await publicId(pastHand);
  assert(!(await call('hall-weekly')).rows.some(r=>r.entryId===pastId));
  assert.deepEqual(await call('public-replay',null,null,pastId),unavailable);
  for(const role of ['anon','authenticated','service_role']){
    await assert.rejects(()=>db.transaction(async tx=>{await tx.exec('set local role '+role);await tx.query('select * from mighty_private.hall_ranked_winners');}),e=>e.code==='42501');
  }
  assert.equal(await per(),10);

  const pairs=async (goneBeforeFinish,alreadyGone=false)=>{
    const a=uuid(),b=uuid(),id=uuid(),seats=[a,b,null,null,null]; const highest=60000;
    for(const uid of [a,b])await db.query("insert into auth.users(id,email,email_confirmed_at) values($1::uuid,($1::uuid)::text||'@example.invalid',now())",[uid]);
    if(alreadyGone)await db.query("delete from auth.users where id=$1",[b]);
    const r={won:true,points:20,target:16,declarer:0,friend:1};
    const s={names:['첫승자',alreadyGone?'예전비공개별명':'둘째승자','AI2','AI3','AI4'],bots:[false,!!goneBeforeFinish,true,true,true],round:{bid:{suit:'H',points:16},result:r},gameRecord:{format:1,complete:true,result:r,seats:['human','human','ai','ai','ai'].map(initial=>({initial}))}};
    await db.query("insert into mighty_private.hands(id,room,host_id,seats,manifest,state) values($1,'PAIR01',$2,$3,repeat('a',64),$4)",[id,a,seats,JSON.stringify(s)]);
    if(goneBeforeFinish)await db.query('delete from auth.users where id=$1',[b]);
    for(const uid of (goneBeforeFinish||alreadyGone?[a]:[a,b]))await db.query("insert into mighty_private.chip_entries(kind,hand_id,user_id,delta,balance_after,booked_at) values('settlement',$1,$2,$3,1000,$4)",[id,uid,highest,at]);
    await db.query('update mighty_private.hands set settled=true where id=$1',[id]);const publicId=await one('select mighty_private.replay_hall_id($1) v',[id]);
    const result=(await call('hall')).rows.filter(r=>r.entryId===publicId);assert.equal(result.length,1);
    const suffix=' (탈퇴한 플레이어)';
    assert.deepEqual(result[0].winners,['첫승자',alreadyGone?'플레이어 2':goneBeforeFinish?'둘째승자'+suffix:'둘째승자']);
    assert.deepEqual(result[0].winnerIsTopScorer,[true,!goneBeforeFinish&&!alreadyGone]);
    if(!alreadyGone&&!goneBeforeFinish){await db.query('delete from auth.users where id=$1',[b]);assert.deepEqual((await call('public-replay',null,null,publicId)).winnerNames,['첫승자','둘째승자'+suffix,null,null,null]);}
    assert.equal(await one('select count(*)::int v from mighty_private.hall_pending_departures where hand_id=$1',[id]),0);
  };
  await pairs(false);await pairs(true);await pairs(false,true);
  console.log('PASS materialized top tens, migration parity, score thresholds, Monday buckets, separate private library, frozen match names, withdrawal and public replay');
  }
}finally{await db.close();}

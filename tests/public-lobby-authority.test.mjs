import test from 'node:test';
import assert from 'node:assert/strict';
import {operateLobby} from '../supabase/functions/public-lobby/lobby.js';
import {lobbyHandler} from '../supabase/functions/public-lobby/handler.js';
import {createGame,getSpectatorView} from '../table-deal.js';
import {isRandomSeatModel} from '../lab/table-agents.js';

const founder = {name:'별',credential:'a'.repeat(64),id:crypto.randomUUID()};
const guest = {name:'달',credential:'b'.repeat(64),id:crypto.randomUUID()};
const observer = {name:'구름',credential:'c'.repeat(64),id:null};

function lobby() {
  let time = 1000, row = {roomId:null,revision:0,state:null,legacy:false}, hand;
  const archive = [], starts = [], leaves = [], links = [];
  const api = {
    async read() { return structuredClone(row); },
    async commit({p_revision,p_state,p_room_id,p_message,p_hand}) {
      if (row.revision !== p_revision) return {applied:false};
      if (p_message) archive.push(p_message);
      if (p_hand) links.push(p_hand);
      row = {...row,revision:p_revision+1,state:structuredClone(p_state),roomId:p_state ? p_room_id : null};
      return {revision:row.revision,applied:true};
    },
    canPlay:async () => {},
    activeHand:async () => null,
    chips:{
      async start(spec) {
        assert.equal(row.state.offer.status,'starting');
        assert.equal(row.state.offer.manifest.length,64);
        assert.deepEqual(links.at(-1),{id:spec.handId,hostId:spec.host});
        if (!hand) {
          starts.push(spec);
          hand = {handId:spec.handId,revision:0,bots:spec.seats.map(id => !id),pace:'normal',autoPlay:true,
            publicGame:getSpectatorView(createGame({rules:spec.rules,firstSeat:spec.firstSeat}))};
        }
        return hand;
      },
      async read() {return hand;},
      async leave(handId,accountId,finish) {leaves.push([handId,accountId,finish]);},
    },
  };
  const call = (user,op,fields = {}) => operateLobby({slot:2,credential:user.credential,name:user.name,
    roomId:row.roomId,requestId:crypto.randomUUID(),op,after:0,...fields},user.id,api,()=>time);
  return {call,api,archive,starts,leaves,get row() {return row;},elapse(ms) {time+=ms;}};
}

test('polls alone do not count as input; the inactive host leaves and transfers authority',async()=>{
  const l=lobby();
  await l.call(founder,'join',{activity:1000});await l.call(guest,'join',{activity:1000});
  for(let n=0;n<5;n++){
    l.elapse(30000);await l.call(founder,'poll',{activity:1000});await l.call(guest,'poll',{activity:1001+n});
  }
  l.elapse(30000);
  await assert.rejects(l.call(founder,'poll',{activity:999999}),{code:'TABLE_IDLE'});
  const view=await l.call(guest,'poll');
  assert.equal(view.isHost,true);assert.equal(Object.keys(l.row.state.members).length,1);
});
test('the server removes a broke participant at settlement and keeps the other player',async()=>{
  const l=lobby();await l.call(founder,'join');await l.call(guest,'join');
  const {offer}=await l.call(founder,'start');
  for(const user of [founder,guest])await l.call(user,'ready',{handId:offer.handId,accepted:true});
  const receipt=await l.api.chips.read();
  l.api.chips.read=async()=>({...receipt,revision:1,emptyAccounts:[founder.id],
    publicGame:{...receipt.publicGame,phase:'result',turn:null,bid:{seat:0,points:15,suit:'H'},declarer:0,friend:null,friendKnown:true,
      result:{won:false,points:14,target:15,declarer:0,friend:null}}});
  await assert.rejects(l.call(founder,'poll'),{code:'NO_CHIPS'});
  assert.equal((await l.call(guest,'poll')).isHost,true);
  assert.equal(l.leaves.length,0); // already settled, never hand it to AI twice
});

test('idling during a live game hands just this seat to AI, even if another member detects it first',async()=>{
  const l=lobby();await l.call(founder,'join',{activity:1});await l.call(guest,'join',{activity:1});
  const {offer}=await l.call(founder,'start');
  for(const u of [founder,guest])await l.call(u,'ready',{handId:offer.handId,accepted:true});
  for(let n=0;n<5;n++){
    l.elapse(30_000);await l.call(founder,'poll',{activity:1});await l.call(guest,'poll',{activity:10+n});
  }
  l.elapse(30_000);const reply=await l.call(guest,'poll',{activity:20});
  assert.equal(reply.isHost,true);
  assert.deepEqual(l.leaves.map(([h,id])=>[h,id]),[[offer.handId,founder.id]]);
  await assert.rejects(l.call(founder,'poll'),{code:'TABLE_IDLE'});
});

test('server enforcement also covers older clients; a real hand action counts but automatic polls do not',async()=>{
  const l=lobby();await l.call(founder,'join');await l.call(guest,'join');
  const {offer}=await l.call(founder,'start');
  for(const u of [founder,guest])await l.call(u,'ready',{handId:offer.handId,accepted:true});
  const hand=await l.api.chips.read();let lastInput=null;
  l.api.chips.read=async()=>({...hand,humanInput:{[guest.id]:lastInput}});
  for(let n=0;n<5;n++){
    l.elapse(30_000);await l.call(founder,'poll');await l.call(guest,'poll');
  }
  lastInput=178000;l.elapse(30_000);
  assert.equal((await l.call(guest,'poll')).isHost,true);
  await assert.rejects(l.call(founder,'poll'),{code:'TABLE_IDLE'});
  assert.equal(l.leaves.length,1);
});

test('public lobby handles concurrent joins, seating, authority, transfers and stale room editions',async () => {
  const l = lobby();
  await assert.rejects(l.call(observer,'join'),{status:401});
  const [host,visitor] = await Promise.all([l.call(founder,'join'),l.call(guest,'join')]);
  assert.equal(host.roomId,visitor.roomId);
  assert.notEqual(host.isHost,visitor.isHost);
  const first = host.isHost ? founder : guest, second = host.isHost ? guest : founder;
  assert.deepEqual([host.view.seat,visitor.view.seat].sort(),[0,1]);
  await l.call(observer,'join');
  await assert.rejects(l.call(observer,'seat',{target:1,revision:0}),{status:401});
  await assert.rejects(l.call(second,'settings',{key:'pace',value:'fast'}),{status:403});
  const before = await l.call(first,'poll');
  const moved = await l.call(first,'seat',{target:2,revision:before.view.revision});
  const swapped = await l.call(second,'swap',{target:2,revision:moved.view.revision});
  const done = await l.call(first,'swap-answer',{accepted:true,revision:swapped.view.revision});
  assert.equal(done.view.players[2].name,second.name);
  await l.call(first,'leave');
  assert.equal((await l.call(second,'poll')).isHost,true);
  assert.equal(l.row.state.controlTerm,2);
  const oldRoom = l.row.roomId;
  await l.call(second,'leave');
  assert.equal((await l.call(observer,'poll')).isHost,true);
  const promoted = await l.call(founder,'join');
  assert.equal(promoted.isHost,true);
  assert.equal((await l.call(observer,'poll')).view.spectator,true);
  await l.call(founder,'leave');
  await l.call(observer,'leave');
  assert.equal(l.row.state,null);
  assert.notEqual((await l.call(founder,'join')).roomId,oldRoom);
  await assert.rejects(l.call(second,'poll',{roomId:oldRoom}),{code:'LOBBY_ROOM_CHANGED'});
});

test('automatic seats respect wallet eligibility, intentional watching and reconnects',async () => {
  const l = lobby();
  l.api.canPlay = async () => {throw Object.assign(new Error('칩 부족'),{status:403});};
  assert.equal((await l.call(founder,'join')).view.spectator,true);
  await assert.rejects(l.call(founder,'reserve',{wanted:true}),{status:403});
  let checks = 0;
  l.api.canPlay = async () => {checks++;};
  const seated = await l.call(guest,'join');
  assert.equal(seated.view.seat,0);
  assert.equal((await l.call(guest,'join')).view.seat,0);
  const secondTab = {...guest,credential:'d'.repeat(64)};
  assert.equal((await l.call(secondTab,'join')).view.spectator,true);
  await assert.rejects(l.call(secondTab,'reserve',{wanted:true}),{status:409});
  assert.equal((await l.call(observer,'join')).view.spectator,true);
  await l.call(guest,'watch');
  assert.equal((await l.call(guest,'join')).view.spectator,true);
  await l.call(guest,'leave');
  assert.equal((await l.call(guest,'join',{watchOnly:true})).view.spectator,true);
  assert.equal(checks,1);
});

test('concurrent arrivals share the last available chair and leave the reservation queue opt-in',async () => {
  const l = lobby();
  const entrants = Array.from({length:6},(_,i) => ({name:`참가자${i+1}`,
    credential:(i+1).toString(16).padStart(64,'0'),id:crypto.randomUUID()}));
  for (const user of entrants.slice(0,4)) await l.call(user,'join');
  const arrivals = entrants.slice(4);
  const replies = await Promise.all(arrivals.map(user => l.call(user,'join')));
  assert.deepEqual(replies.map(r => r.view.seat).sort(),[-1,4]);
  const waiting = replies.findIndex(r => r.view.spectator);
  assert.equal(replies[waiting].view.reservation,null);
  await l.call(arrivals[waiting],'reserve',{wanted:true});
  await l.call(entrants[1],'leave');
  assert.equal((await l.call(arrivals[waiting],'poll')).view.seat,1);
  assert.equal((await l.call(entrants[1],'join')).view.spectator,true);
});

test('chat is archived once and delivered only for the current visit',async () => {
  const l = lobby();
  await l.call(founder,'join');
  const requestId = crypto.randomUUID();
  await l.call(founder,'chat',{text:'먼저 보낸 메시지',requestId});
  await l.call(founder,'chat',{text:'먼저 보낸 메시지',requestId});
  assert.equal(l.archive.length,1);
  const entrant = await l.call(observer,'join');
  assert.deepEqual(entrant.messages,[]);
  l.elapse(1000);
  await l.call(founder,'chat',{text:'지금 보낸 메시지'});
  const delivered = await l.call(observer,'poll',{after:0});
  assert.deepEqual(delivered.messages.map(m => [m.id,m.text,m.own]),[[2,'지금 보낸 메시지',false]]);
  await l.call(observer,'join');
  assert.deepEqual((await l.call(observer,'poll',{after:0})).messages,[]);
  assert.ok(!JSON.stringify(delivered).includes(l.row.state.controlKey));
  assert.ok(!JSON.stringify(delivered).includes(Object.keys(l.row.state.members)[0]));
  assert.ok(!JSON.stringify(delivered).includes(founder.id));
});

test('a retired preference or waiting roster is replaced once in a public lobby',async () => {
  const l = lobby();
  const joined = await l.call(founder,'join',{preferences:{modelChoice:'contract_search'}});
  assert.equal(joined.view.modelChoice,'random');
  assert.ok(joined.view.botModels.every(isRandomSeatModel));

  for (const choice of ['heuristic','random']) {
    l.row.state.session.modelChoice = choice;
    l.row.state.session.models[2] = choice === 'random' ? 'astra_62_v3' : 'heuristic';
    const waiting = await l.call(founder,'poll');
    assert.equal(waiting.view.modelChoice,'random');
    assert.ok(waiting.view.botModels.every(isRandomSeatModel));
    const version = l.row.revision;
    assert.deepEqual((await l.call(founder,'poll')).view.botModels,waiting.view.botModels);
    assert.equal(l.row.revision,version);
  }
  await assert.rejects(l.call(founder,'settings',{key:'modelChoice',value:'recurrent_balanced'}));
  const manual = await l.call(founder,'settings',{key:'modelChoice',value:'astra_62_v3'});
  assert.deepEqual(manual.view.botModels,Array(5).fill('astra_62_v3'));
  assert.deepEqual((await l.call(founder,'start')).offer.models,manual.view.botModels);
});

test('a public hand keeps the models in its offer through play and selects current models for the next offer',async () => {
  const l = lobby();
  await l.call(founder,'join');
  const {offer} = await l.call(founder,'start');
  const oldModels = ['contract_search','astra_62_v3','recurrent_balanced','claude_opus55_v3','heuristic'];
  l.row.state.session.models = [...oldModels];
  l.row.state.offer.spec.models = [...oldModels];
  const pending = await l.call(founder,'poll');
  assert.deepEqual(pending.offer.models,oldModels);
  assert.deepEqual(pending.view.botModels,oldModels);
  const started = await l.call(founder,'ready',{accepted:true,handId:offer.handId});
  assert.deepEqual(started.view.botModels,oldModels);
  assert.deepEqual(l.starts[0].models,oldModels);

  const hand = await l.api.chips.read();
  l.api.chips.read = async () => ({...hand,revision:1,publicGame:{...hand.publicGame,phase:'result',turn:null,
    bid:{seat:0,points:15,suit:'H'},declarer:0,friend:null,friendKnown:true,
    result:{won:true,points:15,target:15,declarer:0,friend:null}}});
  assert.deepEqual((await l.call(founder,'poll')).view.botModels,oldModels);
  l.elapse(10_000);
  const next = await l.call(founder,'poll');
  assert.notEqual(next.offer.handId,offer.handId);
  assert.ok(next.offer.models.every(isRandomSeatModel));
  assert.deepEqual(next.view.botModels,next.offer.models);
});

test('a legacy public table finishes its signed offer with the fixed clock and drops queued clock edits',async () => {
  const l = lobby();
  const joined = await l.call(founder,'join',{preferences:{autoPlay:false}});
  assert.equal(joined.view.autoPlay,true);
  assert.equal((await l.call(founder,'settings',{key:'autoPlay',value:false})).view.autoPlay,true);
  const {offer} = await l.call(founder,'start');
  assert.equal(Object.hasOwn(offer,'autoPlay'),false);
  l.row.state.session.autoPlay = false;
  l.row.state.offer.spec.autoPlay = false;
  const pending = await l.call(founder,'poll');
  assert.equal(pending.offer.handId,offer.handId);
  assert.equal(pending.offer.autoPlay,false);
  assert.equal(pending.view.autoPlay,false,'a cached client can confirm the exact pending manifest');
  const started = await l.call(founder,'ready',{accepted:true,handId:offer.handId});
  assert.equal(started.view.autoPlay,true);
  assert.equal(l.starts[0].handId,offer.handId);
  l.row.state.effects.push({op:'setting',id:crypto.randomUUID(),handId:offer.handId,key:'autoPlay',value:false});
  l.api.chips.setting = assert.fail;
  assert.equal((await l.call(founder,'poll')).view.autoPlay,true);
  assert.deepEqual(l.row.state.effects,[]);
  assert.equal((await l.call(founder,'settings',{key:'autoPlay',value:false})).view.autoPlay,true);
});

test('fresh visitor can reopen an expired edition and active guests take over without the founder',async () => {
  const l = lobby();
  const a = await l.call(founder,'join');
  await l.call(guest,'join');
  l.elapse(90_000);
  await l.call(guest,'poll');
  l.elapse(31_000);
  assert.equal((await l.call(guest,'poll')).isHost,true);
  await assert.rejects(l.call(founder,'poll'),{code:'LOBBY_MEMBERSHIP_EXPIRED'});
  l.elapse(121_000);
  assert.notEqual((await l.call(founder,'join')).roomId,a.roomId);
});

test('deals start after durable participant consent and preserve ownership on departure',async () => {
  const l = lobby();
  await l.call(founder,'join');
  await l.call(guest,'join');
  await l.call(observer,'join');
  const offered = await l.call(founder,'start');
  const late = {...guest,id:crypto.randomUUID(),credential:'e'.repeat(64)};
  const watching = await l.call(late,'join');
  assert.equal(watching.view.spectator,true);
  assert.equal(watching.view.reservation,null);
  await l.call(late,'leave');
  await l.call(observer,'reserve',{wanted:false});
  const handId = offered.offer.handId;
  assert.equal((await l.call(observer,'poll')).offer,null);
  await l.call(founder,'ready',{accepted:true,handId});
  assert.equal(l.starts.length,0);
  const started = await l.call(guest,'ready',{accepted:true,handId});
  assert.equal(l.starts.length,1);
  assert.equal(started.view.chipHandId,handId);
  const watched = await l.call(observer,'poll');
  assert.deepEqual(watched.view.game.hand,[]);
  assert.equal(watched.view.game.seat,-1);
  await l.call(founder,'depart',{handId,wanted:true});
  assert.equal((await l.call(founder,'poll')).view.departing,true);
  await l.call(founder,'leave');
  assert.deepEqual(l.leaves,[[handId,founder.id,false]]);
  assert.equal((await l.call(guest,'poll')).isHost,true);
  const newcomer = await l.call(founder,'join');
  assert.equal(newcomer.view.spectator,true);
  assert.equal(newcomer.view.reservation,null);
  assert.equal((await l.call(founder,'reserve',{wanted:true})).view.reservation.position,1);
  await l.call(guest,'watch');
  assert.deepEqual(l.leaves.at(-1),[handId,guest.id,false]);
  await l.call(guest,'leave');
  await l.call(founder,'leave');
  await l.call(observer,'leave');
  assert.deepEqual(l.leaves.at(-1),[handId,founder.id,true]);
  assert.equal(l.row.state.host,null);
});

test('an unchanged chip revision skips a second hand read while active',async () => {
  const l = lobby();
  await l.call(founder,'join');
  const offer = (await l.call(founder,'start')).offer;
  await l.call(founder,'ready',{accepted:true,handId:offer.handId});
  const savedRead = l.api.chips.read;
  let reads = 0;
  l.api.chips.read = async id => {reads++; return savedRead(id);};
  l.api.read = async () => ({...structuredClone(l.row),chipRevision:l.row.state.session.chipRevision});
  await l.call(founder,'poll');
  assert.equal(reads,0);
  l.api.read = async () => ({...structuredClone(l.row),chipRevision:l.row.state.session.chipRevision+1});
  await l.call(founder,'poll');
  assert.equal(reads,1);
});

test('a public lobby releases an expired misdeal exactly once even when the chip revision is unchanged',async () => {
  const l = lobby();
  await l.call(founder,'join');
  const offer = (await l.call(founder,'start')).offer;
  await l.call(founder,'ready',{accepted:true,handId:offer.handId});
  const prior = await l.api.chips.read(offer.handId);
  const open = {...prior,revision:prior.revision+1,publicGame:{...prior.publicGame,dealNo:2}};
  const masked = {...open,publicGame:{...open.publicGame,turn:null,misdealRevealPending:true,lastMisdeal:{until:4000}}};
  let receipt = masked, reads = 0;
  l.api.read = async () => ({...structuredClone(l.row),chipRevision:open.revision});
  l.api.chips.read = async () => {reads++; return receipt;};
  await l.call(founder,'poll');
  assert.equal(l.row.state.session.round.misdealRevealPending,true);
  receipt = open;
  l.elapse(2999);
  await l.call(founder,'poll');
  assert.equal(reads,1);
  l.elapse(1);
  const joined = await l.call(observer,'join');
  assert.equal(joined.view.game.turn,open.publicGame.turn);
  assert.equal(joined.view.game.lastMisdeal,undefined);
  assert.equal(l.row.state.session.round.misdealRevealPending,undefined);
  await l.call(observer,'poll');
  assert.equal(reads,2);
});

test('a jsonb-equivalent checkpoint does not write for idle polls',async () => {
  const l = lobby();
  await l.call(founder,'join');
  const revision = l.row.revision;
  function reverse(value) {
    if (Array.isArray(value)) return value.map(reverse);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).reverse().map(([k,v])=>[k,reverse(v)]));
    return value;
  }
  l.api.read = async () => reverse(l.row);
  await l.call(founder,'poll',{requestId:null});
  assert.equal(l.row.revision,revision);
});

test('compact lobby polls require the same edition, member, cursor and current revision',async () => {
  const l = lobby();
  const full = await l.call(founder,'join');
  const known = {knownVersion:full.version,after:full.cursor};
  assert.deepEqual(await l.call(founder,'poll',known),
    {roomId:full.roomId,version:full.version,cursor:full.cursor,unchanged:true});
  await assert.rejects(l.call({...founder,id:guest.id},'poll',known),{status:403});
  await assert.rejects(l.call(observer,'poll',known),{status:410});
  await assert.rejects(l.call(founder,'poll',{...known,roomId:crypto.randomUUID()}),{code:'LOBBY_ROOM_CHANGED'});
  assert.ok((await l.call(founder,'poll')).view); // Existing clients always receive the full view.
  const chat = await l.call(founder,'chat',{text:'새 메시지'});
  assert.equal((await l.call(founder,'poll',known)).messages[0].text,'새 메시지');
  assert.equal((await l.call(founder,'poll',{...known,knownVersion:chat.version})).messages.length,1);
  l.elapse(20_000);
  const renewed = await l.call(founder,'poll',{knownVersion:chat.version,after:chat.cursor});
  assert.ok(renewed.version > chat.version && renewed.view);
  const offer = await l.call(founder,'start');
  assert.equal((await l.call(founder,'poll',{knownVersion:offer.version,after:offer.cursor})).offer.handId,offer.offer.handId);
});

test('compact polls still consult changed chip revisions, reveal timers and expired visitors',async () => {
  const l = lobby();
  await l.call(founder,'join');
  await l.call(observer,'join');
  const {offer} = await l.call(founder,'start');
  const start = await l.call(founder,'ready',{accepted:true,handId:offer.handId});
  let chipRevision = l.row.state.session.chipRevision;
  l.api.read = async () => ({...structuredClone(l.row),chipRevision});
  const known = {knownVersion:start.version,after:start.cursor};
  assert.equal((await l.call(founder,'poll',known)).unchanged,true);
  chipRevision++;
  const original = await l.api.chips.read();
  const visible = {...original,revision:chipRevision,publicGame:{...original.publicGame,dealNo:2}};
  let next = {...visible,publicGame:{...visible.publicGame,turn:null,misdealRevealPending:true,lastMisdeal:{until:2000}}};
  l.api.chips.read = async () => next;
  const reveal = await l.call(founder,'poll',known);
  assert.equal(reveal.view.game.misdealRevealPending,true);
  l.elapse(1000);
  next = visible;
  const after = await l.call(founder,'poll',{knownVersion:reveal.version,after:reveal.cursor});
  assert.equal(after.view.game.turn,visible.publicGame.turn);
  l.elapse(110_000);
  const renew = await l.call(founder,'poll',{knownVersion:after.version,after:after.cursor});
  l.elapse(9000);
  const expired = await l.call(founder,'poll',{knownVersion:renew.version,after:renew.cursor});
  assert.ok(expired.view);
  assert.equal(Object.keys(l.row.state.members).length,1);
});

test('public lobby rejects invalid user tokens before service-role access',async () => {
  const urls = [];
  const handler = lobbyHandler({url:'https://test.invalid',publicKey:'publishable',serviceKey:'secret',
    send:async (url,init) => {urls.push(url); assert.equal(init.headers.apikey,'publishable'); return new Response('{}',{status:401});}});
  const response = await handler(new Request('https://test.invalid/functions/v1/public-lobby',{method:'POST',
    headers:{Authorization:'Bearer expired'},body:JSON.stringify({slot:1,op:'join'})}));
  assert.equal(response.status,401);
  assert.deepEqual(urls,['https://test.invalid/rest/v1/rpc/mighty_game_session']);
});

test('an unsettled hand is checked with the visitor token before automatic seating only',async () => {
  const l = lobby();
  const activeHand = crypto.randomUUID();
  const sid=crypto.randomUUID();
  const personal = [];
  const handler = lobbyHandler({url:'https://test.invalid',publicKey:'publishable',serviceKey:'secret',
    send:async (url,init) => {
      const path = new URL(url).pathname;
      if (path === '/rest/v1/rpc/mighty_game_session') return Response.json({id:founder.id,session_id:sid,email_confirmed_at:'2026-11-29'});
      if (path === '/rest/v1/rpc/mighty_lobby_read') return Response.json(await l.api.read());
      if (path === '/rest/v1/rpc/mighty_lobby_session_commit') {
        const args=JSON.parse(init.body);assert.equal(args.p_actor,founder.id);assert.equal(args.p_session,sid);
        return Response.json(await l.api.commit(args));
      }
      personal.push([path,init.headers.apikey,init.headers.Authorization]);
      if (path === '/rest/v1/rpc/chip_wallet') return Response.json({balance:100});
      if (path === '/rest/v1/rpc/chips_active_hand') return Response.json(activeHand);
      assert.fail(`unexpected RPC ${path}`);
    }});
  const call = async (op,fields = {}) => {
    const response = await handler(new Request('https://test.invalid/functions/v1/public-lobby',{method:'POST',
      headers:{Authorization:'Bearer visitor'},body:JSON.stringify({op,slot:2,credential:founder.credential,
        name:founder.name,roomId:l.row.roomId,requestId:crypto.randomUUID(),...fields})}));
    assert.equal(response.status,200);
    return response.json();
  };
  const joined = await call('join');
  assert.equal(joined.view.spectator,true);
  assert.equal(joined.view.reservation,null);
  assert.equal((await call('seat',{revision:joined.view.revision,target:3})).view.seat,3);
  assert.deepEqual(personal,[['/rest/v1/rpc/chip_wallet','publishable','Bearer visitor'],
    ['/rest/v1/rpc/chips_active_hand','publishable','Bearer visitor'],['/rest/v1/rpc/chip_wallet','publishable','Bearer visitor']]);
});

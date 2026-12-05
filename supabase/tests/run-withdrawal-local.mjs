// Exercises an Auth hard delete in a disposable PostgreSQL database.
// No real Auth accounts, external mail, keys, or hosted project connection.
import assert from 'node:assert/strict';
import {randomUUID as uuid} from 'node:crypto';
import {readdir,readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
const native=process.argv[2]==='--native';
const db=native?await (await import('./native-chip-economy-db.mjs')).localNativeDB(process.argv[3],process.argv[4]):
  new (await import(process.argv[2]?pathToFileURL(resolve(process.argv[2])).href:'@electric-sql/pglite')).PGlite();
const dir=new URL('../migrations/',import.meta.url);
const q=(sql,args=[])=>db.query(sql,args), v=async(sql,args=[]) => (await q(sql,args)).rows[0].v;
const as=(role,sql,args=[])=>db.transaction(async tx=>{await tx.exec('set local role '+role);return tx.query(sql,args);});
const gone=uuid(),kept=uuid(),room=uuid(),priv=uuid(),archive=uuid(),hand=uuid(),thread=uuid(),post=uuid(),notify=uuid(),request=uuid();
const actor=id=>q("select set_config('request.jwt.claim.sub',$1,false)",[id]);
const status=()=>v('select mighty_private.chip_issuance_status() v');
const call=(op,owner,h)=>v('select public.mighty_replay_vault($1,$2,$3,null,0) v',[op,owner,h]);
try {
  await db.exec(`create role anon;create role authenticated;create role service_role bypassrls;
    create schema auth; grant usage on schema auth to anon,authenticated,service_role;
    create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz,deleted_at timestamptz,raw_user_meta_data jsonb,
      banned_until timestamptz,updated_at timestamptz,created_at timestamptz,last_sign_in_at timestamptz);
    create table auth.sessions(id uuid primary key,user_id uuid references auth.users on delete cascade,created_at timestamptz,not_after timestamptz);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    create function auth.jwt() returns jsonb language sql stable as $$ select nullif(current_setting('request.jwt.claims',true),'')::jsonb $$;
    create schema vault;create function vault.create_secret(text,text) returns uuid language sql as $$select gen_random_uuid()$$;
    create schema cron;create function cron.schedule(text,text,text) returns integer language sql as $$select 1$$;`);
  for(const file of (await readdir(dir)).sort()){
    if(!file.endsWith('.sql')||file.includes('_chip_clock.sql'))continue;
    try{await db.exec(await readFile(new URL(file,dir),'utf8'));}catch(e){throw new Error(file+': '+e.message,{cause:e});}
  }
  assert.equal((await as('service_role','select public.mighty_withdrawal_ready() v')).rows[0].v,true);
  for(const role of ['anon','authenticated']) await assert.rejects(as(role,'select public.mighty_withdrawal_ready()'),e=>e.code==='42501');
  await db.exec('alter table mighty_private.hands disable trigger mighty_withdraw_hand_gate');
  assert.equal((await as('service_role','select public.mighty_withdrawal_ready() v')).rows[0].v,false);
  await db.exec('alter table mighty_private.hands enable trigger mighty_withdraw_hand_gate');
  const email='retired@example.invalid';
  for(const [id,nick,mail] of [[gone,'withdrawn name',email],[kept,'friend','kept@example.invalid']]){
    await q("insert into auth.users(id,email,email_confirmed_at,raw_user_meta_data) values($1,$2,now(),jsonb_build_object('nickname',$3::text))",[id,mail,nick]);
    await q('insert into auth.sessions(id,user_id,created_at) values($1,$2,now())',[uuid(),id]);
  }
  await actor(gone); await q("select public.mighty_change_nickname('new old name','withdrawn name',$1)",[request]);
  for(const [id,code] of [[room,'PUB001'],[priv,'PRIV01']])
    await q("insert into mighty_private.chat_rooms(id,room,owner_id,controller_id,controller_digest,successors) values($1,$2,$3,$3,sha256('credential'),jsonb_build_array(jsonb_build_object('accountId',$3::uuid),jsonb_build_object('accountId',$4::uuid)))",[id,code,gone,kept]);
  await q("update mighty_private.public_lobbies set room_id=$1,revision=1,state=$2::jsonb where slot=1",[room,JSON.stringify({members:{old:{accountId:gone,seenAt:123},other:{accountId:kept,seenAt:123}}})]);
  await q("insert into mighty_private.chat_messages(room_id,seq,request_id,seat,nickname,body) values($1,1,$2,0,'friend','keep this')",[room,uuid()]);
  await q("insert into mighty_private.chat_hand_links(host_id,hand_id,room_id) values($1,$2,$3)",[gone,hand,room]);
  await q("insert into mighty_private.support_threads(id,owner_id,title) values($1,$2,'private')",[thread,gone]);
  await q("insert into mighty_private.support_messages(id,thread_id,is_admin,body) values($1,$1,false,'private body')",[thread]);
  await q("insert into mighty_private.community_posts(id,owner_id,request_id,nickname,title,body) values($1,$2,$3,'former','private old title','remove my message')",[post,gone,uuid()]);
  for(const who of [gone,kept]) await q("insert into mighty_private.community_comments(post_id,owner_id,request_id,nickname,body) values($1,$2,$3,'member','comment')",[post,who,uuid()]);
  await q("insert into mighty_private.announcements(id,author_id,subject,body) values($1,$2,'test','test')",[notify,kept]);
  await q("insert into mighty_private.announcement_targets values($1,$2,sha256('old-address@example.invalid'))",[notify,gone]);
  for(const mail of [email,'old-address@example.invalid','kept@example.invalid']) await q("select mighty_private.enqueue_mail('announcement',$1,$2,'test','test')",[notify,mail]);
  const names=['new old name','friend','AI 3','AI 4','AI 5'];
  const result={won:true,declarer:1,friend:0,points:20,target:15};
  const deal={names,bots:[false,false,true,true,true],round:{bid:{suit:'C'},result},gameRecord:{format:1,complete:true,result,seats:[{initial:'human'},{initial:'human'},...Array(3).fill({initial:'ai'})]}};
  await q("insert into mighty_private.hands(id,room,host_id,seats,manifest,state) values($1,'PAST01',$2,array[$2::uuid,$3::uuid,null,null,null],repeat('a',64),$4)",[archive,gone,kept,JSON.stringify(deal)]);
  for(const [id,delta] of [[gone,10],[kept,20]]){
    const amt=await v('update mighty_private.wallets set balance=balance+$2 where user_id=$1 returning balance v',[id,delta]);
    await q("insert into mighty_private.chip_entries(user_id,kind,hand_id,delta,balance_after) values($1,'settlement',$2,$3,$4)",[id,archive,delta,amt]);
  }
  await q('update mighty_private.hands set settled=true where id=$1',[archive]);
  assert.deepEqual((await call('replay',kept,archive)).names,names);
  await q("insert into mighty_private.hands(id,room,host_id,seats,manifest,state) values($1,'OPEN01',$2,array[$2::uuid,$3::uuid,null,null,null],repeat('b',64),$4)",[hand,gone,kept,JSON.stringify({...deal,round:{result:null}})]);
  await q("update mighty_private.wallets set active_hand=$1 where user_id=any($2::uuid[])",[hand,[gone,kept]]);
  await q('delete from auth.users where id=$1',[gone]);
  assert.equal((await status()).difference,'0');
  assert.equal((await status()).baselineDifference,'0');
  for(const [sql,args] of [
    ['select count(*) v from mighty_private.login_events where user_id=$1',[gone]],
    ['select count(*) v from mighty_private.nickname_changes where owner=$1',[gone]],
    ['select count(*) v from mighty_private.replay_entries where owner=$1',[gone]],
    ['select count(*) v from mighty_private.support_messages where thread_id=$1',[thread]],
    ['select count(*) v from mighty_private.announcement_targets where member_id=$1',[gone]],
    ["select count(*) v from mighty_private.mail_delivery where recipient in ($1,'old-address@example.invalid')",[email]],
    ['select count(*) v from mighty_private.community_comments where owner_id=$1',[gone]]
  ]) assert.equal(+(await v(sql,args)),0,sql);
  assert.equal(+(await v('select count(*) v from mighty_private.community_comments where owner_id=$1',[kept])),1);
  assert.equal(await v('select (deleted and owner_id is null and body<>$2) v from mighty_private.community_posts where id=$1',[post,'remove my message']),true);
  assert.equal(+(await v("select count(*) v from mighty_private.mail_delivery where recipient='kept@example.invalid'")),1);
  assert.equal(await v('select active_hand v from mighty_private.wallets where user_id=$1',[gone]),hand);
  assert.equal(await v('select room_id v from mighty_private.chat_hand_links where hand_id=$1',[hand]),room);
  assert.equal(+(await v('select count(*) v from mighty_private.chat_messages where room_id=$1',[room])),1);
  assert.equal(await v("select state#>>'{members,old,seenAt}' v from mighty_private.public_lobbies where slot=1"),'0');
  assert.equal(await v("select state#>>'{members,other,seenAt}' v from mighty_private.public_lobbies where slot=1"),'123');
  assert.equal(await v("select (controller_digest<>sha256('credential') and lease_until<=now() and jsonb_array_length(successors)=1) v from mighty_private.chat_rooms where id=$1",[priv]),true);
  assert.deepEqual((await call('replay',kept,archive)).names,['탈퇴 회원',...names.slice(1)]);
  await assert.rejects(call('mine',gone,null),e=>e.code==='42501');
  assert(!JSON.stringify(await call('hall',null,null)).includes('new old name'));
  await assert.rejects(q("insert into mighty_private.hands(id,room,host_id,seats,manifest,state) values($1,'FAIL01',$2,array[$2::uuid,null,null,null,null],repeat('b',64),'{}')",[uuid(),gone]),e=>e.code==='42501');
  await q("select public.chips_update_hand($1,0,$2::jsonb,$3::jsonb)",[hand,JSON.stringify({...deal,manifest:'b'.repeat(64),gameRecord:{...deal.gameRecord,complete:false}}),JSON.stringify([-20,5,5,5,5])]);
  assert.equal(await v('select settled v from mighty_private.hands where id=$1',[hand]),true);
  assert.equal(await v('select active_hand v from mighty_private.wallets where user_id=$1',[gone]),null);
  assert.equal((await status()).difference,'0');
  assert.equal((await status()).baselineDifference,'0');
  if(native){
    const a=await db.connect(),b=await db.connect(),insert="insert into mighty_private.hands(id,room,host_id,seats,manifest,state) values($1,$2,$3,array[$3::uuid,null,null,null,null],repeat('c',64),'{}')";
    try {
      for(const test of ['delete-first','deal-first']){
        const u=uuid(),game=uuid();
        await q("insert into auth.users(id,email,email_confirmed_at) values($1,'race@example.invalid',now())",[u]);
        await a.query('begin');await b.query("set statement_timeout='10s'");const bpid=(await b.query('select pg_backend_pid() pid')).rows[0].pid;
        const del='delete from auth.users where id=$1';
        let waiting;
        if(test==='delete-first'){
          await a.query(del,[u]); waiting=b.query(insert,[game,'RACE01',u]);
        }else{
          await a.query(insert,[game,'RACE02',u]); waiting=b.query(del,[u]);
        }
        const result=waiting.then(()=>true,e=>e.code);
        let blocked=false;
        for(let i=0;i<100 && !blocked;i++){
          blocked=await v('select cardinality(pg_blocking_pids($1))>0 v',[bpid]);
          if(!blocked)await new Promise(ok=>setTimeout(ok,15));
        }
        await a.query('commit');assert(blocked,'the second request must wait on the first');
        assert.equal(await result,test==='delete-first'?'42501':true);
        assert.equal(+(await v('select count(*) v from mighty_private.hands where id=$1',[game])),test==='delete-first'?0:1);
        assert.equal((await status()).difference,'0');
      }
    }finally{await Promise.all([a.end(),b.end()]);}
    console.log('PASS overlapping Auth deletion and new hand creation in both lock orders');
  }
  console.log('PASS self-withdrawal: permissions & readiness, Auth hard delete with paid nickname, preserved replies/rooms/AI settlement, private archive masking, protected future hands and conserved chips.');
} finally {await db.close();}

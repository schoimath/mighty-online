-- Disposable migrated PostgreSQL database only. Every fixture rolls back.
begin;
set local plpgsql.check_asserts = on;
select '1..1';
create function pg_temp.ranked_start(h uuid, u uuid, room text, models jsonb, ranked boolean)
returns jsonb language plpgsql as $$
declare digest text:=replace(h::text,'-','')||replace(h::text,'-',''); s jsonb;
begin
  perform set_config('request.jwt.claim.sub',u::text,true);
  perform public.chips_ready(h,room,0,digest);
  s:=jsonb_build_object('manifest',digest,'models',models,'names','["실험","같은이름","같은이름","같은이름","같은이름"]'::jsonb,
    'bots','[false,true,true,true,true]'::jsonb,'gameRecord','{"seats":[{},{},{},{},{}]}'::jsonb,
    'round','{"result":null}'::jsonb) || case when ranked then '{"rankedAI":1}'::jsonb else '{}'::jsonb end;
  return public.chips_start_hand(h,room,u,jsonb_build_array(u,null,null,null,null),s);
end;
$$;
do $test$
declare a constant text:='astra_62_v4_1'; c constant text:='claude_opus55_v4'; old constant text:='astra_62_v4';
  day_kst date:=(now() at time zone 'Asia/Seoul')::date;
  names text[]:=array['jun_92','한겜만','mellow','콩','JH','달수','0range','막차','mori','옆집형','slowhand','진','bbang2','일단패스','tuna','감자전','min.j','오후반차','rookie7','소금'];
  hs uuid[]:='{}'; us uuid[]:='{}'; r jsonb; first_result jsonb; initial jsonb; final_state jsonb;
  original jsonb; page_result jsonb; x integer; loser_no smallint; failed boolean; victim_name text;
  h uuid; u uuid;
begin
  assert (select count(*)=20 and count(*) filter (where model_id=a)=10 and count(*) filter (where model_id=c)=10
          from mighty_private.virtual_leaderboard_profiles where bot_no is not null),'wrong roster';
  assert not exists(select from unnest(names) with ordinality n(name,num)
    left join mighty_private.virtual_leaderboard_profiles p on p.bot_no=n.num
    where p.nickname is distinct from n.name or p.model_id is distinct from case when n.num%2=1 then a else c end),'incorrect model / order';
  assert not has_schema_privilege('authenticated','mighty_private','usage');
  assert not has_table_privilege('anon','mighty_private.ranked_ai_seats','select');
  assert not has_table_privilege('authenticated','mighty_private.ranked_ai_entries','insert');
  assert not has_table_privilege('authenticated','mighty_private.virtual_leaderboard_profiles','update');
  assert not has_function_privilege('anon','mighty_private.recover_ranked_ai()','execute');
  assert not has_function_privilege('service_role','mighty_private.allocate_ranked_ai(mighty_private.hands)','execute');
  select jsonb_object_agg(nickname,balance) into original from mighty_private.virtual_leaderboard_profiles;
  for x in 1..6 loop
    h:=gen_random_uuid(); u:=gen_random_uuid(); hs:=array_append(hs,h); us:=array_append(us,u);
    insert into auth.users(id,email,email_confirmed_at) values(u,u||'@example.invalid',now());
  end loop;
  -- A signed pre-cutover hand never picks up ranked players, including a retry.
  r:=pg_temp.ranked_start(hs[6],us[6],'QA0006',jsonb_build_array(a,c,a,c,a),false);
  assert not exists(select from mighty_private.ranked_ai_seats where hand_id=hs[6]);
  assert (r->'rankedBots' is null or r->'rankedBots'='[null,null,null,null,null]'::jsonb);
  r:=public.chips_start_hand(hs[6],'QA0006',us[6],jsonb_build_array(us[6],null,null,null,null),
       (r->'state')||'{"rankedAI":1}'::jsonb);
  assert not exists(select from mighty_private.ranked_ai_seats where hand_id=hs[6]);
  -- Three concurrent ACTIVE hands of the same family need twelve distinct
  -- seats, but only ten such players exist. Leave the remaining two anonymous.
  for x in 1..3 loop
    r:=pg_temp.ranked_start(hs[x],us[x],'QA000'||x,jsonb_build_array(c,a,a,a,a),true);
    assert jsonb_array_length(r->'rankedBots')=5 and (r->'rankedBots'->0)='null'::jsonb;
    assert (select count(*)=least(4,14-4*x) from mighty_private.ranked_ai_seats where hand_id=hs[x]);
    assert (select count(*)=count(distinct bot_no) from mighty_private.ranked_ai_seats);
    assert (r#>>'{state,manifest}')=(replace(hs[x]::text,'-','')||replace(hs[x]::text,'-',''));
    if x=1 then initial:=r; end if;
  end loop;
  assert (select count(*)=10 and bool_and(model_id=a) from mighty_private.ranked_ai_seats);
  assert (select count(*)=10 from mighty_private.virtual_leaderboard_profiles where active_hand is not null);
  -- A different family still has available profiles. Old models remain ordinary bots.
  r:=pg_temp.ranked_start(hs[4],us[4],'QA0004',jsonb_build_array(c,old,c,c,old),true);
  assert (r->'rankedBots'->1)='null'::jsonb and (r->'rankedBots'->4)='null'::jsonb;
  assert (select count(*)=2 and bool_and(model_id=c) from mighty_private.ranked_ai_seats where hand_id=hs[4]);
  -- After reconnect/retry identities do not shuffle. Same ID cannot name another room.
  r:=public.chips_start_hand(hs[1],'QA0001',us[1],jsonb_build_array(us[1],null,null,null,null),initial->'state');
  assert r->'rankedBots'=initial->'rankedBots' and r->'seatBalances'=initial->'seatBalances';
  failed:=false;
  begin
    perform public.chips_start_hand(hs[1],'QAFAIL',us[1],jsonb_build_array(us[1],null,null,null,null),initial->'state');
  exception when raise_exception then failed:=true;
  end;
  assert failed;
  -- Signed ownership is independent of the current controller. Make all five
  -- controllers bots midway; seat zero must still settle ONLY to its original human.
  final_state:=(initial->'state')||'{"bots":[true,true,true,true,true],"round":{"result":{"won":true,"declarer":0,"friend":2}}}'::jsonb;
  r:=public.chips_update_hand(hs[1],0,final_state);
  assert (r->>'revision')::int=1;
  r:=public.chips_update_hand(hs[1],0,final_state,'[6,-3,3,-3,-3]');
  assert r->'applied'='false'::jsonb and not exists(select from mighty_private.ranked_ai_entries);
  failed:=false;
  begin perform public.chips_update_hand(hs[1],1,final_state,'[6,-3,3,-3,-2]');
  exception when raise_exception then failed:=true; end;
  assert failed and not exists(select from mighty_private.ranked_ai_entries);
  select s.bot_no,s.nickname into loser_no,victim_name from mighty_private.ranked_ai_seats s where s.hand_id=hs[1] and s.seat=1;
  -- Deliberately narrow an AI's wallet before a legitimate loss to test the
  -- negative-balance/recovery path without changing anybody else's chips.
  update mighty_private.virtual_leaderboard_profiles set balance=1 where bot_no=loser_no;
  -- Force failure inside the AI debit, after the human update has executed.
  -- A failed AI assignment must roll back the earlier member wallet/ledger writes.
  update mighty_private.virtual_leaderboard_profiles set active_hand=null
    where bot_no=(select bot_no from mighty_private.ranked_ai_seats where hand_id=hs[1] and seat=3);
  failed:=false;
  begin perform public.chips_update_hand(hs[1],1,final_state,'[6,-3,3,-3,-3]');
  exception when no_data_found then failed:=true; end;
  assert failed and (select balance=1000 and active_hand=hs[1] from mighty_private.wallets where user_id=us[1]);
  assert not exists(select from mighty_private.chip_entries where hand_id=hs[1]);
  assert not exists(select from mighty_private.ranked_ai_entries where hand_id=hs[1]);
  assert (select revision=1 and not settled from mighty_private.hands where id=hs[1]);
  update mighty_private.virtual_leaderboard_profiles set active_hand=hs[1]
    where bot_no=(select bot_no from mighty_private.ranked_ai_seats where hand_id=hs[1] and seat=3);
  first_result:=public.chips_update_hand(hs[1],1,final_state,'[6,-3,3,-3,-3]');
  assert first_result->'settled'='true'::jsonb and first_result->'applied'='true'::jsonb;
  assert (select balance=1006 and active_hand is null from mighty_private.wallets where user_id=us[1]);
  assert (select count(*)=1 from mighty_private.chip_entries where hand_id=hs[1] and user_id=us[1] and delta=6);
  assert (select count(*)=4 and sum(delta)=-6 and bool_and(won=(seat=2))
     from mighty_private.ranked_ai_entries where hand_id=hs[1] and kind='settlement');
  assert not exists(select from mighty_private.ranked_ai_seats where hand_id=hs[1] and seat=0);
  assert (select balance=-2 and recover_on=day_kst+1 and active_hand is null from mighty_private.virtual_leaderboard_profiles where bot_no=loser_no);
  assert first_result#>>'{seatBalances,0}'='1006' and first_result#>>'{seatBalances,1}'='-2';
  r:=public.chips_update_hand(hs[1],2,initial->'state','[0,0,0,0,0]');
  assert r->'applied'='false'::jsonb and r->'seatBalances'=first_result->'seatBalances';
  assert (select count(*)=4 from mighty_private.ranked_ai_entries where hand_id=hs[1]);
  assert not exists(select from mighty_private.virtual_leaderboard_profiles p where
    not exists(select from mighty_private.ranked_ai_seats s where s.hand_id=hs[1] and s.bot_no=p.bot_no)
    and p.balance<>(original->>p.nickname)::bigint);
  assert (select balance=-2 from mighty_private.chip_rank_profiles where virtual_name=victim_name);
  -- A later hand may use freed seats but never includes today's insolvent player.
  r:=pg_temp.ranked_start(hs[5],us[5],'QA0005',jsonb_build_array(a,a,a,a,a),true);
  assert (select count(*)=3 from mighty_private.ranked_ai_seats where hand_id=hs[5]);
  assert not exists(select from mighty_private.ranked_ai_seats where hand_id=hs[5] and bot_no=loser_no);
  perform public.chips_recover_due();
  assert (select balance=-2 from mighty_private.virtual_leaderboard_profiles where bot_no=loser_no);
  update mighty_private.virtual_leaderboard_profiles set recover_on=day_kst where bot_no=loser_no;
  perform public.chips_recover_due();perform public.chips_recover_due();
  assert (select balance=100 and recover_on is null from mighty_private.virtual_leaderboard_profiles where bot_no=loser_no);
  assert (select count(*)=1 and max(delta)=102 and max(balance_after)=100 from mighty_private.ranked_ai_entries where bot_no=loser_no and kind='recovery');
  assert public.chips_read_hand(hs[1])->'seatBalances'=first_result->'seatBalances','settled receipt changed after recovery';
  -- Account rank reads the same bot balances as public standings.
  perform set_config('request.jwt.claim.sub',us[1]::text,true);
  set local role authenticated;
  select public.chip_wallet() into r;
  reset role;
  assert (r->>'rank')::int=(select 1+count(*) from mighty_private.chip_rank_profiles where balance>1006);
  set local role anon;
  select public.mighty_chip_leaderboard(1) into page_result;
  reset role;
  assert (page_result->>'total')::int=20 and exists(select from jsonb_array_elements(page_result->'items') as item where
    (item->>'isVirtual')::boolean=true);
end;
$test$;
select 'ok 1 - ranked AI ownership, allocation, accounting, recovery and public standings';
rollback;

-- For a disposable local database with the production wallet / directory / roster migrations.
-- The approvals and start and settlement calls below use the same functions as official hands.
begin;
set local plpgsql.check_asserts = on;
-- Each start is its own committed transaction in production. This rollback-only
-- file wraps all starts together; use wall time so successive starts still have
-- distinct creation timestamps for the old-client continuity check.
alter table mighty_private.hands alter column created_at set default clock_timestamp();
create function pg_temp.series_user() returns uuid language plpgsql as $$
declare u uuid:=gen_random_uuid();
begin
  insert into auth.users(id,email,email_confirmed_at) values(u,u||'@example.invalid',now());
  return u;
end; $$;
create function pg_temp.series_table(u uuid,code text) returns uuid language plpgsql as $$
declare t uuid:=gen_random_uuid(); r jsonb;
begin
  perform set_config('request.jwt.claim.sub',u::text,true);
  r:=public.mighty_directory_open(t,repeat('b',64),code,null,'검증','검증');
  assert (r->>'claimed')::boolean;
  return t;
end; $$;
create function pg_temp.series_close(t uuid) returns void language plpgsql as $$
declare u uuid; v integer;
begin
  select controller_id,term into u,v from mighty_private.chat_rooms where id=t;
  perform set_config('request.jwt.claim.sub',u::text,true);
  perform public.mighty_directory_close(t,repeat('b',64),v);
end; $$;
create function pg_temp.series_start(t uuid,n integer,lim integer,slots uuid[],models text[],opt_in boolean default true)
returns jsonb language plpgsql as $$
declare
  hand uuid:=gen_random_uuid(); owner uuid; v integer; room text; person uuid;
  digest text:=repeat(replace(hand::text,'-',''),2); s jsonb;
begin
  select controller_id,term,c.room into strict owner,v,room from mighty_private.chat_rooms c where c.id=t;
  perform set_config('request.jwt.claim.sub',owner::text,true);
  perform public.mighty_room_chat_link_hand(t,repeat('b',64),v,hand);
  for person in select distinct u from unnest(array_append(slots,owner)) u where u is not null loop
    perform set_config('request.jwt.claim.sub',person::text,true);
    perform public.chips_ready(hand,room,coalesce(array_position(slots,person)-1,-1),digest);
  end loop;
  s:=jsonb_build_object('manifest',digest,'rankedAI',1,'series',jsonb_build_object('roundNumber',n,'roundLimit',lim),
    'models',to_jsonb(models),'names','["사람","AI 달","AI 별","AI 구름","AI 바다"]'::jsonb,
    'bots',(select jsonb_agg((u is null) order by idx) from unnest(slots) with ordinality z(u,idx)),
    'round','{"result":null}'::jsonb,'gameRecord','{"seats":[{},{},{},{},{}]}'::jsonb)
    || case when opt_in then '{"seriesRoster":1}'::jsonb else '{}'::jsonb end;
  return public.chips_start_hand(hand,room,owner,to_jsonb(slots),s);
end; $$;
create function pg_temp.series_settle(r jsonb,delta jsonb default '[0,0,0,0,0]') returns jsonb language plpgsql as $$
declare a jsonb; b jsonb;
begin
  a:=public.chips_update_hand((r->>'hand')::uuid,(r->>'revision')::int,jsonb_set(r->'state','{round,result}',
    '{"declarer":0,"friend":null,"won":true}'::jsonb),delta);
  assert (a->>'applied')::boolean and (a->>'settled')::boolean,'first settlement did not apply';
  b:=public.chips_update_hand((r->>'hand')::uuid,(r->>'revision')::int,r->'state',delta);
  assert not (b->>'applied')::boolean and b->'seatBalances'=a->'seatBalances','settlement retry changed outcome';
  return a;
end; $$;

do $test$
declare
  a constant text:='astra_62_v4_1'; c constant text:='claude_opus55_v4'; old constant text:='astra_62_v4';
  family text[]:=array[c,a,a,a,a]; mixed text[]:=array[a,a,c,a,c]; oldmix text[]:=array[c,a,old,a,c];
  host uuid:=pg_temp.series_user(); guest uuid:=pg_temp.series_user(); u2 uuid:=pg_temp.series_user(); u3 uuid:=pg_temp.series_user(); u4 uuid:=pg_temp.series_user();
  mine uuid; other uuid; third uuid; fourth uuid; r jsonb; competitor jsonb; busy jsonb; z jsonb; saved jsonb; base jsonb; prior jsonb; original jsonb; challenged jsonb;
  lim integer; n integer; s_bad integer; loser text; seed text; failed boolean; mineSeats uuid[]:=array[host,null,null,null,null]::uuid[];
begin
  -- One identity per model/seat for the entire planned series, incl a fifth round reconnect.
  -- Keep the accumulated history and prove earlier hand results remain immutable.
  foreach lim in array array[10,20] loop
    seed:='SR'||lpad(lim::text,4,'0');
    mine:=pg_temp.series_table(host,seed);
    for n in 1..lim loop
      r:=pg_temp.series_start(mine,n,lim,mineSeats,mixed);
      if n=1 then saved:=r; base:=r->'rankedBots'; end if;
      assert jsonb_array_length(base)=5 and base->0='null'::jsonb
        and (select count(*)=4 from jsonb_array_elements(base)b where b<>'null'::jsonb);
      assert r->'rankedBots'=base, format('unexpected lineup at %s/%s',n,lim);
      assert (select bool_and((r->'rankedBots'->i)->>'model'=mixed[i+1]) from generate_series(1,4)i);
      assert (public.chips_read_hand((r->>'hand')::uuid)->'rankedBots')=base;
      if n=5 then
        z:=public.chips_start_hand((r->>'hand')::uuid,seed,host,to_jsonb(mineSeats),r->'state');
        assert z->'rankedBots'=base and z->>'revision'=r->>'revision','start retry changed roster';
      end if;
      z:=pg_temp.series_settle(r,'[4,-1,-1,-1,-1]');
      if n=1 then
        -- A retry with the original hand ID is legal; a new signed start cannot
        -- reset this ongoing competition by inventing a second opener or skipping a hand.
        foreach s_bad in array array[1,3] loop
          failed:=false;
          begin perform pg_temp.series_start(mine,s_bad,lim,mineSeats,mixed);
          exception when others then failed:=true; end;
          assert failed,format('different hand ID unexpectedly started round %s after the opener',s_bad);
        end loop;
        assert (select round_no=1 and last_hand=(saved->>'hand')::uuid from mighty_private.ranked_ai_series where room_id=mine);
        assert (select count(*)=4 from mighty_private.virtual_leaderboard_profiles where series_id=(saved->>'hand')::uuid);
        z:=public.chips_start_hand((saved->>'hand')::uuid,seed,host,to_jsonb(mineSeats),saved->'state');
        assert z->'rankedBots'=base and (z->>'settled')::boolean,'legitimate idempotent replay changed';
      end if;
      if n=2 then
        failed:=false;
        begin perform pg_temp.series_start(mine,3,lim,mineSeats,array[a,c,c,a,c]);
        exception when others then failed:=true; end;
        assert failed,'changing a continuing AI model from a new manifest was incorrectly accepted';
      end if;
    end loop;
    assert (public.chips_read_hand((saved->>'hand')::uuid)#>>'{seatBalances,0}')::integer=(saved#>>'{seatBalances,0}')::integer+4;
    assert not exists(select from mighty_private.ranked_ai_series where room_id=mine),'roster retained after final settlement';
    assert (select count(*)=lim*4 from mighty_private.ranked_ai_entries b join mighty_private.hands h on h.id=b.hand_id where h.room=seed);
    -- Actual wallet entry belongs to the member, including after a kept model/seat hands over.
    assert (select count(*)=lim from mighty_private.chip_entries b join mighty_private.hands h on h.id=b.hand_id where h.room=seed and b.user_id=host);
    perform pg_temp.series_close(mine);
  end loop;

  -- Unknown series length and genuinely competing tables. Between hands, one's AI
  -- may not be taken even if a different hand (even a non-series client) starts.
  mine:=pg_temp.series_table(host,'SRUN01'); other:=pg_temp.series_table(u2,'SRUN02');
  third:=pg_temp.series_table(u3,'SRUN03'); fourth:=pg_temp.series_table(u4,'SRUN04');
  r:=pg_temp.series_start(mine,1,null,mineSeats,family); base:=r->'rankedBots'; perform pg_temp.series_settle(r);
  competitor:=pg_temp.series_start(other,1,null,array[u2,null,null,null,null]::uuid[],family);
  z:=pg_temp.series_settle(competitor);
  busy:=pg_temp.series_start(third,1,null,array[u3,null,null,null,null]::uuid[],family);
  assert (select count(*)=2 from jsonb_array_elements(busy->'rankedBots') b where b<>'null'::jsonb),'expected two anonymous seats under pool pressure';
  assert (select count(distinct b)=10 from (select jsonb_array_elements(base) b union all
    select jsonb_array_elements(competitor->'rankedBots') union all select jsonb_array_elements(busy->'rankedBots')) p where b<>'null'::jsonb);
  z:=pg_temp.series_settle(busy);
  -- Legacy signed hands still run but may not borrow a named player between series hands.
  r:=pg_temp.series_start(fourth,1,null,array[u4,null,null,null,null]::uuid[],family,false);
  assert not exists(select from jsonb_array_elements(r->'rankedBots') b where b<>'null'::jsonb),'legacy start stole a reserved opponent';
  perform pg_temp.series_settle(r);
  perform pg_temp.series_close(other);
  r:=pg_temp.series_start(third,2,null,array[u3,null,null,null,null]::uuid[],family);
  assert r->'rankedBots'=busy->'rankedBots','anonymous players were replaced after another table released named players';
  perform pg_temp.series_settle(r); perform pg_temp.series_close(third); perform pg_temp.series_close(fourth);

  -- A joining human replaces exactly one seat. Seat 0 leaves midway: its payout still belongs to host.
  r:=pg_temp.series_start(mine,2,null,array[host,null,guest,null,null]::uuid[],family);
  assert r->'rankedBots'=jsonb_set(base,'{2}','null'::jsonb),'human takeover changed another seat';
  r:=public.chips_update_hand((r->>'hand')::uuid,0,jsonb_set(r->'state','{bots,0}','true'::jsonb));
  z:=pg_temp.series_settle(r,'[5,-2,1,-2,-2]');
  assert (select delta=5 from mighty_private.chip_entries where hand_id=(r->>'hand')::uuid and user_id=host);
  assert (select delta=1 from mighty_private.chip_entries where hand_id=(r->>'hand')::uuid and user_id=guest);
  assert not exists(select from mighty_private.ranked_ai_entries where hand_id=(r->>'hand')::uuid and seat in (0,2));
  r:=pg_temp.series_start(mine,3,null,mineSeats,family);
  assert jsonb_set(r->'rankedBots','{2}','null'::jsonb)=jsonb_set(base,'{2}','null'::jsonb);
  assert r#>>'{rankedBots,2,model}'=a,'newly empty slot must have eligible family';
  prior:=r->'rankedBots'; loser:=prior#>>'{3,nickname}';
  update mighty_private.virtual_leaderboard_profiles set balance=1 where nickname=loser;
  z:=pg_temp.series_settle(r,'[3,0,0,-3,0]');
  assert z#>>'{seatBalances,3}'='-2';
  r:=pg_temp.series_start(mine,4,null,mineSeats,family);
  assert jsonb_set(r->'rankedBots','{3}','null'::jsonb)=jsonb_set(prior,'{3}','null'::jsonb)
    and r#>>'{rankedBots,3,nickname}'<>loser and r#>>'{rankedBots,3,model}'=a,'insolvent seat not individually replaced';
  base:=r->'rankedBots'; perform pg_temp.series_settle(r);
  -- Named players can repeat at least 12 further rounds with no fixed horizon.
  for n in 5..16 loop
    r:=pg_temp.series_start(mine,n,null,mineSeats,family);
    assert r->'rankedBots'=base; perform pg_temp.series_settle(r);
  end loop;
  -- On a handoff the stable room archive (not host account, name, code or seat)
  -- remains the authority. Switch the acting controller, then recover at a new seat.
  update mighty_private.chat_rooms set controller_id=guest,term=term+1 where id=mine;
  r:=pg_temp.series_start(mine,17,null,array[guest,null,null,null,null]::uuid[],family);
  assert r->'rankedBots'=base,'host transfer changed players';
  perform pg_temp.series_settle(r);
  assert exists(select from mighty_private.ranked_ai_series where room_id=mine);
  perform pg_temp.series_close(mine);
  assert not exists(select from mighty_private.ranked_ai_series where room_id=mine);

  -- Closing a room while the last hand is still running never unbooks that hand.
  -- Another archive reusing its invitation code cannot adopt or close its players.
  mine:=pg_temp.series_table(host,'SRCL01'); other:=pg_temp.series_table(u2,'SRCL02');
  r:=pg_temp.series_start(mine,1,null,mineSeats,oldmix); original:=r;
  assert r->'rankedBots'->2='null'::jsonb;
  perform pg_temp.series_close(mine);
  competitor:=pg_temp.series_start(other,1,null,array[u2,null,null,null,null]::uuid[],oldmix);
  assert not exists(select from jsonb_array_elements(competitor->'rankedBots') x
    join jsonb_array_elements(original->'rankedBots') y on x=y where x<>'null'::jsonb),'closing an active table stole wallets';
  perform pg_temp.series_settle(original); perform pg_temp.series_settle(competitor);
  perform pg_temp.series_close(other);
  mine:=pg_temp.series_table(host,'SRCL01');
  r:=pg_temp.series_start(mine,1,10,mineSeats,mixed); perform pg_temp.series_settle(r);
  assert exists(select from mighty_private.ranked_ai_series where room_id=mine);
  -- A disappeared browser's directory lease expires; a live hand still owns its bot wallets.
  r:=pg_temp.series_start(mine,2,10,mineSeats,mixed);
  update mighty_private.directory_slots set expires_at=clock_timestamp()-interval '2 days' where room_id=mine;
  perform mighty_private.expire_ai_series();
  assert (select count(*)=4 from mighty_private.virtual_leaderboard_profiles where active_hand=(r->>'hand')::uuid);
  perform pg_temp.series_settle(r); perform mighty_private.expire_ai_series();
  assert not exists(select from mighty_private.ranked_ai_series where room_id=mine),'abandoned roster blocks other rooms';
  assert not exists(select from mighty_private.virtual_leaderboard_profiles where series_id is not null or active_hand is not null);

  -- Mid-deployment, keep the opponents of the actual previous old-client hand when
  -- still free. Later unscoped signed hands are honored without stealing this reservation.
  mine:=pg_temp.series_table(host,'SRCUT1');
  r:=pg_temp.series_start(mine,1,10,mineSeats,mixed,false);
  base:=r->'rankedBots'; perform pg_temp.series_settle(r);
  r:=pg_temp.series_start(mine,2,10,mineSeats,mixed);
  assert r->'rankedBots'=base,'did not adopt available names from the previous real hand';
  perform pg_temp.series_settle(r);
  r:=pg_temp.series_start(mine,3,10,mineSeats,mixed,false);
  assert not exists(select from jsonb_array_elements(r->'rankedBots') x
    join jsonb_array_elements(base) y on x=y where x<>'null'::jsonb);
  perform pg_temp.series_settle(r);
  failed:=false;
  begin perform pg_temp.series_start(mine,5,10,mineSeats,mixed);
  exception when others then failed:=true; end;
  assert failed,'one real intervening hand cannot explain skipping two ordinals';
  r:=pg_temp.series_start(mine,4,10,mineSeats,mixed);
  assert r->'rankedBots'=base,'valid intervening legacy hand broke the original scoped roster';
  perform pg_temp.series_settle(r); perform pg_temp.series_close(mine);
end;
$test$;
select 'ok - full 10/20/unlimited lineups, between-hand exclusivity, human takeovers, fallback, insolvency and per-hand chips';
rollback;

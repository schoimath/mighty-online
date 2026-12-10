-- Only new deals change: post full signed personal points, with no balance cap.
-- Old stake snapshots and settled ledger entries remain intact. The existing
-- next-day recovery at <= 0 is unchanged (a positive balance is required to join).

create or replace function public.chips_ready(p_hand uuid,p_room text,p_seat integer,p_manifest text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  wallet mighty_private.wallets;
begin
  perform mighty_private.require_verified(actor);
  if p_hand is null or p_room is null or p_room !~ '^[A-Z0-9]{6}$' or
     p_seat is null or p_seat not between -1 and 4 or p_manifest is null or p_manifest !~ '^[0-9a-f]{64}$' then
    raise exception '참가할 방과 자리를 다시 확인해 주세요.';
  end if;
  select * into strict wallet from mighty_private.wallets where user_id=actor for update;
  if p_seat >= 0 then
    perform mighty_private.recover(actor);
    if (select balance from mighty_private.wallets where user_id=actor) <= 0 then
      raise exception '칩 잔액이 0 이하입니다. 관전하거나 연습할 수 있습니다.' using detail='insufficient_chips';
    end if;
    if wallet.active_hand is not null and wallet.active_hand<>p_hand then
      raise exception '이미 다른 판에 참가 중입니다.' using detail='active_hand';
    end if;
  end if;
  insert into mighty_private.approvals(user_id,hand_id,room,seat,manifest,expires_at)
    values(actor,p_hand,p_room,p_seat,p_manifest,now()+interval '5 minutes')
  on conflict (user_id) do update set hand_id=excluded.hand_id,room=excluded.room,
    seat=excluded.seat,manifest=excluded.manifest,expires_at=excluded.expires_at;
  return true;
end;
$$;

CREATE OR REPLACE FUNCTION public.chips_start_hand(p_hand uuid, p_room text, p_host uuid, p_seats jsonb, p_state jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  hand_row mighty_private.hands;
  ordered_seats uuid[];
  actor uuid;
  seat_index integer;
  manifest_hash text := p_state->>'manifest';
  wallet mighty_private.wallets;
  initial_state jsonb;
begin
  if p_hand is null or p_host is null or p_room is null or p_room !~ '^[A-Z0-9]{6}$' or
     manifest_hash is null or manifest_hash !~ '^[0-9a-f]{64}$' or
     jsonb_typeof(p_seats) is distinct from 'array' then raise exception '유효하지 않은 판 정보입니다.'; end if;
  if jsonb_array_length(p_seats) <> 5 or exists(select 1 from jsonb_array_elements(p_seats) e
      where jsonb_typeof(e) not in ('null','string')) then raise exception '다섯 자리를 확인해 주세요.'; end if;
  ordered_seats := array(select value::uuid from jsonb_array_elements_text(p_seats) with ordinality s(value,position)
                         order by position);
  if (select count(v)=0 or count(v)<>count(distinct v) from unnest(ordered_seats) v) then
    raise exception '실제 참가자와 중복된 자리를 확인해 주세요.';
  end if;
  -- Serialize starts and retries for a room before acquiring participant locks.
  -- Competing rooms lock their shared participants in the same UUID order.
  perform pg_advisory_xact_lock(hashtextextended('mighty-room-' || p_room,0));
  select * into hand_row from mighty_private.hands where id=p_hand;
  if found then
    if hand_row.host_id<>p_host or hand_row.room<>p_room or hand_row.seats is distinct from ordered_seats
       or hand_row.manifest<>manifest_hash then raise exception '이미 다른 판에 사용한 식별자입니다.'; end if;
    return mighty_private.hand_json(hand_row);
  end if;
  for actor in select distinct v from unnest(array_append(ordered_seats,p_host)) v where v is not null order by v
  loop
    perform mighty_private.require_verified(actor);
    select * into strict wallet from mighty_private.wallets where user_id=actor for update;
    seat_index := coalesce(array_position(ordered_seats,actor)-1,-1);
    if seat_index >= 0 then
      perform mighty_private.recover(actor);
      if (select balance from mighty_private.wallets where user_id=actor) <= 0 then
        raise exception '참가자의 칩 잔액이 0 이하입니다.' using detail='insufficient_chips';
      end if;
      if wallet.active_hand is not null then
        raise exception '이미 다른 판에 참가 중입니다.' using detail='active_hand';
      end if;
    end if;
    if not exists (select 1 from mighty_private.approvals a where a.user_id=actor and a.hand_id=p_hand
      and a.room=p_room and a.seat=seat_index and a.manifest=manifest_hash and a.expires_at > now()) then
      raise exception '참가 동의를 다시 확인해 주세요.' using detail='approval_required';
    end if;
  end loop;
  insert into mighty_private.hands(id,room,host_id,seats,manifest,state,due_at)
    values(p_hand,p_room,p_host,ordered_seats,manifest_hash,p_state,
           coalesce(to_timestamp((p_state->>'dueAt')::double precision/1000),now()+interval '1 minute'))
    returning * into hand_row;
  initial_state:=hand_row.state;
  if p_state->'rankedAI' = '1'::jsonb then
    initial_state:=mighty_private.allocate_ranked_ai(hand_row);
  end if;
  -- NULL is the existing full-score settlement mode. Never change an already-dealt hand.
  update mighty_private.hands set state=initial_state - 'chipDeltas' - 'scoreDeltas', chip_stakes=null
    where id=p_hand returning * into hand_row;
  update mighty_private.wallets set active_hand=p_hand where user_id=any(ordered_seats);
  delete from mighty_private.approvals where hand_id=p_hand and user_id=any(array_append(ordered_seats,p_host));
  return mighty_private.hand_json(hand_row);
end;
$function$;

create or replace function mighty_private.allocate_ranked_ai(h mighty_private.hands) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare
  s jsonb:=h.state;
  scoped boolean:=coalesce(h.state->'seriesRoster'='1'::jsonb,false);
  same_series boolean:=false;
  astra_epoch integer;
  expected_astra text;
  legacy_opus boolean:=false;
  room_uuid uuid; ordinal bigint; cap integer;
  r mighty_private.ranked_ai_series;
  prior mighty_private.hands;
  old_bots smallint[]:=array[null,null,null,null,null]::smallint[];
  old_models text[]; new_models text[]; assigned smallint[]:=old_bots;
  i integer; slot integer; m text; profile_model text; chosen smallint; nickname text;
begin
  if s->'rankedAI' is distinct from '1'::jsonb then return s; end if;
  if jsonb_typeof(s->'models') is distinct from 'array' or jsonb_array_length(s->'models')<>5 then
    raise exception '랭킹 AI 모델 배치를 확인해 주세요.';
  end if;
  new_models:=array(select jsonb_array_elements_text(s->'models'));
  -- A legacy host may omit seriesRoster on a real continuation. Where the
  -- authenticated directory link and series coordinates exist, use the same
  -- locks and reservations even for that caller. Never trust just a room code.
  if scoped or (s#>'{series,roundNumber}' is not null and (s->'series') ? 'roundLimit') then
    ordinal:=(s#>>'{series,roundNumber}')::bigint;
    cap:=(s#>>'{series,roundLimit}')::integer;
    if ordinal is null or ordinal<1 or (cap is not null and (cap not in(10,20) or ordinal>cap))
        or not coalesce((s->'series') ? 'roundLimit',false) then
      raise exception '경기 판수를 확인해 주세요.';
    end if;
    -- All production paths pre-link this hand under the verified controller.
    -- Synchronize with explicit directory close/slot recycling.
    select d.room_id into room_uuid from mighty_private.chat_hand_links k
      join mighty_private.chat_rooms c on c.id=k.room_id and c.room=h.room and c.controller_id=h.host_id
      join mighty_private.directory_slots d on d.room_id=c.id and d.expires_at is not null
      where k.host_id=h.host_id and k.hand_id=h.id for share of d;
    if room_uuid is null and scoped then raise exception '경기가 열려 있는 방을 확인해 주세요.' using errcode='42501'; end if;
    scoped:=room_uuid is not null;
  end if;
  perform mighty_private.expire_ai_series();
  perform mighty_private.recover_ranked_ai();
  if scoped then
    select * into r from mighty_private.ranked_ai_series where room_id=room_uuid for update;
    if found and ordinal=1 then
      -- A live unfinished roster cannot be discarded by replaying "round 1".
      -- Normally the final-hand trigger already released it. The alternative
      -- only applies if older code actually played out the rest of the series.
      if r.round_limit is null or not mighty_private.legacy_ai_rounds_complete(r,r.round_limit) then
        raise exception '아직 끝나지 않은 경기입니다.';
      end if;
      delete from mighty_private.ranked_ai_series where series_id=r.series_id;
      r.series_id:=null;
    end if;
    if r.series_id is not null then
      if ordinal<=r.round_no or cap is distinct from r.round_limit then
        raise exception '진행 중인 경기의 순서와 판수를 확인해 주세요.';
      end if;
      if ordinal>r.round_no+1 and not mighty_private.legacy_ai_rounds_complete(r,ordinal-1) then
        raise exception '이전 판이 정산된 후 다음 판을 시작해 주세요.';
      end if;
      same_series:=true;
      select * into strict prior from mighty_private.hands where id=r.last_hand and settled;
      old_models:=r.models; old_bots:=r.bot_nos;
    end if;
    if r.series_id is null then
      if ordinal>1 then
        select hh.* into prior from mighty_private.chat_hand_links k
          join mighty_private.hands hh on hh.id=k.hand_id and hh.host_id=k.host_id
          where k.room_id=room_uuid and hh.room=h.room and hh.id<>h.id and hh.settled
          order by hh.created_at desc,hh.id desc limit 1;
        if prior.id is not null and prior.state->'rankedAI'='1'::jsonb
             and (prior.state#>>'{series,roundNumber}')::bigint=ordinal-1
             and prior.state#>'{series,roundLimit}' is not distinct from s#>'{series,roundLimit}' then
          old_models:=array(select jsonb_array_elements_text(prior.state->'models'));
          select array(select a.bot_no from generate_series(0,4) n
            left join mighty_private.ranked_ai_seats a on a.hand_id=prior.id and a.seat=n order by n)
            into old_bots;
        else prior.id:=null;
        end if;
      end if;
      insert into mighty_private.ranked_ai_series(series_id,room_id,last_hand,round_no,round_limit,models,bot_nos)
        values(h.id,room_uuid,h.id,ordinal,cap,new_models,assigned) returning * into r;
    end if;
    -- Release precisely the original AI seats that humans now occupy.
    if same_series then
      for slot in 1..5 loop
        if h.seats[slot] is not null and old_bots[slot] is not null then
          update mighty_private.virtual_leaderboard_profiles set series_id=null
            where bot_no=old_bots[slot] and series_id=r.series_id and active_hand is null;
        end if;
      end loop;
    end if;
  end if;
  -- Only a verified previous settled hand grants the grandfathered policy.
  -- Pre-release hands have no marker. Overwrite any incoming marker, and
  -- carry the epoch across every subsequent hand (even an all-human hand).
  astra_epoch:=case when prior.id is null then 441 else coalesce((prior.state->>'astraRosterEpoch')::integer,41) end;
  expected_astra:=case astra_epoch when 41 then 'astra_62_v4_1' when 43 then 'astra_62_v4_3' when 44 then 'astra_62_v4_4' when 441 then 'astra_62_v4_4_1' end;
  if expected_astra is null then raise exception '기존 경기의 아스트라 모델 버전을 확인해 주세요.'; end if;
  s:=jsonb_set(s,'{astraRosterEpoch}',to_jsonb(astra_epoch));
  legacy_opus:=prior.id is not null and coalesce(prior.state->>'opusRosterEpoch','4')='4';
  s:=jsonb_set(s,'{opusRosterEpoch}',to_jsonb(case when legacy_opus then 4 else 41 end));
  for i in 0..4 loop
    slot:=i+1;
    m:=new_models[slot]; chosen:=null;
    -- A new signed game can later replace a human with their chosen model.
    -- Reject a stale fresh manifest even when the associated seat is human.
    -- Verified continuations keep the original policy on occupied AI seats.
    if (prior.id is null or h.seats[slot] is null) and
       m in ('astra_62_v4_1','astra_62_v4_3','astra_62_v4_4','astra_62_v4_4_1') and m<>expected_astra then
      if prior.id is null then
        raise exception '아스트라가 v4.4.1로 업데이트되었습니다. 새 경기는 새로고침 후 다시 시작해 주세요.';
      end if;
      raise exception '진행 중인 경기에서는 아스트라 % 모델을 유지해 주세요.',replace(substr(expected_astra,10),'_','.');
    end if;
    if h.seats[slot] is not null then continue; end if;
    if m='claude_opus55_v4' and not legacy_opus then
      raise exception '클로드가 v4.1로 업데이트되었습니다. 새 경기는 새로고침 후 다시 시작해 주세요.';
    end if;
    if m='opus_v4_1' and legacy_opus then
      raise exception '진행 중인 경기에서는 클로드 v4 모델을 유지해 주세요.';
    end if;
    -- Select the same profile pool for each generation. The hand's signed
    -- exact model m, not this lookup key, is recorded in the immutable seat.
    profile_model:=case when m in ('astra_62_v4_1','astra_62_v4_3','astra_62_v4_4') then 'astra_62_v4_4_1'
                        when m='claude_opus55_v4' then 'opus_v4_1' else m end;
    if scoped and prior.id is not null and prior.seats[slot] is null then
      if same_series and old_models[slot] is distinct from m then
        raise exception '진행 중인 AI 자리의 모델은 바꿀 수 없습니다.';
      end if;
      if old_models[slot]=m then
        if old_bots[slot] is null then continue; end if; -- An unranked fallback stays the same.
        -- For an existing reservation wait for an unrelated short row lock;
        -- a transient lock cannot silently replace this seat's player.
        if same_series then
          select p.bot_no into chosen from mighty_private.virtual_leaderboard_profiles p
            where p.bot_no=old_bots[slot] and p.model_id=profile_model and p.series_id=r.series_id
              and p.active_hand is null and p.balance>0 for update;
        else
          -- The first scoped hand can adopt a previous unreserved opponent.
          select p.bot_no into chosen from mighty_private.virtual_leaderboard_profiles p
            where p.bot_no=old_bots[slot] and p.model_id=profile_model and p.series_id is null
              and p.active_hand is null and p.balance>0 for update skip locked;
        end if;
      end if;
    end if;
    if chosen is null then
      select p.bot_no into chosen from mighty_private.virtual_leaderboard_profiles p
        where p.model_id=profile_model and p.bot_no is not null and p.series_id is null and p.active_hand is null and p.balance>0
          and (not same_series or p.bot_no is distinct from old_bots[slot])
          and (not scoped or prior.id is null or not exists(select 1 from generate_series(1,5) x
            where x<>slot and h.seats[x] is null and old_bots[x]=p.bot_no and old_models[x]=new_models[x]))
        order by p.last_dealt_at nulls first,p.bot_no limit 1 for update of p skip locked;
      if chosen is null then continue; end if;
    end if;
    update mighty_private.virtual_leaderboard_profiles p set active_hand=h.id,last_dealt_at=now(),series_id=r.series_id
      where p.bot_no=chosen returning p.nickname into strict nickname;
    insert into mighty_private.ranked_ai_seats(hand_id,seat,bot_no,nickname,model_id)
      values(h.id,i,chosen,nickname,m);
    assigned[slot]:=chosen;
    if jsonb_typeof(s#>array['gameRecord','seats',i::text])='object' then
      s:=jsonb_set(s,array['gameRecord','seats',i::text,'nickname'],to_jsonb(nickname));
    end if;
  end loop;
  if scoped then
    update mighty_private.ranked_ai_series set last_hand=h.id,round_no=ordinal,models=new_models,bot_nos=assigned
      where series_id=r.series_id;
  end if;
  return s;
end;
$$;

create or replace function mighty_private.finish_ai_series_hand() returns trigger
language plpgsql security invoker set search_path='' as $$
declare r mighty_private.ranked_ai_series;
begin
  select * into r from mighty_private.ranked_ai_series where last_hand=new.id for update;
  if not found then return null; end if;
  if r.closing or r.round_no=r.round_limit then
    delete from mighty_private.ranked_ai_series where series_id=r.series_id;
  else
    -- Detach bankrupt players now, even if they recover before the next deal.
    update mighty_private.virtual_leaderboard_profiles set series_id=null
      where series_id=r.series_id and balance<=0;
  end if;
  return null;
end;
$$;

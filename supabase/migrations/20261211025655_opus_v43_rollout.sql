-- Upgrade exactly the ten established Opus identities in place. The default on
-- a profile applies to future competitions. Signed hands/seat snapshots, money,
-- history, and existing series reservations are deliberately left unchanged.
-- All production starts insert a hand before locking profiles; settlements
-- lock the hand first. Drain those in-flight writers before changing the pool
-- and allocator together, so an old allocator cannot SKIP LOCKED past the
-- ten profiles during rollout. Plain reads are still allowed. If the DB is
-- busy, abandon the entire migration so it can be retried between moves.
set local lock_timeout='5s';
lock table mighty_private.hands in exclusive mode;
do $upgrade$
declare n integer;
begin
  update mighty_private.virtual_leaderboard_profiles set model_id='opus_v4_3'
    where bot_no in (2,4,6,8,10,12,14,16,18,20) and model_id='opus_v4_1';
  get diagnostics n = row_count;
  if n<>10 then raise exception 'Opus 선수 10명의 기존 배정을 확인해 주세요.'; end if;
end;
$upgrade$;

create or replace function mighty_private.allocate_ranked_ai(h mighty_private.hands) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare
  s jsonb:=h.state;
  scoped boolean:=coalesce(h.state->'seriesRoster'='1'::jsonb,false);
  same_series boolean:=false;
  astra_epoch integer;
  expected_astra text;
  opus_epoch integer;
  expected_opus text;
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
  opus_epoch:=case when prior.id is null then 43 else coalesce((prior.state->>'opusRosterEpoch')::integer,4) end;
  expected_opus:=case opus_epoch when 4 then 'claude_opus55_v4' when 41 then 'opus_v4_1' when 43 then 'opus_v4_3' end;
  if expected_opus is null then raise exception '기존 경기의 Opus 모델 버전을 확인해 주세요.'; end if;
  s:=jsonb_set(s,'{opusRosterEpoch}',to_jsonb(opus_epoch));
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
    if (prior.id is null or h.seats[slot] is null) and
       m in ('claude_opus55_v4','opus_v4_1','opus_v4_3') and m<>expected_opus then
      if prior.id is null then
        raise exception 'Opus가 v4.3으로 업데이트되었습니다. 새 경기는 새로고침 후 다시 시작해 주세요.';
      end if;
      raise exception '진행 중인 경기에서는 Opus % 모델을 유지해 주세요.',case opus_epoch when 4 then 'v4' when 41 then 'v4.1' else 'v4.3' end;
    end if;
    if h.seats[slot] is not null then continue; end if;
    -- Select the same profile pool for each generation. The hand's signed
    -- exact model m, not this lookup key, is recorded in the immutable seat.
    profile_model:=case when m in ('astra_62_v4_1','astra_62_v4_3','astra_62_v4_4') then 'astra_62_v4_4_1'
                        when m in ('claude_opus55_v4','opus_v4_1') then 'opus_v4_3' else m end;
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

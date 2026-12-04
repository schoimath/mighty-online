-- The authenticated chat/directory UUID identifies a table, even if its host
-- changes. A code such as PUB001 can be reused and is never an ownership key.
-- The per-hand wallet, consent and settlement journal remain unchanged.
create table mighty_private.ranked_ai_series (
  series_id uuid primary key references mighty_private.hands(id),
  room_id uuid not null unique references mighty_private.chat_rooms(id) on delete cascade,
  last_hand uuid not null unique references mighty_private.hands(id),
  round_no bigint not null check(round_no>=1),
  round_limit integer check(round_limit in (10,20) and round_no<=round_limit),
  closing boolean not null default false,
  models text[] not null check(cardinality(models)=5),
  bot_nos smallint[] not null check(cardinality(bot_nos)=5)
);
alter table mighty_private.ranked_ai_series enable row level security;
revoke all on mighty_private.ranked_ai_series from public,anon,authenticated,service_role;
-- Keep the reservation on the very row locked by SKIP LOCKED allocation.
-- Thus a concurrently committed reservation is rechecked on that same row.
alter table mighty_private.virtual_leaderboard_profiles
  add column series_id uuid references mighty_private.ranked_ai_series(series_id) on delete set null;
create index ranked_ai_reserved_profiles on mighty_private.virtual_leaderboard_profiles(series_id)
  where series_id is not null;

-- Explicit, authenticated directory close/reuse releases waiting reservations
-- immediately. An already-dealt player's active_hand stays intact.
create function mighty_private.release_closed_ai_series() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  -- A private room may close with a hand still settling. Do not contend
  -- for its wallet locks here; its finishing transaction will see closing.
  update mighty_private.ranked_ai_series set closing=true where room_id=old.room_id;
  delete from mighty_private.ranked_ai_series r using mighty_private.hands h
    where r.room_id=old.room_id and h.id=r.last_hand and h.settled;
  return null;
end;
$$;
revoke all on function mighty_private.release_closed_ai_series() from public,anon,authenticated,service_role;
create trigger mighty_release_closed_ai_series after update of room_id,expires_at on mighty_private.directory_slots
for each row when (old.room_id is not null and (old.room_id is distinct from new.room_id or
    (new.expires_at is null and old.expires_at is not null)))
execute function mighty_private.release_closed_ai_series();

-- No idle-table timer is imposed on a live paused game. Use its directory
-- heartbeat, plus a reconnection grace beyond the normal two-minute lease.
-- Never evict the last hand while it is still playing or settling.
create function mighty_private.expire_ai_series() returns integer
language plpgsql security invoker set search_path='' as $$
declare consumed integer;
begin
  with gone as materialized (
    select r.series_id from mighty_private.ranked_ai_series r
    join mighty_private.hands h on h.id=r.last_hand and h.settled
    where not exists (select 1 from mighty_private.directory_slots d where d.room_id=r.room_id
      and d.expires_at>clock_timestamp()-interval '2 minutes')
    order by r.series_id for update of r skip locked
  )
  delete from mighty_private.ranked_ai_series r using gone where r.series_id=gone.series_id;
  get diagnostics consumed=row_count;
  return consumed;
end;
$$;
revoke all on function mighty_private.expire_ai_series() from public,anon,authenticated,service_role;

create or replace function public.chips_recover_due() returns integer
language plpgsql security definer set search_path='' as $$
declare members integer;
begin
  perform mighty_private.expire_ai_series();
  members:=mighty_private.recover(null);
  return members+mighty_private.recover_ranked_ai();
end;
$$;

-- Rolling upgrades may leave an old private host between two new-version
-- hands. Require exactly one actual, settled, unscoped deal for each skipped
-- ordinal, in this room and after the last scoped hand. Do not generate a
-- potentially huge number of rows from a client-supplied ordinal.
create function mighty_private.legacy_ai_rounds_complete(r mighty_private.ranked_ai_series, through_round bigint)
returns boolean language sql stable security invoker set search_path='' as $$
  with played as (
    select (h.state#>>'{series,roundNumber}')::bigint as n
    from mighty_private.chat_hand_links k
    join mighty_private.hands h on h.id=k.hand_id and h.host_id=k.host_id
    join mighty_private.hands anchor on anchor.id=r.last_hand
    where k.room_id=r.room_id and h.id<>anchor.id and h.created_at>=anchor.created_at and h.settled
      and h.state->'rankedAI'='1'::jsonb and h.state->'seriesRoster' is distinct from '1'::jsonb
      and h.state#>>'{series,roundLimit}' is not distinct from r.round_limit::text
  )
  select through_round>r.round_no and count(*)=through_round-r.round_no and count(distinct n)=count(*)
    from played where n>r.round_no and n<=through_round;
$$;
revoke all on function mighty_private.legacy_ai_rounds_complete(mighty_private.ranked_ai_series,bigint)
  from public,anon,authenticated,service_role;

create or replace function mighty_private.allocate_ranked_ai(h mighty_private.hands) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare
  s jsonb:=h.state;
  scoped boolean:=coalesce(h.state->'seriesRoster'='1'::jsonb,false);
  same_series boolean:=false;
  room_uuid uuid; ordinal bigint; cap integer;
  r mighty_private.ranked_ai_series;
  prior mighty_private.hands;
  old_bots smallint[]:=array[null,null,null,null,null]::smallint[];
  old_models text[]; new_models text[]; assigned smallint[]:=old_bots;
  i integer; slot integer; m text; chosen smallint; nickname text;
begin
  if s->'rankedAI' is distinct from '1'::jsonb then return s; end if;
  if jsonb_typeof(s->'models') is distinct from 'array' or jsonb_array_length(s->'models')<>5 then
    raise exception '랭킹 AI 모델 배치를 확인해 주세요.';
  end if;
  new_models:=array(select jsonb_array_elements_text(s->'models'));
  if scoped then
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
    if room_uuid is null then raise exception '경기가 열려 있는 방을 확인해 주세요.' using errcode='42501'; end if;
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
  for i in 0..4 loop
    slot:=i+1;
    if h.seats[slot] is not null then continue; end if;
    m:=new_models[slot]; chosen:=null;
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
            where p.bot_no=old_bots[slot] and p.model_id=m and p.series_id=r.series_id
              and p.active_hand is null and p.balance>0 for update;
        else
          -- The first scoped hand can adopt a previous unreserved opponent.
          select p.bot_no into chosen from mighty_private.virtual_leaderboard_profiles p
            where p.bot_no=old_bots[slot] and p.model_id=m and p.series_id is null
              and p.active_hand is null and p.balance>0 for update skip locked;
        end if;
      end if;
    end if;
    if chosen is null then
      select p.bot_no into chosen from mighty_private.virtual_leaderboard_profiles p
        where p.model_id=m and p.bot_no is not null and p.series_id is null and p.active_hand is null and p.balance>0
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

-- This runs only on the successful settlement transition, in the member/AI
-- wallet transaction. Late retries short-circuit before any change.
create function mighty_private.finish_ai_series_hand() returns trigger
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
revoke all on function mighty_private.finish_ai_series_hand() from public,anon,authenticated,service_role;
create trigger mighty_finish_ai_series_hand after update of settled on mighty_private.hands
for each row when (not old.settled and new.settled) execute function mighty_private.finish_ai_series_hand();

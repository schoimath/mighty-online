-- Existing ranking rows and opening balances stay in place. No Auth users
-- or human-wallet IDs are created. Only the twenty approved names can play.
alter table mighty_private.virtual_leaderboard_profiles
  drop constraint virtual_leaderboard_profiles_balance_check,
  add column bot_no smallint unique,
  add column model_id text,
  add column recover_on date,
  add column active_hand uuid references mighty_private.hands(id),
  add column last_dealt_at timestamptz,
  add constraint ranked_ai_profile_state check (
    (bot_no is null and model_id is null and active_hand is null and recover_on is null and balance>=0)
    or (bot_no is not null and model_id is not null and ((balance<=0)=(recover_on is not null)))
  );

do $roster$
declare
  names text[] := array['jun_92','한겜만','mellow','콩','JH','달수','0range','막차','mori','옆집형',
                        'slowhand','진','bbang2','일단패스','tuna','감자전','min.j','오후반차','rookie7','소금'];
  assigned integer;
begin
  update mighty_private.virtual_leaderboard_profiles p
    set bot_no=roster.n, model_id=case when roster.n%2=1 then 'astra_62_v4_1' else 'claude_opus55_v4' end,
        recover_on=case when p.balance<=0 then (now() at time zone 'Asia/Seoul')::date+1 end
  from unnest(names) with ordinality as roster(nickname,n) where roster.nickname=p.nickname;
  get diagnostics assigned = row_count;
  if assigned<>20 then raise exception '승인된 AI 선수 20명의 닉네임을 확인해 주세요.'; end if;
end;
$roster$;

create table mighty_private.ranked_ai_seats (
  hand_id uuid not null references mighty_private.hands(id),
  seat smallint not null check (seat between 0 and 4),
  bot_no smallint not null references mighty_private.virtual_leaderboard_profiles(bot_no),
  nickname text not null,
  model_id text not null,
  primary key(hand_id,seat),
  unique(hand_id,bot_no),
  unique(hand_id,seat,bot_no)
);
create table mighty_private.ranked_ai_entries (
  id bigint generated always as identity primary key,
  bot_no smallint not null references mighty_private.virtual_leaderboard_profiles(bot_no),
  kind text not null check (kind in ('settlement','recovery')),
  hand_id uuid,
  seat smallint,
  delta bigint not null,
  balance_after bigint not null,
  won boolean,
  booked_at timestamptz not null default now(),
  check ((kind='settlement' and hand_id is not null and seat is not null) or
         (kind='recovery' and hand_id is null and seat is null and won is null and balance_after=100 and delta>0)),
  foreign key(hand_id,seat,bot_no) references mighty_private.ranked_ai_seats(hand_id,seat,bot_no),
  unique(hand_id,seat)
);
create index ranked_ai_player_history on mighty_private.ranked_ai_entries(bot_no,booked_at desc);
alter table mighty_private.ranked_ai_seats enable row level security;
alter table mighty_private.ranked_ai_entries enable row level security;
revoke all on mighty_private.ranked_ai_seats, mighty_private.ranked_ai_entries,
  mighty_private.ranked_ai_entries_id_seq from public, anon, authenticated, service_role;

-- Existing hourly recovery job also restores insolvent AI to exactly 100 at
-- the next Seoul date. Allocation checks this too, without waiting for cron.
create function mighty_private.recover_ranked_ai() returns integer
language plpgsql security invoker set search_path='' as $$
declare previous record; recovered integer:=0;
begin
  for previous in select p.bot_no,p.balance from mighty_private.virtual_leaderboard_profiles p
    where p.recover_on <= (now() at time zone 'Asia/Seoul')::date and p.active_hand is null
    order by p.bot_no for update skip locked
  loop
    update mighty_private.virtual_leaderboard_profiles set balance=100,recover_on=null where bot_no=previous.bot_no;
    insert into mighty_private.ranked_ai_entries(bot_no,kind,delta,balance_after)
      values(previous.bot_no,'recovery',100-previous.balance,100);
    recovered:=recovered+1;
  end loop;
  return recovered;
end;
$$;
revoke all on function mighty_private.recover_ranked_ai() from public,anon,authenticated,service_role;
create or replace function public.chips_recover_due() returns integer
language plpgsql security definer set search_path='' as $$
declare members integer;
begin
  members:=mighty_private.recover(null);
  return members+mighty_private.recover_ranked_ai();
end;
$$;

-- Called only as part of the authorized, serialized, first successful start.
-- Never run on a read/restore/retry. Only the original null account slots
-- can own an AI. Signed names, model IDs and the manifest hash stay unchanged.
create function mighty_private.allocate_ranked_ai(h mighty_private.hands) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare
  i integer; m text; player record; s jsonb:=h.state;
begin
  if s->'rankedAI' is distinct from '1'::jsonb then return s; end if;
  if jsonb_typeof(s->'models') is distinct from 'array' or jsonb_array_length(s->'models')<>5 then
    raise exception '랭킹 AI 모델 배치를 확인해 주세요.';
  end if;
  perform mighty_private.recover_ranked_ai();
  for i in 0..4 loop
    if h.seats[i+1] is not null then continue; end if;
    m:=s->'models'->>i;
    select p.bot_no,p.nickname into player from mighty_private.virtual_leaderboard_profiles p
      where p.model_id=m and p.bot_no is not null and p.active_hand is null and p.balance>0
      order by p.last_dealt_at nulls first, p.bot_no limit 1 for update skip locked;
    if not found then continue; end if; -- Old models or full roster use an unrated table AI.
    update mighty_private.virtual_leaderboard_profiles set active_hand=h.id,last_dealt_at=now() where bot_no=player.bot_no;
    insert into mighty_private.ranked_ai_seats(hand_id,seat,bot_no,nickname,model_id)
      values(h.id,i,player.bot_no,player.nickname,m);
    if jsonb_typeof(s#>array['gameRecord','seats',i::text])='object' then
      s:=jsonb_set(s,array['gameRecord','seats',i::text,'nickname'],to_jsonb(player.nickname));
    end if;
  end loop;
  return s;
end;
$$;
revoke all on function mighty_private.allocate_ranked_ai(mighty_private.hands) from public,anon,authenticated,service_role;

create function mighty_private.settle_ranked_ai(h mighty_private.hands, deltas integer[], result jsonb)
returns void language plpgsql security invoker set search_path='' as $$
declare player record; chips bigint; winner boolean;
begin
  for player in select a.bot_no,a.seat from mighty_private.ranked_ai_seats a where a.hand_id=h.id order by a.bot_no
  loop
    update mighty_private.virtual_leaderboard_profiles p
      set balance=p.balance+deltas[player.seat+1], active_hand=null,
          recover_on=case when p.balance+deltas[player.seat+1]<=0 then (now() at time zone 'Asia/Seoul')::date+1 end
      where p.bot_no=player.bot_no and p.active_hand=h.id returning p.balance into strict chips;
    winner:=case when jsonb_typeof(result->'won')='boolean' and jsonb_typeof(result->'declarer')='number' then
      (result->>'won')::boolean=(player.seat=(result->>'declarer')::integer or coalesce(player.seat=(result->>'friend')::integer,false)) end;
    insert into mighty_private.ranked_ai_entries(bot_no,kind,hand_id,seat,delta,balance_after,won)
      values(player.bot_no,'settlement',h.id,player.seat,deltas[player.seat+1],chips,winner);
  end loop;
end;
$$;
revoke all on function mighty_private.settle_ranked_ai(mighty_private.hands,integer[],jsonb) from public,anon,authenticated,service_role;

create or replace function mighty_private.hand_json(h mighty_private.hands) returns jsonb
language sql stable strict security invoker set search_path='' as $$
  select jsonb_build_object('hand',h.id,'room',h.room,'host',h.host_id,'seats',h.seats,
         'state',h.state,'revision',h.revision,'settled',h.settled,
         'seatBalances',jsonb_agg(case when h.settled then coalesce(charge.balance_after,ai_charge.balance_after)
                                       else coalesce(wallet.balance,ai.balance) end order by seat.pos),
         'rankedBots',jsonb_agg(case when a.bot_no is not null then jsonb_build_object('nickname',a.nickname,'model',a.model_id) end
                                order by seat.pos))
  from unnest(h.seats) with ordinality seat(user_id,pos)
  left join mighty_private.wallets wallet on not h.settled and wallet.user_id=seat.user_id
  left join mighty_private.chip_entries charge on h.settled and charge.hand_id=h.id and charge.user_id=seat.user_id
  left join mighty_private.ranked_ai_seats a on a.hand_id=h.id and a.seat=seat.pos-1 and seat.user_id is null
  left join mighty_private.virtual_leaderboard_profiles ai on not h.settled and ai.bot_no=a.bot_no
  left join mighty_private.ranked_ai_entries ai_charge on h.settled and ai_charge.hand_id=h.id and ai_charge.seat=a.seat;
$$;

-- Existing service-only entrypoints retain consent, locking, idempotence,
-- recovery and member settlement. Added calls run inside the same transaction.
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
  if p_state->'rankedAI' = '1'::jsonb then
    initial_state:=mighty_private.allocate_ranked_ai(hand_row);
    if initial_state is distinct from hand_row.state then
      update mighty_private.hands set state=initial_state where id=p_hand returning * into hand_row;
    end if;
  end if;
  update mighty_private.wallets set active_hand=p_hand where user_id=any(ordered_seats);
  delete from mighty_private.approvals where hand_id=p_hand and user_id=any(array_append(ordered_seats,p_host));
  return mighty_private.hand_json(hand_row);
end;
$function$;

CREATE OR REPLACE FUNCTION public.chips_update_hand(p_hand uuid, p_revision integer, p_state jsonb, p_deltas jsonb DEFAULT NULL::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  hand_row mighty_private.hands;
  deltas integer[];
  new_balance bigint;
  entry record;
begin
  select * into strict hand_row from mighty_private.hands where id=p_hand for update;
  if hand_row.settled or p_revision is distinct from hand_row.revision then
    return mighty_private.hand_json(hand_row) || jsonb_build_object('applied',false);
  end if;
  if jsonb_typeof(p_state) is distinct from 'object' or
     (p_state->>'manifest') is distinct from hand_row.manifest then raise exception '잘못된 판 상태입니다.'; end if;
  if p_deltas is not null then
    if jsonb_typeof(p_deltas) <> 'array' or jsonb_array_length(p_deltas)<>5 or
       exists(select 1 from jsonb_array_elements(p_deltas) d where jsonb_typeof(d) <> 'number'
                or d::text !~ '^-?[0-9]+$') then raise exception '다섯 자리의 점수를 확인해 주세요.'; end if;
    deltas := array(select value::integer from jsonb_array_elements_text(p_deltas) with ordinality d(value,position)
                    order by position);
    if (select sum(delta) from unnest(deltas) delta) <> 0 then raise exception '정산의 합계가 맞지 않습니다.'; end if;
    for entry in select uid,deltas[position::integer] delta from unnest(hand_row.seats) with ordinality s(uid,position)
                  where uid is not null order by uid
    loop
      -- An administrator can now change the wallet while its hand is open.
      -- Book an overdue Seoul-day recovery before charging this settlement.
      perform 1 from mighty_private.wallets where user_id=entry.uid for update;
      perform mighty_private.recover(entry.uid);
      update mighty_private.wallets set balance=balance+entry.delta,active_hand=null,
        recover_on=case when balance+entry.delta<=0 then coalesce(recover_on,(now() at time zone 'Asia/Seoul')::date+1) end
        where user_id=entry.uid and active_hand=p_hand returning balance into strict new_balance;
      insert into mighty_private.chip_entries(user_id,kind,hand_id,delta,balance_after)
        values(entry.uid,'settlement',p_hand,entry.delta,new_balance);
    end loop;
    perform mighty_private.settle_ranked_ai(hand_row,deltas,p_state#>'{round,result}');
  end if;
  update mighty_private.hands set state=p_state,revision=revision+1,settled=p_deltas is not null,
    due_at=case when p_deltas is null then
      coalesce(to_timestamp((p_state->>'dueAt')::double precision/1000),now()+interval '1 minute') end
    where id=p_hand returning * into hand_row;
  return mighty_private.hand_json(hand_row) || jsonb_build_object('applied',true);
end;
$function$;

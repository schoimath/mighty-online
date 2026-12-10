-- NULL marks already-open hands whose participants agreed to uncapped settlement.
-- No historical balance or finished game is rewritten.
-- All existing values are NULL; enforce the shape for new writes without
-- scanning the game archive while holding the migration lock.
alter table mighty_private.hands add column chip_stakes bigint[],
  add constraint chip_stakes_five_seats check (chip_stakes is null or
    (cardinality(chip_stakes)=5 and array_ndims(chip_stakes)=1 and array_lower(chip_stakes,1)=1)) not valid;

-- Integer largest-remainder allocation within each side, weighted by the
-- individually payable/requestable amounts. Matching seat order breaks ties.
-- numeric intermediates ensure exact multiplication and division of bigints.
create function mighty_private.capped_chip_deltas(scores bigint[], caps bigint[])
returns bigint[] language sql immutable strict parallel safe set search_path='' as $$
  with seats as (
    select i,sign(scores[i]::numeric) side,
      least(abs(scores[i]::numeric),case when caps[i] is null then abs(scores[i]::numeric)
        else greatest(0,caps[i])::numeric end) weight
    from generate_series(1,5) i
  ), totals as (
    select s.*,sum(weight) over (partition by side) available,
      least(coalesce(sum(weight) filter(where side>0) over (),0),
            coalesce(sum(weight) filter(where side<0) over (),0)) pot
    from seats s
  ), shares as (
    select t.*,coalesce(div(weight*pot,nullif(available,0)),0) base,
      coalesce(mod(weight*pot,nullif(available,0)),0) remainder from totals t
  ), ranked as (
    select s.*,sum(base) over(partition by side) taken,
      row_number() over(partition by side order by remainder desc,i) tie from shares s
  )
  select array_agg((side*(base+case when weight>0 and tie<=pot-taken then 1 else 0 end))::bigint order by i)
    from ranked;
$$;
revoke all on function mighty_private.capped_chip_deltas(bigint[],bigint[]) from public,anon,authenticated,service_role;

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
  -- Participants and assigned AI wallets are locked by the start/allocation
  -- routines. An unranked AI seat uses the common wallet and has no personal cap.
  update mighty_private.hands set state=initial_state - 'chipDeltas' - 'scoreDeltas',
    chip_stakes=(select array_agg(coalesce(w.balance,b.balance) order by s.pos)
      from unnest(ordered_seats) with ordinality s(uid,pos)
      left join mighty_private.wallets w on w.user_id=s.uid
      left join mighty_private.ranked_ai_seats a on a.hand_id=p_hand and a.seat=s.pos-1
      left join mighty_private.virtual_leaderboard_profiles b on b.bot_no=a.bot_no)
    where id=p_hand returning * into hand_row;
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
  deltas bigint[];
  effective_limits bigint[];
  new_balance bigint;
  entry record;
begin
  select * into strict hand_row from mighty_private.hands where id=p_hand for update;
  if hand_row.settled or p_revision is distinct from hand_row.revision then
    return mighty_private.hand_json(hand_row) || jsonb_build_object('applied',false);
  end if;
  if jsonb_typeof(p_state) is distinct from 'object' or
     (p_state->>'manifest') is distinct from hand_row.manifest then raise exception '잘못된 판 상태입니다.'; end if;
  -- The receipt fields are generated only from the verified final score.
  p_state:=p_state - 'scoreDeltas' - 'chipDeltas';
  if p_deltas is not null then
    if jsonb_typeof(p_deltas) <> 'array' or jsonb_array_length(p_deltas)<>5 or
       exists(select 1 from jsonb_array_elements(p_deltas) d where jsonb_typeof(d) <> 'number'
                or d::text !~ '^-?[0-9]+$') then raise exception '다섯 자리의 점수를 확인해 주세요.'; end if;
    deltas := array(select value::bigint from jsonb_array_elements_text(p_deltas) with ordinality d(value,position)
                    order by position);
    if (select sum(delta) from unnest(deltas) delta) <> 0 then raise exception '정산의 합계가 맞지 않습니다.'; end if;
    -- Lock wallets in the same order as a start and apply overdue recovery first.
    for entry in select uid from unnest(hand_row.seats) s(uid) where uid is not null order by uid loop
      perform 1 from mighty_private.wallets where user_id=entry.uid for update;
      perform mighty_private.recover(entry.uid);
    end loop;
    if hand_row.chip_stakes is not null then
      perform b.bot_no from mighty_private.ranked_ai_seats a
        join mighty_private.virtual_leaderboard_profiles b on b.bot_no=a.bot_no
        where a.hand_id=p_hand order by b.bot_no for update of b;
      -- A debit during this hand cannot spend chips that have since been
      -- removed by the administrator. A top-up cannot raise the signed limit.
      select array_agg(case when hand_row.chip_stakes[s.pos] is null then null
          when deltas[s.pos]<0 then least(hand_row.chip_stakes[s.pos],greatest(0,coalesce(w.balance,b.balance)))
          else hand_row.chip_stakes[s.pos] end order by s.pos) into effective_limits
        from unnest(hand_row.seats) with ordinality s(uid,pos)
        left join mighty_private.wallets w on w.user_id=s.uid
        left join mighty_private.ranked_ai_seats a on a.hand_id=p_hand and a.seat=s.pos-1
        left join mighty_private.virtual_leaderboard_profiles b on b.bot_no=a.bot_no;
      deltas:=mighty_private.capped_chip_deltas(deltas,effective_limits);
      p_state:=p_state||jsonb_build_object('scoreDeltas',p_deltas,'chipDeltas',to_jsonb(deltas));
    end if;
    for entry in select uid,deltas[position::integer] delta from unnest(hand_row.seats) with ordinality s(uid,position)
                  where uid is not null order by uid
    loop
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

-- All three arrays share one ordering. Prize eligibility comes from the same
-- normalized settlement and original human-seat checks as the Hall ranking.
create function mighty_private.replay_winner_team(h mighty_private.hands,p_score bigint) returns jsonb
language sql stable security invoker set search_path='' as $$
  with seats as (
    select s.i, s.uid, h.state#>array['gameRecord','seats',(s.i-1)::text] as info,
      h.state->'names'->>((s.i-1)::int) as recorded_name, h.state#>'{round,result}' as r
    from unnest(h.seats) with ordinality s(uid,i)
  ), winners as (
    select *, uid is null and (info->>'initial') is not distinct from 'ai' as ai
    from seats where (r->>'won')::boolean =
      (i-1=(r->>'declarer')::int or coalesce(i-1=(r->>'friend')::int,false))
  ), scorers as (
    select c.seat from mighty_private.replay_candidates(h) c
    where p_score>0 and c.eligible and c.score=p_score
  ), labels as (
    select i,ai,scorers.seat is not null as top_scorer,
      case when uid is not null then mighty_private.replay_public_name(uid,(i-1)::int)
      when ai then coalesce('AI '||nullif(trim(info->>'nickname'),''),
        case when trim(recorded_name) ~* '^AI([[:space:]]|$)' then trim(recorded_name) end)
      end as name, (case when ai then 'AI ' else '플레이어 ' end)||i::text as fallback
    from winners left join scorers on scorers.seat=i-1
  )
  select jsonb_build_object(
    'winners', coalesce(jsonb_agg(case when name is null or
      name ~* '[@[:cntrl:]]|[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}'
      then fallback else left(name,32) end order by i),'[]'::jsonb),
    'winnerIsAi', coalesce(jsonb_agg(ai order by i),'[]'::jsonb),
    'winnerIsTopScorer', coalesce(jsonb_agg(top_scorer order by i),'[]'::jsonb))
  from labels
$$;
revoke all on function mighty_private.replay_winner_team(mighty_private.hands,bigint) from public,anon,authenticated,service_role;

create or replace function mighty_private.replay_winners(h mighty_private.hands) returns jsonb
language sql stable security invoker set search_path='' as $$
  select mighty_private.replay_winner_team(h,null)->'winners'
$$;

-- The public function stays an invoker and still admits only the Edge service.
-- Isolate this read-only list so the mutation and private replay paths stay
-- unchanged. Build each list row from the same top-ten cutoff as replay access.
create function mighty_private.replay_hall_page(p_offset integer) returns jsonb
language sql stable security definer set search_path='' as $$
  with ranked as (
    select e,rank() over(order by e.score desc) as place from mighty_private.replay_global_top() e
  ), page as (
    select * from ranked order by (e).score desc,(e).finished_at,(e).hand_id,(e).seat
    offset greatest(0,coalesce(p_offset,0))
  )
  select jsonb_build_object('more',false,'rows',coalesce(jsonb_agg(
    (mighty_private.replay_item(e)-'role') ||
    jsonb_build_object('entryId',mighty_private.replay_hall_id((e).hand_id),'place',place) ||
    mighty_private.replay_winner_team(archive,(e).score)
    order by (e).score desc,(e).finished_at,(e).hand_id,(e).seat),'[]'::jsonb))
  from page join mighty_private.hands archive on archive.id=(e).hand_id
$$;
revoke all on function mighty_private.replay_hall_page(integer) from public,anon,authenticated,service_role;
grant execute on function mighty_private.replay_hall_page(integer) to service_role;

create or replace function public.mighty_replay_vault(p_op text,p_user uuid,p_hand uuid,p_entry uuid,p_offset integer)
returns jsonb language sql security invoker set search_path=''
return case when p_op='hall' then mighty_private.replay_hall_page(p_offset)
  else mighty_private.replay_service(p_op,p_user,p_hand,p_entry,p_offset) end;

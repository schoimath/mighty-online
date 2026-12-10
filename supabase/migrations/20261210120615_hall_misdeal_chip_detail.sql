-- Use the final recorded exponent from the hand already joined for winner names.
-- Rankings, historical entries, settlement amounts and privileges are unchanged.
create or replace function mighty_private.replay_hall_page(p_offset integer) returns jsonb
language sql stable security definer set search_path='' as $$
  with ranked as (
    select e,rank() over(order by e.score desc) as place from mighty_private.replay_global_top() e
  ), page as (
    select * from ranked order by (e).score desc,(e).finished_at,(e).hand_id,(e).seat
    offset greatest(0,coalesce(p_offset,0))
  )
  select jsonb_build_object('more',false,'rows',coalesce(jsonb_agg(
    (mighty_private.replay_item(e)-'role') ||
    jsonb_build_object('entryId',mighty_private.replay_hall_id((e).hand_id),'place',place,
      'misdealDoubles',coalesce((archive.state#>>'{round,result,misdealDoubles}')::integer,0)) ||
    mighty_private.replay_winner_team(archive,(e).score)
    order by (e).score desc,(e).finished_at,(e).hand_id,(e).seat),'[]'::jsonb))
  from page join mighty_private.hands archive on archive.id=(e).hand_id
$$;

create or replace function mighty_private.replay_weekly_page(p_offset integer) returns jsonb
language sql stable security definer set search_path='' as $$
  with ranked as (
    select e,rank() over(order by e.score desc) as place from mighty_private.replay_weekly_top(date_trunc('week',now() at time zone 'Asia/Seoul')) e
  ), page as (
    select * from ranked order by (e).score desc,(e).finished_at,(e).hand_id,(e).seat
    offset greatest(0,coalesce(p_offset,0))
  )
  select jsonb_build_object('more',false,'rows',coalesce(jsonb_agg(
    (mighty_private.replay_item(e)-'role') ||
    jsonb_build_object('entryId',mighty_private.replay_hall_id((e).hand_id),'place',place,
      'misdealDoubles',coalesce((archive.state#>>'{round,result,misdealDoubles}')::integer,0)) ||
    mighty_private.replay_winner_team(archive,(e).score)
    order by (e).score desc,(e).finished_at,(e).hand_id,(e).seat),'[]'::jsonb))
  from page join mighty_private.hands archive on archive.id=(e).hand_id
$$;

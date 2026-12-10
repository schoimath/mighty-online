-- Every multiplier is part of the signed personal score. For legacy uncapped
-- games, the ledger already contains that amount. New games can pay fewer chips.
lock table mighty_private.hands in share row exclusive mode;

create or replace function mighty_private.replay_candidates(h mighty_private.hands)
returns table(owner uuid,hand_id uuid,seat smallint,finished_at timestamptz,score bigint,
    settled_score bigint,summary jsonb,eligible boolean)
language sql stable security invoker set search_path='' as $$
  select s.uid,h.id,(s.i-1)::smallint,c.booked_at,
    coalesce((h.state->'scoreDeltas'->>((s.i-1)::int))::bigint,c.delta),c.delta,
    jsonb_build_object('suit',h.state#>>'{round,bid,suit}','target',(r->>'target')::int,
      'points',(r->>'points')::int,'role',case when (r->>'declarer')::int=s.i-1 then 'declarer'
        when (r->>'friend')::int=s.i-1 then 'friend' else 'defender' end,
      'noFriend',r->>'friend' is null,'run',(r->>'points')::int=20,'backrun',(r->>'points')::int<=10,
      'humanCount',cardinality(array_remove(h.seats,null))),
    (h.state->'bots'->((s.i-1)::int)='false'::jsonb and (r->>'won')::boolean=
      (s.i-1=(r->>'declarer')::int or coalesce(s.i-1=(r->>'friend')::int,false)))
  from unnest(h.seats) with ordinality s(uid,i)
  join mighty_private.chip_entries c on c.user_id=s.uid and c.hand_id=h.id and c.kind='settlement'
  join auth.users u on u.id=s.uid and u.email_confirmed_at is not null and u.deleted_at is null
  cross join lateral (select h.state#>'{round,result}' as r) final
  where h.settled and h.state#>>'{gameRecord,complete}'='true'
    and h.state#>>'{gameRecord,format}'='1'
    and h.state#>>array['gameRecord','seats',(s.i-1)::text,'initial']='human'
    and jsonb_typeof(r->'won')='boolean';
$$;

-- An all-time personal cutoff could hide this week's best game. Keep lightweight
-- references for eligible winners. Cards stay in the existing game archive.
create index replay_top_week on mighty_private.replay_entries
  (date_trunc('week',finished_at at time zone 'Asia/Seoul'),score desc,finished_at,hand_id,seat) where hall;
create index replay_member_bookmarks on mighty_private.replay_entries(owner) where bookmarked;

create or replace function mighty_private.finish_replay_entries() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  insert into mighty_private.replay_entries(owner,hand_id,seat,finished_at,score,settled_score,summary,hall)
    select owner,hand_id,seat,finished_at,score,settled_score,summary,true
    from mighty_private.replay_candidates(new) where eligible and score>0
    on conflict(owner,hand_id) do update set hall=true,score=excluded.score,settled_score=excluded.settled_score;
  return null;
end; $$;

-- Recover historical contenders evicted under the old cutoff. Refresh booked
-- losses too, without changing existing bookmarks or public/personal identifiers.
insert into mighty_private.replay_entries(owner,hand_id,seat,finished_at,score,settled_score,summary,hall)
  select c.owner,c.hand_id,c.seat,c.finished_at,c.score,c.settled_score,c.summary,c.eligible and c.score>0
  from mighty_private.hands h cross join lateral mighty_private.replay_candidates(h) c
  where h.settled and (c.eligible and c.score>0 or exists (
    select 1 from mighty_private.replay_entries e where (e.owner,e.hand_id)=(c.owner,c.hand_id) and e.bookmarked))
  on conflict(owner,hand_id) do update set hall=excluded.hall,score=excluded.score,settled_score=excluded.settled_score;

create function mighty_private.replay_weekly_top(p_week timestamp) returns setof mighty_private.replay_entries
language sql stable security invoker set search_path='' as $$
  with candidates as (
    select e.* from mighty_private.replay_entries e
    join auth.users u on u.id=e.owner where e.hall and date_trunc('week',e.finished_at at time zone 'Asia/Seoul')=p_week and u.deleted_at is null and u.email_confirmed_at is not null
    order by e.score desc,e.finished_at,e.hand_id,e.seat limit 50
  ), hands as (
    select distinct on (hand_id) * from candidates
    order by hand_id,score desc,finished_at,seat
  )
  select * from hands order by score desc,finished_at,hand_id limit 10
$$;
create function mighty_private.replay_weekly_page(p_offset integer) returns jsonb
language sql stable security definer set search_path='' as $$
  with ranked as (
    select e,rank() over(order by e.score desc) as place from mighty_private.replay_weekly_top(date_trunc('week',now() at time zone 'Asia/Seoul')) e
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
revoke all on function mighty_private.replay_weekly_top(timestamp), mighty_private.replay_weekly_page(integer)
  from public,anon,authenticated,service_role;

create or replace function mighty_private.replay_service(p_op text,p_user uuid,p_hand uuid,p_entry uuid,p_offset integer)
returns jsonb language plpgsql security definer set search_path='' as $$
declare answer jsonb; rec mighty_private.replay_entries%rowtype; h mighty_private.hands%rowtype; p record;
  pos integer:=greatest(0,coalesce(p_offset,0)); lim constant integer:=20;
begin
  if p_op='hall-weekly' then return mighty_private.replay_weekly_page(pos); end if;
  if p_op='hall' then return mighty_private.replay_hall_page(pos); end if;
  if p_op<>'public-replay' then
    if p_user is null then return jsonb_build_object('failure','login_required'); end if;
    perform mighty_private.require_verified(p_user);
  end if;
  if p_op='mine' then
    with mine as (
      select t from mighty_private.replay_personal_top(p_user) t
      union select e from mighty_private.replay_entries e where e.owner=p_user and e.bookmarked
    ), items as (
      select (t).*, mighty_private.replay_item(t)||jsonb_build_object('handId',(t).hand_id,'entryId',(t).entry_id,
        'seat',(t).seat,'bookmarked',(t).bookmarked) as item from mine
    ) select jsonb_build_object('top',coalesce(jsonb_agg(item order by score desc,finished_at,hand_id)
      filter(where hand_id in (select t.hand_id from mighty_private.replay_personal_top(p_user) t)),'[]'::jsonb),'bookmarks',coalesce(jsonb_agg(item order by finished_at desc,hand_id)
      filter(where bookmarked),'[]'::jsonb),'bookmarkLimit',lim) into answer from items;
    return answer;
  end if;
  if p_op in ('save','remove') then
    -- Use the same account lock as settlement. Two concurrent saves must not exceed the limit.
    perform 1 from mighty_private.wallets w where w.user_id=p_user for update;
    if p_op='remove' then
      update mighty_private.replay_entries set bookmarked=false where owner=p_user and hand_id=p_hand;
      delete from mighty_private.replay_entries where owner=p_user and hand_id=p_hand and not hall;
      return '{"ok":true}'::jsonb;
    end if;
    if exists(select 1 from mighty_private.replay_entries where owner=p_user and hand_id=p_hand and bookmarked)
      then return '{"ok":true}'::jsonb; end if;
    select c.* into p from mighty_private.hands hh cross join lateral mighty_private.replay_candidates(hh) c
      where hh.id=p_hand and c.owner=p_user;
    if not found then return '{"failure":"unavailable"}'::jsonb; end if;
    if (select count(*) from mighty_private.replay_entries where owner=p_user and bookmarked)>=lim
      then return '{"failure":"bookmark_limit"}'::jsonb; end if;
    insert into mighty_private.replay_entries(owner,hand_id,seat,finished_at,score,settled_score,summary,bookmarked)
      values(p.owner,p.hand_id,p.seat,p.finished_at,p.score,p.settled_score,p.summary,true)
      on conflict(owner,hand_id) do update set bookmarked=true;
    return '{"ok":true}'::jsonb;
  end if;
  if p_op='public-replay' then
    -- Honor previous public winner-entry links only while the hand itself is
    -- still ranked. A losing or bookmark-only entry cannot authorize a read.
    select e.* into rec from (
      select * from mighty_private.replay_global_top()
      union all select * from mighty_private.replay_weekly_top(date_trunc('week',now() at time zone 'Asia/Seoul'))
    ) e
      where mighty_private.replay_hall_id(e.hand_id)=p_entry or e.hand_id=(
        select old.hand_id from mighty_private.replay_entries old join auth.users u on u.id=old.owner
        where old.entry_id=p_entry and old.hall and u.deleted_at is null and u.email_confirmed_at is not null) limit 1;
  elsif p_op='replay' then
    select * into rec from mighty_private.replay_entries where owner=p_user and hand_id=p_hand and
      (bookmarked or exists(select 1 from mighty_private.replay_personal_top(p_user) t where t.hand_id=p_hand));
  else return '{"failure":"invalid"}'::jsonb; end if;
  if rec.hand_id is null then return '{"failure":"unavailable"}'::jsonb; end if;
  select * into h from mighty_private.hands where id=rec.hand_id and settled;
  if h.id is null or h.state#>>'{gameRecord,complete}' is distinct from 'true' then return '{"failure":"unavailable"}'::jsonb; end if;
  return jsonb_build_object('record',h.state->'gameRecord','names',
    (select jsonb_agg(case when p_op='public-replay' and s.uid is not null then '플레이어 '||s.i::text
      else h.state->'names'->>((s.i-1)::int) end order by s.i) from unnest(h.seats) with ordinality s(uid,i)),
    'humanSeats',(select jsonb_agg(s.uid is not null order by s.i) from unnest(h.seats) with ordinality s(uid,i)),
    'winnerNames',(select jsonb_agg(case when p_op='public-replay' and s.uid is not null and
        (h.state#>>'{round,result,won}')::boolean=(s.i-1=(h.state#>>'{round,result,declarer}')::int
          or coalesce(s.i-1=(h.state#>>'{round,result,friend}')::int,false))
        then mighty_private.replay_public_name(s.uid,(s.i-1)::int) end order by s.i)
      from unnest(h.seats) with ordinality s(uid,i)),
    'seat',rec.seat,'finishedAt',rec.finished_at,'handId',h.id);
end; $$;

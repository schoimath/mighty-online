-- One entry per (person, hand): an eleventh personal score already has ten
-- distinct better hands ahead of it. Ten candidates per person therefore
-- suffice even when several players win the same game.
-- Per-account wallet locks already serialize settlement and candidate pruning.
-- Hold new settlements until the one-time historic backfill and trigger agree.
lock table mighty_private.hands in share row exclusive mode;

drop index mighty_private.replay_top_public;
create index replay_top_public on mighty_private.replay_entries(score desc,finished_at,hand_id,seat) where hall;
comment on column mighty_private.replay_entries.hall is 'Ranking candidate. Personal and public visibility are determined independently.';

create or replace function mighty_private.finish_replay_entries() returns trigger
language plpgsql security definer set search_path='' as $$
declare p record;
begin
  for p in select * from mighty_private.replay_candidates(new) c where c.score>0 and c.eligible loop
    insert into mighty_private.replay_entries(owner,hand_id,seat,finished_at,score,settled_score,summary,hall)
      values(p.owner,p.hand_id,p.seat,p.finished_at,p.score,p.settled_score,p.summary,true)
      on conflict(owner,hand_id) do update set hall=true;
    update mighty_private.replay_entries e set hall=false where e.owner=p.owner and e.hand_id in (
      select x.hand_id from mighty_private.replay_entries x where x.owner=p.owner and x.hall
      order by x.score desc,x.finished_at,x.hand_id offset 10);
    delete from mighty_private.replay_entries e where e.owner=p.owner and not e.hall and not e.bookmarked;
  end loop;
  return null;
end; $$;

-- Include already-settled games for which the original full game record exists.
insert into mighty_private.replay_entries as dst(owner,hand_id,seat,finished_at,score,settled_score,summary,hall)
select owner,hand_id,seat,finished_at,score,settled_score,summary,true from (
  select c.*,row_number() over(partition by c.owner order by c.score desc,c.finished_at,c.hand_id) as n
  from mighty_private.hands h cross join lateral mighty_private.replay_candidates(h) c
  where h.settled and c.score>0 and c.eligible) ranked where n<=10
on conflict(owner,hand_id) do update set hall=true where not dst.hall;

-- At most five seats can share a hand. Thus the first fifty eligible scores
-- contain the ten strongest distinct hands (or all hands if there are fewer).
-- The score-ordered index bounds the work before the two small sorts.
create function mighty_private.replay_global_top() returns setof mighty_private.replay_entries
language sql stable security invoker set search_path='' as $$
  with candidates as (
    select e.* from mighty_private.replay_entries e
    join auth.users u on u.id=e.owner where e.hall and u.deleted_at is null and u.email_confirmed_at is not null
    order by e.score desc,e.finished_at,e.hand_id,e.seat limit 50
  ), hands as (
    select distinct on (hand_id) * from candidates
    order by hand_id,score desc,finished_at,seat
  )
  select * from hands order by score desc,finished_at,hand_id limit 10
$$;
-- A stable public UUID independent of which winning seat currently represents a
-- hand. The input is a random private hand UUID. The cutoff, not the digest,
-- determines whether a public request is allowed to read a spectator replay.
create function mighty_private.replay_hall_id(h uuid) returns uuid
language sql immutable strict parallel safe security invoker set search_path='' as $$
  select left(encode(sha256(convert_to('mighty:public-hall:hand:v1:'||h::text,'UTF8')),'hex'),32)::uuid
$$;
create function mighty_private.replay_winners(h mighty_private.hands) returns jsonb
language sql stable security invoker set search_path='' as $$
  select coalesce(jsonb_agg(case
    when name is null or name ~* '[@[:cntrl:]]|[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}'
      then fallback else left(name,32) end order by i),'[]'::jsonb)
  from (
    select s.i, case when s.uid is not null then mighty_private.replay_public_name(s.uid,(s.i-1)::int)
      when info->>'initial'='ai' then coalesce('AI '||nullif(trim(info->>'nickname'),''),
        case when trim(h.state->'names'->>((s.i-1)::int)) ~* '^AI([[:space:]]|$)'
        then trim(h.state->'names'->>((s.i-1)::int)) end) end as name,
      case when s.uid is null and info->>'initial'='ai' then 'AI ' else '플레이어 ' end||s.i::text as fallback
    from unnest(h.seats) with ordinality s(uid,i)
    cross join lateral (select h.state#>array['gameRecord','seats',(s.i-1)::text] as info,h.state#>'{round,result}' as r) t
    where (r->>'won')::boolean=(s.i-1=(r->>'declarer')::int or coalesce(s.i-1=(r->>'friend')::int,false))
  ) winners
$$;
create function mighty_private.replay_personal_top(p_user uuid) returns setof mighty_private.replay_entries
language sql stable security invoker set search_path='' as $$
  select e.* from mighty_private.replay_entries e where e.owner=p_user and e.hall
  order by e.score desc,e.finished_at,e.hand_id limit 5
$$;
revoke all on function mighty_private.replay_global_top(), mighty_private.replay_personal_top(uuid),
    mighty_private.replay_hall_id(uuid), mighty_private.replay_winners(mighty_private.hands)
  from public,anon,authenticated,service_role;

create or replace function mighty_private.replay_service(p_op text,p_user uuid,p_hand uuid,p_entry uuid,p_offset integer)
returns jsonb language plpgsql security definer set search_path='' as $$
declare answer jsonb; rec mighty_private.replay_entries%rowtype; h mighty_private.hands%rowtype; p record;
  pos integer:=greatest(0,coalesce(p_offset,0)); lim constant integer:=20;
begin
  if p_op='hall' then
    with ranked as (
      select e,rank() over(order by e.score desc) as place from mighty_private.replay_global_top() e
    ), page as (
      select * from ranked order by (e).score desc,(e).finished_at,(e).hand_id,(e).seat offset pos
    )
    select jsonb_build_object('more',false,'rows',coalesce(jsonb_agg(
      (mighty_private.replay_item(e)-'role')||jsonb_build_object('entryId',mighty_private.replay_hall_id((e).hand_id),
      'place',place,'winners',mighty_private.replay_winners(archive))
      order by (e).score desc,(e).finished_at,(e).hand_id,(e).seat),'[]'::jsonb)) into answer
      from page join mighty_private.hands archive on archive.id=(e).hand_id;
    return answer;
  end if;
  if p_op<>'public-replay' then
    if p_user is null then return jsonb_build_object('failure','login_required'); end if;
    perform mighty_private.require_verified(p_user);
  end if;
  if p_op='mine' then
    with mine as (
      select e.*, mighty_private.replay_item(e)||jsonb_build_object('handId',e.hand_id,'entryId',e.entry_id,
        'seat',e.seat,'bookmarked',e.bookmarked) as item from mighty_private.replay_entries e where e.owner=p_user
    ) select jsonb_build_object('top',coalesce(jsonb_agg(item order by score desc,finished_at,hand_id)
      filter(where hand_id in (select t.hand_id from mighty_private.replay_personal_top(p_user) t)),'[]'::jsonb),'bookmarks',coalesce(jsonb_agg(item order by finished_at desc,hand_id)
      filter(where bookmarked),'[]'::jsonb),'bookmarkLimit',lim) into answer from mine;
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
    select e.* into rec from mighty_private.replay_global_top() e
      where mighty_private.replay_hall_id(e.hand_id)=p_entry or e.hand_id=(
        select old.hand_id from mighty_private.replay_entries old join auth.users u on u.id=old.owner
        where old.entry_id=p_entry and old.hall and u.deleted_at is null and u.email_confirmed_at is not null);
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

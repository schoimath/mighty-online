-- A reference to an existing settled game, never a second copy of the cards.
create table mighty_private.replay_entries (
  owner uuid not null references auth.users(id) on delete cascade,
  hand_id uuid not null references mighty_private.hands(id),
  entry_id uuid not null default gen_random_uuid() unique,
  seat smallint not null check (seat between 0 and 4),
  finished_at timestamptz not null,
  score bigint not null, settled_score bigint not null,
  summary jsonb not null, hall boolean not null default false, bookmarked boolean not null default false,
  primary key(owner,hand_id)
);
create index replay_top_member on mighty_private.replay_entries(owner,score desc,finished_at,hand_id) where hall;
create index replay_top_public on mighty_private.replay_entries(score desc,finished_at,entry_id) where hall;
alter table mighty_private.replay_entries enable row level security;
revoke all on mighty_private.replay_entries from public,anon,authenticated,service_role;

-- Score comes from the ledger. Optional redeal doubles affect the paid amount
-- only. The SQL never trusts a score, seat, nickname or move from the browser.
create function mighty_private.replay_candidates(h mighty_private.hands)
returns table(owner uuid,hand_id uuid,seat smallint,finished_at timestamptz,score bigint,
    settled_score bigint,summary jsonb,eligible boolean)
language sql stable security invoker set search_path='' as $$
  select s.uid,h.id,(s.i-1)::smallint,c.booked_at,
    (c.delta::numeric / power(2::numeric,coalesce((r->>'misdealDoubles')::int,0)))::bigint,c.delta,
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
revoke all on function mighty_private.replay_candidates(mighty_private.hands) from public,anon,authenticated,service_role;

-- Finished hands are serialized by the wallet transaction for every participant.
-- Retain only five positive personal bests, plus any entries deliberately kept.
create function mighty_private.finish_replay_entries() returns trigger
language plpgsql security definer set search_path='' as $$
declare p record;
begin
  for p in select * from mighty_private.replay_candidates(new) c where c.score>0 and c.eligible loop
    insert into mighty_private.replay_entries(owner,hand_id,seat,finished_at,score,settled_score,summary,hall)
      values(p.owner,p.hand_id,p.seat,p.finished_at,p.score,p.settled_score,p.summary,true)
      on conflict(owner,hand_id) do update set hall=true;
    update mighty_private.replay_entries e set hall=false where e.owner=p.owner and e.hand_id in (
      select x.hand_id from mighty_private.replay_entries x where x.owner=p.owner and x.hall
      order by x.score desc,x.finished_at,x.hand_id offset 5);
    delete from mighty_private.replay_entries e where e.owner=p.owner and not e.hall and not e.bookmarked;
  end loop;
  return null;
end; $$;
revoke all on function mighty_private.finish_replay_entries() from public,anon,authenticated,service_role;
create trigger mighty_finish_replays after update of settled on mighty_private.hands
  for each row when (new.settled and not old.settled) execute function mighty_private.finish_replay_entries();
-- Include already-settled games for which the original full game record exists.
insert into mighty_private.replay_entries(owner,hand_id,seat,finished_at,score,settled_score,summary,hall)
select owner,hand_id,seat,finished_at,score,settled_score,summary,true from (
  select c.*,row_number() over(partition by c.owner order by c.score desc,c.finished_at,c.hand_id) as n
  from mighty_private.hands h cross join lateral mighty_private.replay_candidates(h) c
  where h.settled and c.score>0 and c.eligible) ranked where n<=5;

create function mighty_private.replay_item(e mighty_private.replay_entries) returns jsonb
language sql immutable strict security invoker set search_path='' as $$
  select e.summary || jsonb_build_object('finishedAt',e.finished_at,'score',e.score::text,'settledScore',e.settled_score::text)
$$;
revoke all on function mighty_private.replay_item(mighty_private.replay_entries) from public,anon,authenticated,service_role;

-- community_nickname only reads the explicitly chosen public profile name.
-- Its existing privacy filter removes UUIDs and addresses before truncation.
create function mighty_private.replay_public_name(p_user uuid,p_seat integer) returns text
language sql stable security invoker set search_path='' as $$
  select coalesce((select nullif(mighty_private.community_nickname(u.id),'플레이어')
    from auth.users u where u.id=p_user and u.deleted_at is null),'플레이어 '||(p_seat+1)::text)
$$;
revoke all on function mighty_private.replay_public_name(uuid,integer) from public,anon,authenticated,service_role;

-- Only the Edge Function may request source data, and only after it derives
-- identity from Auth. It always projects the history before returning a response.
create function mighty_private.replay_service(p_op text,p_user uuid,p_hand uuid,p_entry uuid,p_offset integer)
returns jsonb language plpgsql security definer set search_path='' as $$
declare answer jsonb; rec mighty_private.replay_entries%rowtype; h mighty_private.hands%rowtype; p record;
  pos integer:=greatest(0,coalesce(p_offset,0)); lim constant integer:=20;
begin
  if p_op='hall' then
    with eligible as (
      select e,rank() over(order by e.score desc) as place from mighty_private.replay_entries e
      join auth.users u on u.id=e.owner where e.hall and u.deleted_at is null and u.email_confirmed_at is not null
      order by e.score desc,e.finished_at,e.entry_id offset pos limit 21
    ), page as (
      select * from eligible order by (e).score desc,(e).finished_at,(e).entry_id limit 20
    )
    select jsonb_build_object('more',(select count(*)>20 from eligible),'rows',coalesce(jsonb_agg(
      mighty_private.replay_item(e)||jsonb_build_object('entryId',(e).entry_id,'place',place,
      'nickname',mighty_private.replay_public_name((e).owner,(e).seat))
      order by (e).score desc,(e).finished_at,(e).entry_id),'[]'::jsonb)) into answer from page;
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
      filter(where hall),'[]'::jsonb),'bookmarks',coalesce(jsonb_agg(item order by finished_at desc,hand_id)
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
    select e.* into rec from mighty_private.replay_entries e join auth.users u on u.id=e.owner
      where e.entry_id=p_entry and e.hall and u.deleted_at is null and u.email_confirmed_at is not null;
  elsif p_op='replay' then
    select * into rec from mighty_private.replay_entries where owner=p_user and hand_id=p_hand and (hall or bookmarked);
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
create function public.mighty_replay_vault(p_op text,p_user uuid,p_hand uuid,p_entry uuid,p_offset integer)
returns jsonb language sql security invoker set search_path=''
return mighty_private.replay_service(p_op,p_user,p_hand,p_entry,p_offset);
revoke all on function mighty_private.replay_service(text,uuid,uuid,uuid,integer),
  public.mighty_replay_vault(text,uuid,uuid,uuid,integer) from public,anon,authenticated,service_role;
grant execute on function mighty_private.replay_service(text,uuid,uuid,uuid,integer),
  public.mighty_replay_vault(text,uuid,uuid,uuid,integer) to service_role;

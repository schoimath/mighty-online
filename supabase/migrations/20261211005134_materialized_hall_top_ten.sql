-- Keep public hand standings independent of the account-owned replay library.
-- The hands lock makes the initial cutover and the settlement trigger atomic.
lock table mighty_private.hands in share row exclusive mode;

create table mighty_private.hall_ranked_hands (
  period date not null, -- -infinity = all time; other keys = Korean Monday
  hand_id uuid not null references mighty_private.hands(id),
  public_id uuid not null, seat smallint not null check (seat between 0 and 4),
  actual_score bigint not null, finished_at timestamptz not null, item jsonb not null,
  primary key(period,hand_id), unique(period,public_id)
);
create index hall_ranked_hand_ref on mighty_private.hall_ranked_hands(hand_id);
create table mighty_private.hall_ranked_winners (
  period date not null, hand_id uuid not null, seat smallint not null check (seat between 0 and 4),
  nickname text not null, is_ai boolean not null, is_top boolean not null, named_member boolean not null,
  owner uuid references auth.users(id) on delete set null,
  primary key(period,hand_id,seat), foreign key(period,hand_id)
    references mighty_private.hall_ranked_hands(period,hand_id) on delete cascade
);
create index hall_ranked_member_ref on mighty_private.hall_ranked_winners(owner) where owner is not null;
-- A member can withdraw while another member is still finishing the same hand.
-- Keep only the seat number for those unfinished games, never a login or email.
create table mighty_private.hall_pending_departures (
  hand_id uuid not null references mighty_private.hands(id) on delete cascade,
  seat smallint not null check(seat between 0 and 4), primary key(hand_id,seat)
);
alter table mighty_private.hall_ranked_hands enable row level security;
alter table mighty_private.hall_ranked_winners enable row level security;
alter table mighty_private.hall_pending_departures enable row level security;
revoke all on mighty_private.hall_ranked_hands,mighty_private.hall_ranked_winners,mighty_private.hall_pending_departures from public,anon,authenticated,service_role;

create function mighty_private.hall_member_departure() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if tg_op='UPDATE' and (new.deleted_at is null or old.deleted_at is not null) then return new; end if;
  if tg_op='DELETE' and old.deleted_at is not null then return old; end if;
  -- The FK covers hard deletion; cover soft deletion and in-flight hands too.
  update mighty_private.hall_ranked_winners set owner=null where owner=old.id;
  insert into mighty_private.hall_pending_departures(hand_id,seat)
    select h.id,(array_position(h.seats,old.id)-1)::smallint from mighty_private.hands h
    where not h.settled and old.id=any(h.seats) on conflict do nothing;
  if tg_op='DELETE' then return old; else return new; end if;
end $$;
create trigger mighty_hall_member_delete before delete on auth.users for each row execute function mighty_private.hall_member_departure();
create trigger mighty_hall_member_soft_delete after update of deleted_at on auth.users for each row
  when (old.deleted_at is null and new.deleted_at is not null) execute function mighty_private.hall_member_departure();
revoke all on function mighty_private.hall_member_departure() from public,anon,authenticated,service_role;

create function mighty_private.hall_consider(h mighty_private.hands, e mighty_private.replay_entries, keys date[]) returns void
language plpgsql security invoker set search_path='' as $$
declare k date; cut mighty_private.hall_ranked_hands%rowtype; team jsonb; item jsonb;
  r jsonb:=h.state#>'{round,result}'; s integer; ix integer; uid uuid; active_id uuid;
  ai boolean; named boolean; nick text; fallback text;
begin
  -- All settlement writers take the same short transaction lock. A second
  -- concurrent finisher compares against the first committed winner.
  perform pg_advisory_xact_lock(507321,21604);
  foreach k in array keys loop
    if exists(select 1 from mighty_private.hall_ranked_hands where period=k and hand_id=h.id) then continue; end if;
    select * into cut from mighty_private.hall_ranked_hands where period=k
      order by actual_score desc,finished_at,hand_id offset 9 limit 1;
    if found then
      if e.score<cut.actual_score or (e.score=cut.actual_score and
        (e.finished_at,h.id)>=(cut.finished_at,cut.hand_id)) then continue; end if;
      delete from mighty_private.hall_ranked_hands where period=k and hand_id=cut.hand_id;
    end if;
    if team is null then
      team:=mighty_private.replay_winner_team(h,e.score);
      item:=(mighty_private.replay_item(e)-'role') || jsonb_build_object('entryId',mighty_private.replay_hall_id(h.id),
        'misdealDoubles',coalesce((r->>'misdealDoubles')::integer,0));
    end if;
    insert into mighty_private.hall_ranked_hands values(k,h.id,mighty_private.replay_hall_id(h.id),e.seat,e.score,e.finished_at,item);
    ix:=0;
    for s in 0..4 loop
      if (r->>'won')::boolean is distinct from (s=(r->>'declarer')::int or coalesce(s=(r->>'friend')::int,false)) then continue; end if;
      uid:=h.seats[s+1];
      ai:=coalesce((team->'winnerIsAi'->>ix)::boolean,false);
      select u.id into active_id from auth.users u where u.id=uid and u.deleted_at is null for share;
      named:=active_id is not null or (uid is not null and exists(select 1 from mighty_private.hall_pending_departures d where (d.hand_id,d.seat)=(h.id,s)));
      fallback:=case when ai then 'AI ' else '플레이어 ' end||(s+1)::text;
      nick:=case when ai then team->'winners'->>ix when named then h.state->'names'->>s else fallback end;
      nick:=btrim(nick);
      if nick is null or nick='' or nick ~* '[@[:cntrl:]]|[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}' then nick:=fallback; end if;
      insert into mighty_private.hall_ranked_winners values(k,h.id,s,left(nick,case when ai then 32 else 20 end),ai,
        coalesce((team->'winnerIsTopScorer'->>ix)::boolean,false),named,active_id);
      ix:=ix+1;
    end loop;
  end loop;
end $$;
revoke all on function mighty_private.hall_consider(mighty_private.hands,mighty_private.replay_entries,date[]) from public,anon,authenticated,service_role;

-- Preserve the exact two published cutoffs, including ties and hand-level deduplication.
do $$
declare e mighty_private.replay_entries%rowtype; h mighty_private.hands%rowtype;
  monday date:=date_trunc('week',now() at time zone 'Asia/Seoul')::date;
begin
  for e in select * from mighty_private.replay_global_top() loop
    select * into strict h from mighty_private.hands where id=e.hand_id;
    perform mighty_private.hall_consider(h,e,array['-infinity'::date]);
  end loop;
  for e in select * from mighty_private.replay_weekly_top(monday::timestamp) loop
    select * into strict h from mighty_private.hands where id=e.hand_id;
    perform mighty_private.hall_consider(h,e,array[monday]);
  end loop;
end $$;

create or replace function mighty_private.finish_replay_entries() returns trigger
language plpgsql security definer set search_path='' as $$
declare best mighty_private.replay_entries%rowtype;
begin
  with saved as (
    insert into mighty_private.replay_entries(owner,hand_id,seat,finished_at,score,settled_score,summary,hall)
      select owner,hand_id,seat,finished_at,score,settled_score,summary,true
      from mighty_private.replay_candidates(new) where eligible and score>0
      on conflict(owner,hand_id) do update set hall=true,score=excluded.score,settled_score=excluded.settled_score
      returning *
  ) select * into best from saved order by score desc,finished_at,seat limit 1;
  if found then
    perform mighty_private.hall_consider(new,best,array['-infinity'::date,date_trunc('week',best.finished_at at time zone 'Asia/Seoul')::date]);
  end if;
  delete from mighty_private.hall_pending_departures where hand_id=new.id;
  return null;
end $$;

create function mighty_private.hall_display_name(w mighty_private.hall_ranked_winners) returns text
language sql immutable strict security invoker set search_path='' as $$
  select w.nickname||case when w.named_member and w.owner is null then ' (탈퇴한 플레이어)' else '' end
$$;
create function mighty_private.hall_saved_page(k date,p_offset integer) returns jsonb
language sql stable security invoker set search_path='' as $$
  with ranked as (
    select h.*,rank() over(order by h.actual_score desc) as place
    from mighty_private.hall_ranked_hands h where h.period=k
    order by h.actual_score desc,h.finished_at,h.hand_id offset greatest(0,coalesce(p_offset,0))
  )
  select jsonb_build_object('more',false,'rows',coalesce(jsonb_agg(
    h.item||jsonb_build_object('place',h.place,'winners',team.names,'winnerIsAi',team.ai,'winnerIsTopScorer',team.tops)
    order by h.actual_score desc,h.finished_at,h.hand_id),'[]'::jsonb))
  from ranked h cross join lateral (
    select jsonb_agg(mighty_private.hall_display_name(w) order by w.seat) as names,
      jsonb_agg(w.is_ai order by w.seat) as ai,jsonb_agg(w.is_top order by w.seat) as tops
    from mighty_private.hall_ranked_winners w where (w.period,w.hand_id)=(h.period,h.hand_id)
  ) team
$$;
revoke all on function mighty_private.hall_display_name(mighty_private.hall_ranked_winners),mighty_private.hall_saved_page(date,integer) from public,anon,authenticated,service_role;
create or replace function mighty_private.replay_hall_page(p_offset integer) returns jsonb
language sql stable security definer set search_path='' as $$ select mighty_private.hall_saved_page('-infinity'::date,p_offset) $$;
create or replace function mighty_private.replay_weekly_page(p_offset integer) returns jsonb
language sql stable security definer set search_path='' as $$ select mighty_private.hall_saved_page(date_trunc('week',now() at time zone 'Asia/Seoul')::date,p_offset) $$;

create or replace function mighty_private.replay_service(p_op text,p_user uuid,p_hand uuid,p_entry uuid,p_offset integer)
returns jsonb language plpgsql security definer set search_path='' as $$
declare answer jsonb; rec mighty_private.replay_entries%rowtype; h mighty_private.hands%rowtype; p record;
  found_period date; pos integer:=greatest(0,coalesce(p_offset,0)); lim constant integer:=20;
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
    select b.hand_id,b.seat,b.finished_at,b.period into rec.hand_id,rec.seat,rec.finished_at,found_period
    from mighty_private.hall_ranked_hands b
    where b.period in ('-infinity'::date,date_trunc('week',now() at time zone 'Asia/Seoul')::date)
      and (b.public_id=p_entry or b.hand_id=(
        select old.hand_id from mighty_private.replay_entries old join auth.users u on u.id=old.owner
        where old.entry_id=p_entry and old.hall and u.deleted_at is null and u.email_confirmed_at is not null))
    order by b.period limit 1;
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
    'winnerNames',(select jsonb_agg(case when w.seat is not null and not w.is_ai then mighty_private.hall_display_name(w) end order by s.i)
      from generate_series(0,4) s(i) left join mighty_private.hall_ranked_winners w on
        (w.period,w.hand_id,w.seat)=(found_period,h.id,s.i)),
    'seat',rec.seat,'finishedAt',rec.finished_at,'handId',h.id);
end; $$;

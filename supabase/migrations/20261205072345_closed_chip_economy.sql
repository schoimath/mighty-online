-- A transaction either installs the full closed economy or leaves the previous
-- economy untouched. Abort and retry on a busy installation, never skip a seat.
set local lock_timeout='8s';
lock table auth.users,mighty_private.hands,mighty_private.wallets,
  mighty_private.virtual_leaderboard_profiles,mighty_private.chip_entries,mighty_private.ranked_ai_entries
  in share row exclusive mode;

-- The shared, unranked AI is one internal account. Its balance is the sum of
-- its immutable postings (including a single opening credit). A negative
-- balance is allowed: it does not enter a room, take a seat, or get recovery.
-- Append-only postings avoid a shared lock in otherwise independent games.
create table mighty_private.shared_ai_entries (
  id bigint generated always as identity primary key,
  kind text not null, source_key text not null, delta numeric not null check(delta=trunc(delta)),
  booked_at timestamptz not null default now(), unique(kind,source_key)
);
create table mighty_private.ranked_ai_opening_adjustments (
  bot_no smallint primary key, balance_before bigint not null,delta numeric not null,
  balance_after bigint not null,booked_at timestamptz not null default now(),
  check(balance_before::numeric+delta=balance_after)
);
alter table mighty_private.shared_ai_entries enable row level security;
alter table mighty_private.ranked_ai_opening_adjustments enable row level security;
revoke all on mighty_private.shared_ai_entries,mighty_private.ranked_ai_opening_adjustments,
  mighty_private.shared_ai_entries_id_seq from public,anon,authenticated,service_role;

-- A deleted account's original wallet is retained for ledger history and
-- late settlement. Membership in the economy follows its verified Auth state.
alter table mighty_private.wallets add column economy_counted boolean not null default false;
update mighty_private.wallets w set economy_counted=true from auth.users u where u.id=w.user_id
  and u.deleted_at is null and u.email_confirmed_at is not null and coalesce(u.email,'')<>'';

create function mighty_private.chip_economy_status()
returns table(human_count bigint,human_balance numeric,ranked_ai_count bigint,ranked_ai_balance numeric,
  shared_ai_count integer,shared_ai_balance numeric,account_count bigint,actual_total numeric,expected_total numeric,difference numeric)
language sql stable security invoker set search_path='' as $$
  -- Independently count verified people from Auth instead of trusting the
  -- membership flag that serializes membership changes with wallet operations.
  with h as (select count(*) n,coalesce(sum(w.balance),0) b from mighty_private.wallets w join auth.users u on u.id=w.user_id
    where u.deleted_at is null and u.email_confirmed_at is not null and coalesce(u.email,'')<>''),
  a as (select count(*) n,coalesce(sum(balance),0) b from mighty_private.virtual_leaderboard_profiles where bot_no is not null),
  s as (select coalesce(sum(delta),0) b from mighty_private.shared_ai_entries)
  select h.n,h.b,a.n,a.b,1,s.b,h.n+a.n+1,h.b+a.b+s.b,1000::numeric*(h.n+a.n+1),
    h.b+a.b+s.b-1000::numeric*(h.n+a.n+1) from h,a,s
$$;

create function mighty_private.initialize_chip_economy() returns boolean
language plpgsql security invoker set search_path='' as $$
declare gap numeric; n integer; base numeric; rem integer; p record; adjustment numeric; new_balance bigint;
begin
  insert into mighty_private.shared_ai_entries(kind,source_key,delta) values('opening','shared-ai',1000)
    on conflict(kind,source_key) do nothing;
  if not found then return false; end if;
  -- Reconstruct the missing seats from five-seat zero-sum settlement. A human
  -- replaced by AI already has a settlement against their original account.
  insert into mighty_private.shared_ai_entries(kind,source_key,delta)
    select 'prior_unranked_settlement','baseline',-coalesce(sum(amount),0) from (
      select sum(delta) amount from mighty_private.chip_entries where kind='settlement'
      union all select sum(delta) from mighty_private.ranked_ai_entries where kind='settlement') s;
  insert into mighty_private.shared_ai_entries(kind,source_key,delta)
    select 'prior_member_'||kind,'baseline',-sum(delta) from mighty_private.chip_entries
    where kind not in('settlement','welcome') group by kind;
  insert into mighty_private.shared_ai_entries(kind,source_key,delta)
    select 'prior_ai_recovery','baseline',-coalesce(sum(delta),0) from mighty_private.ranked_ai_entries where kind='recovery';
  insert into mighty_private.shared_ai_entries(kind,source_key,delta)
    select 'prior_retired_members','baseline',coalesce(sum(balance::numeric-1000),0)
    from mighty_private.wallets where not economy_counted;
  select -difference,ranked_ai_count into gap,n from mighty_private.chip_economy_status();
  if n=0 and gap<>0 then raise exception '랭킹 AI의 초기 조정이 불가능합니다.'; end if;
  if n<>0 then
    base:=trunc(gap/n); rem:=abs(mod(gap,n))::integer;
    for p in select bot_no,balance,row_number() over(order by balance desc,bot_no) as pos
        from mighty_private.virtual_leaderboard_profiles where bot_no is not null order by balance desc,bot_no loop
      adjustment:=base+case when gap>0 and p.pos<=rem then 1 when gap<0 and p.pos>n-rem then -1 else 0 end;
      new_balance:=(p.balance::numeric+adjustment)::bigint;
      insert into mighty_private.ranked_ai_opening_adjustments(bot_no,balance_before,delta,balance_after)
        values(p.bot_no,p.balance,adjustment,new_balance);
      if adjustment<>0 then
        update mighty_private.virtual_leaderboard_profiles set balance=new_balance,
          recover_on=case when new_balance<=0 then coalesce(recover_on,(now() at time zone 'Asia/Seoul')::date+1) end
          where bot_no=p.bot_no;
      end if;
    end loop;
  end if;
  if (select difference from mighty_private.chip_economy_status())<>0 then raise exception '칩 최초 총량 불일치'; end if;
  return true;
end; $$;
select mighty_private.initialize_chip_economy();

create function mighty_private.economy_new_wallet() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
  new.economy_counted:=exists(select 1 from auth.users u where u.id=new.user_id and u.deleted_at is null
    and u.email_confirmed_at is not null and coalesce(u.email,'')<>'');
  return new;
end; $$;
create trigger economy_new_wallet before insert on mighty_private.wallets for each row execute function mighty_private.economy_new_wallet();

create function mighty_private.economy_auth_membership() returns trigger
language plpgsql security definer set search_path='' as $$
declare u uuid; counted boolean:=false;
begin
  if tg_op='DELETE' then u:=old.id;
  else u:=new.id; counted:=new.deleted_at is null and new.email_confirmed_at is not null and coalesce(new.email,'')<>''; end if;
  update mighty_private.wallets set economy_counted=counted where user_id=u and economy_counted<>counted;
  return null;
end; $$;
create trigger z_economy_auth_membership after insert or delete or update of deleted_at,email,email_confirmed_at
  on auth.users for each row execute function mighty_private.economy_auth_membership();

create function mighty_private.economy_membership_posting() returns trigger
language plpgsql security invoker set search_path='' as $$
declare was boolean:=false; is_now boolean:=false; previous numeric:=0; current_chips numeric:=0; uid text;
begin
  if tg_table_name='wallets' then
    if tg_op<>'INSERT' then was:=old.economy_counted; previous:=old.balance; uid:=old.user_id::text; end if;
    if tg_op<>'DELETE' then is_now:=new.economy_counted; current_chips:=new.balance; uid:=new.user_id::text; end if;
  else
    if tg_op<>'INSERT' then was:=old.bot_no is not null; previous:=old.balance; uid:=old.bot_no::text; end if;
    if tg_op<>'DELETE' then is_now:=new.bot_no is not null; current_chips:=new.balance; uid:=coalesce(new.bot_no::text,uid); end if;
  end if;
  if was is distinct from is_now then
    insert into mighty_private.shared_ai_entries(kind,source_key,delta) values(
      tg_table_name||case when is_now then '_join' else '_leave' end, uid||'/'||gen_random_uuid()::text,
      case when is_now then 1000-current_chips else previous-1000 end);
  end if;
  return null;
end; $$;
create trigger economy_wallet_membership after insert or delete or update of economy_counted on mighty_private.wallets
  for each row execute function mighty_private.economy_membership_posting();
create trigger economy_roster_membership after insert or delete or update of bot_no on mighty_private.virtual_leaderboard_profiles
  for each row execute function mighty_private.economy_membership_posting();

-- The actual wallet mutation and its ledger entry already share a transaction.
-- ID-based source keys and the existing unique request IDs make retries safe.
create function mighty_private.economy_ledger_posting() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
  if new.kind in ('settlement','welcome') then return null; end if;
  if tg_table_name='chip_entries' then
    if not exists(select 1 from mighty_private.wallets where user_id=new.user_id and economy_counted) then return null; end if;
    insert into mighty_private.shared_ai_entries(kind,source_key,delta)
      values('member_'||new.kind,new.id::text,-new.delta::numeric);
  else
    insert into mighty_private.shared_ai_entries(kind,source_key,delta)
      values('ai_'||new.kind,new.id::text,-new.delta::numeric);
  end if;
  return null;
end; $$;
create trigger economy_member_ledger after insert on mighty_private.chip_entries for each row execute function mighty_private.economy_ledger_posting();
create trigger economy_ai_ledger after insert on mighty_private.ranked_ai_entries for each row execute function mighty_private.economy_ledger_posting();

-- One entry per game includes all unranked seats. With a retired participant
-- the original wallet still settles and the shared AI covers its excluded stake.
create function mighty_private.economy_hand_posting() returns trigger
language plpgsql security invoker set search_path='' as $$
declare amount numeric;
begin
  select -coalesce(sum(a),0) into amount from (
    select sum(e.delta) a from mighty_private.chip_entries e join mighty_private.wallets w on w.user_id=e.user_id
      where e.hand_id=new.id and e.kind='settlement' and w.economy_counted
    union all select sum(e.delta) from mighty_private.ranked_ai_entries e where e.hand_id=new.id and e.kind='settlement') s;
  insert into mighty_private.shared_ai_entries(kind,source_key,delta) values('settlement',new.id::text,amount);
  return null;
end; $$;
create trigger economy_hand_settlement after update of settled on mighty_private.hands for each row when(new.settled and not old.settled)
  execute function mighty_private.economy_hand_posting();
-- mighty_hand_chip_history and the ranked_ai_entries (hand_id,seat) unique
-- index already cover both settlement lookups.

revoke all on function mighty_private.chip_economy_status(),mighty_private.initialize_chip_economy(),
  mighty_private.economy_new_wallet(),mighty_private.economy_auth_membership(),mighty_private.economy_membership_posting(),
  mighty_private.economy_ledger_posting(),mighty_private.economy_hand_posting() from public,anon,authenticated,service_role;

-- Cash supply is counted from grants, retirements and explicit issuance. Moving
-- existing chips between wallets never creates an issuance entry.
set local lock_timeout='8s';
lock table auth.users,mighty_private.wallets,mighty_private.virtual_leaderboard_profiles,
  mighty_private.chip_entries,mighty_private.shared_ai_entries in share row exclusive mode;

create table mighty_private.chip_issuance (
  origin text not null check(origin in ('opening','membership','extra')),
  source_key text not null, delta numeric not null check(delta=trunc(delta) and delta<>0),
  reason text not null, booked_at timestamptz not null default now(),
  primary key(origin,source_key)
);
alter table mighty_private.chip_issuance enable row level security;
revoke all on mighty_private.chip_issuance from public,anon,authenticated,service_role;

-- Recover documented opening amounts from the welcome grants and the original
-- 20261127102632 seed, never from today's balances. Before lifecycle tracking,
-- a retired welcome grant is recorded at the cutover as a retired endowment.
insert into mighty_private.chip_issuance(origin,source_key,delta,reason,booked_at)
  select 'opening','welcome/'||id,delta,'기존 회원 가입 지급',booked_at
  from mighty_private.chip_entries where kind='welcome' and delta<>0;
insert into mighty_private.chip_issuance(origin,source_key,delta,reason)
  select 'opening','retired/'||e.id,-e.delta,'기존 비활성 계정의 발행분 회수'
  from mighty_private.chip_entries e left join mighty_private.wallets w on w.user_id=e.user_id
  where e.kind='welcome' and e.delta<>0 and not coalesce(w.economy_counted,false);
insert into mighty_private.chip_issuance(origin,source_key,delta,reason)
  select 'opening','original-ai/'||n,amount,'기존 랭킹 AI 최초 발행'
  from unnest(array[1248,1183,1157,1136,1115,1096,1078,1062,1048,1035,1024,1013,1005,1000,992,982,970,951,927,886])
    with ordinality as original(amount,n);
insert into mighty_private.chip_issuance(origin,source_key,delta,reason)
  select 'opening','ai-correction/'||bot_no,delta,'기존 랭킹 AI 초기 금액 보정'
  from mighty_private.ranked_ai_opening_adjustments where delta<>0;
insert into mighty_private.chip_issuance(origin,source_key,delta,reason)
  values('opening','shared-ai',1000,'공동 AI 계정 최초 발행');
-- Human membership is incorporated in the welcome/retired cutover above.
-- Preserve AI membership changes after its opening adjustment was calculated.
insert into mighty_private.chip_issuance(origin,source_key,delta,reason,booked_at)
  select 'membership',id::text,case kind when 'virtual_leaderboard_profiles_join' then 1000 else -1000 end,
    kind,booked_at from mighty_private.shared_ai_entries
  where kind in ('virtual_leaderboard_profiles_join','virtual_leaderboard_profiles_leave');

create function mighty_private.track_chip_endowment() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  insert into mighty_private.chip_issuance(origin,source_key,delta,reason)
    values('membership',new.id::text,case when new.kind in ('wallets_join','virtual_leaderboard_profiles_join')
      then 1000 else -1000 end,new.kind);
  return null;
end; $$;
create trigger record_chip_endowment after insert on mighty_private.shared_ai_entries for each row
  when (new.kind in ('wallets_join','wallets_leave','virtual_leaderboard_profiles_join','virtual_leaderboard_profiles_leave'))
  execute function mighty_private.track_chip_endowment();

-- Operator-only. A board that mints chips credits the pool first, then pays
-- the player through a balanced transfer. Retries use the same event UUID.
create function mighty_private.post_chip_issuance(p_request_id uuid,p_delta bigint,p_reason text) returns void
language plpgsql security invoker set search_path='' as $$
declare normalized text:=btrim(p_reason); saved mighty_private.chip_issuance%rowtype;
begin
  if p_request_id is null or p_delta is null or p_delta=0 or normalized is null or char_length(normalized) not between 1 and 240 then
    raise exception '발행·소각에는 요청 번호, 0이 아닌 정수 금액, 사유가 필요합니다.' using errcode='22023';
  end if;
  insert into mighty_private.chip_issuance(origin,source_key,delta,reason)
    values('extra',p_request_id::text,p_delta,normalized) on conflict(origin,source_key) do nothing;
  if not found then
    select * into strict saved from mighty_private.chip_issuance where origin='extra' and source_key=p_request_id::text;
    if saved.delta<>p_delta or saved.reason<>normalized then
      raise exception '발행 요청 번호가 다른 내용으로 사용되었습니다.' using errcode='22023';
    end if;
    return;
  end if;
  insert into mighty_private.shared_ai_entries(kind,source_key,delta) values('explicit_issuance',p_request_id::text,p_delta);
end; $$;

create function mighty_private.chip_issuance_status() returns jsonb
language sql stable security invoker set search_path='' as $$
  with amounts as (
    select coalesce(sum(delta) filter(where delta>0),0) minted,
      coalesce(-sum(delta) filter(where delta<0),0) burned,
      coalesce(sum(delta),0) net,coalesce(sum(delta) filter(where origin='extra'),0) extra
    from mighty_private.chip_issuance
  ) select jsonb_build_object('humanAccounts',human_count::text,'rankedAiAccounts',ranked_ai_count::text,
    'humanBalance',human_balance::text,'rankedAiBalance',ranked_ai_balance::text,'poolBalance',shared_ai_balance::text,
    'accountCount',account_count::text,'targetByAccounts',expected_total::text,'totalBalance',actual_total::text,
    'grossIssued',minted::text,'grossBurned',burned::text,'netIssued',net::text,'extraNetIssued',extra::text,
    'difference',(actual_total-net)::text,'baselineDifference',(actual_total-expected_total-extra)::text)
  from mighty_private.chip_economy_status(),amounts
$$;
revoke all on function mighty_private.track_chip_endowment(),mighty_private.post_chip_issuance(uuid,bigint,text),
  mighty_private.chip_issuance_status() from public,anon,authenticated,service_role;

do $$ declare audit jsonb:=mighty_private.chip_issuance_status(); begin
  if (audit->>'difference')::numeric<>0 or (audit->>'baselineDifference')::numeric<>0 then
    raise exception '최초 발행 원장과 지갑의 총량이 맞지 않습니다.';
  end if;
end; $$;

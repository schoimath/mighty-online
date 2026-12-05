-- Human accounts live in Auth. Ranked AI players use separate private profiles.
-- Run only on new names so older accounts can sign in, recover, and finish games.
alter table mighty_private.chip_entries drop constraint chip_entries_kind_check,
  add constraint chip_entries_kind_check check(kind in ('welcome','recovery','settlement','admin_adjustment','nickname_change')),
  add constraint nickname_change_amount check(kind<>'nickname_change' or delta=-100);
create table mighty_private.nickname_changes(
  owner uuid not null references mighty_private.wallets(user_id), request_id uuid not null,
  nickname text not null, applied boolean not null default false,
  entry_id bigint unique references mighty_private.chip_entries(id),
  primary key(owner,request_id)
);
create unique index mighty_nickname_pending on mighty_private.nickname_changes(owner) where not applied;
alter table mighty_private.nickname_changes enable row level security;
revoke all on mighty_private.nickname_changes from public,anon,authenticated,service_role;

create function mighty_private.guard_ai_nickname() returns trigger
language plpgsql security definer set search_path='' as $$
declare
  nick jsonb := new.raw_user_meta_data->'nickname';
  visible text;
begin
  if tg_op='UPDATE' then
    if nick is not distinct from (old.raw_user_meta_data->'nickname') or new.deleted_at is not null then return new; end if;
    -- No committed pending row ever exists. Only the paid RPC can authorize its own
    -- metadata edit, including when called concurrently with an Auth profile update.
    update mighty_private.nickname_changes set applied=true
      where owner=new.id and not applied and nickname=new.raw_user_meta_data->>'nickname';
    if not found then raise exception using errcode='42501',message='change the nickname in the game account page'; end if;
  end if;
  if nick is null or nick='null'::jsonb then return new; end if;
  if jsonb_typeof(nick)<>'string' then
    raise exception using errcode='23514',message='nickname must be text';
  end if;
  visible := regexp_replace(pg_catalog.normalize(new.raw_user_meta_data->>'nickname','NFKC') collate "C",
    U&'[\00AD\034F\061C\180E\200B-\200F\202A-\202E\2060-\206F\FE00-\FE0F\FEFF]', '', 'g');
  if visible collate "C" ~ U&'^[\0009-\000D\0020\00A0\1680\2000-\200A\2028\2029\202F\205F\3000]*[Aa][Ii]' then
    raise exception using errcode='23514',message='nickname prefix AI is reserved';
  end if;
  return new;
end;
$$;
revoke all on function mighty_private.guard_ai_nickname() from public,anon,authenticated,service_role;
create trigger mighty_guard_ai_nickname before insert or update of raw_user_meta_data on auth.users
  for each row execute function mighty_private.guard_ai_nickname();

create function public.mighty_change_nickname(p_nickname text,p_expected_nickname text,p_request_id uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  actor uuid := auth.uid();
  spaces constant text := E' \t\n\r\f' || chr(11) || U&'\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF';
  target text := btrim(p_nickname,spaces);
  previous text; saved text; chips bigint; entry bigint;
begin
  if target is null or char_length(target) not between 1 and 16 or p_request_id is null then
    raise exception using errcode='22023',message='invalid_nickname'; end if;
  if char_length(target)+char_length(regexp_replace(target collate "C",U&'[^\+010000-\+10FFFF]','','g')) > 16 then
    raise exception using errcode='22023',message='invalid_nickname'; end if;
  select case when jsonb_typeof(raw_user_meta_data->'nickname')='string'
              then coalesce(nullif(left(btrim(raw_user_meta_data->>'nickname',spaces),16),''),'플레이어') else '플레이어' end
    into previous from auth.users where id=actor and deleted_at is null and email_confirmed_at is not null
    and coalesce(email,'')<>'' for update;
  if not found then raise exception using errcode='42501',message='verified_account_required'; end if;
  select balance into strict chips from mighty_private.wallets where user_id=actor for update;
  select nickname into saved from mighty_private.nickname_changes where owner=actor and request_id=p_request_id;
  if found then
    if saved<>target then raise exception using errcode='22023',message='nickname_request_reused'; end if;
    return jsonb_build_object('nickname',previous,'balance',chips);
  end if;
  if previous is distinct from p_expected_nickname then raise exception using errcode='40001',message='nickname_changed'; end if;
  if previous=target then raise exception using errcode='22023',message='same_nickname'; end if;
  perform mighty_private.recover(actor);
  insert into mighty_private.nickname_changes(owner,request_id,nickname) values(actor,p_request_id,target);
  -- Runs the same prefix validation as signup. Every failure rolls back the receipt and charge.
  update auth.users set raw_user_meta_data=coalesce(raw_user_meta_data,'{}')||jsonb_build_object('nickname',target),
    updated_at=now() where id=actor;
  update mighty_private.wallets set balance=balance-100,
    recover_on=case when balance=100 then (now() at time zone 'Asia/Seoul')::date+1 end
    where user_id=actor and balance>=100 returning balance into chips;
  if not found then raise exception using errcode='22023',message='insufficient_chips'; end if;
  insert into mighty_private.chip_entries(user_id,kind,delta,balance_after)
    values(actor,'nickname_change',-100,chips) returning id into entry;
  update mighty_private.nickname_changes set entry_id=entry where owner=actor and request_id=p_request_id;
  return jsonb_build_object('nickname',target,'balance',chips);
end; $$;
revoke all on function public.mighty_change_nickname(text,text,uuid) from public,anon,authenticated,service_role;
grant execute on function public.mighty_change_nickname(text,text,uuid) to authenticated;

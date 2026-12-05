-- Keep a shared table and its game links when the original host deletes their login.
-- Its wallet is already retained independently of Auth for delayed settlement.
alter table mighty_private.chat_rooms drop constraint chat_rooms_owner_id_fkey,
  add constraint chat_rooms_owner_wallet_fkey foreign key(owner_id) references mighty_private.wallets(user_id);
alter table mighty_private.chat_hand_links drop constraint chat_hand_links_host_id_fkey,
  add constraint chat_hand_links_host_wallet_fkey foreign key(host_id) references mighty_private.wallets(user_id);

-- A withdrawn author's post is a tombstone so other authors keep their replies.
alter table mighty_private.community_posts alter column owner_id drop not null,
  drop constraint community_posts_owner_id_fkey,
  add constraint community_posts_owner_id_fkey foreign key(owner_id) references auth.users(id) on delete set null,
  add constraint community_post_anonymous_tombstone check(owner_id is not null or deleted);

create function mighty_private.withdraw_login_cleanup() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  update mighty_private.community_posts set owner_id=null,deleted=true,nickname='탈퇴 회원',
    title='삭제된 게시글',body='작성자가 삭제한 글입니다.',revision=revision+1 where owner_id=old.id;
  -- Own comments, support threads, installations, replay references and Auth
  -- sessions/identities are removed by their existing Auth foreign keys.
  delete from mighty_private.approvals where user_id=old.id;
  delete from mighty_private.nickname_changes where owner=old.id;
  delete from mighty_private.login_events where user_id=old.id;
  delete from mighty_private.mail_delivery where
    (old.email is not null and lower(btrim(old.email))=recipient)
    or (kind='announcement' and exists(select 1 from mighty_private.announcement_targets t
        where t.announcement_id=source_id and t.member_id=old.id and t.email_digest=sha256(convert_to(recipient,'UTF8'))));
  delete from mighty_private.announcement_targets where member_id=old.id;
  -- On the next poll the normal lobby state machine removes each expired seat
  -- and reservation, queues any AI takeover and elects a new host. Bump the
  -- revision so a delayed write cannot undo the expiry.
  update mighty_private.public_lobbies l set state=jsonb_set(l.state,'{members}',(
      select jsonb_object_agg(m.key,case when m.value->>'accountId'=old.id::text then
        m.value||'{"seenAt":0}'::jsonb else m.value end) from jsonb_each(l.state->'members') m)),
      revision=l.revision+1
    where jsonb_typeof(l.state->'members')='object' and exists(
      select 1 from jsonb_each(l.state->'members') m where m.value->>'accountId'=old.id::text);
  update mighty_private.chat_rooms r set successors=(
      select coalesce(jsonb_agg(m.value order by m.pos),'[]'::jsonb) from jsonb_array_elements(r.successors)
        with ordinality m(value,pos) where m.value->>'accountId' is distinct from old.id::text)
    where r.successors @> jsonb_build_array(jsonb_build_object('accountId',old.id::text));
  -- Private-room guest successors prove their own capabilities. The former
  -- controller can no longer extend the lease with a cached JWT and key.
  update mighty_private.chat_rooms r set lease_until=clock_timestamp(),
    controller_digest=sha256(convert_to(gen_random_uuid()::text,'UTF8'))
    where r.controller_id=old.id and not exists(select 1 from mighty_private.public_lobbies l where l.room_id=r.id);
  return old;
end; $$;
revoke all on function mighty_private.withdraw_login_cleanup() from public,anon,authenticated,service_role;
create trigger mighty_withdraw_login before delete on auth.users for each row execute function mighty_private.withdraw_login_cleanup();

-- A request that passed Auth just before withdrawal must not start a new
-- game afterwards. Start and membership changes serialize on the wallet lock.
create function mighty_private.withdraw_check_hand() returns trigger
language plpgsql security definer set search_path='' as $$
declare actor uuid; included boolean;
begin
  for actor in select distinct v from unnest(array_append(new.seats,new.host_id)) v where v is not null order by v loop
    select w.economy_counted into included from mighty_private.wallets w where w.user_id=actor for share;
    if included is distinct from true then raise exception '탈퇴한 계정은 새 대국에 참가할 수 없습니다.' using errcode='42501'; end if;
  end loop;
  return new;
end; $$;
revoke all on function mighty_private.withdraw_check_hand() from public,anon,authenticated,service_role;
create trigger mighty_withdraw_hand_gate before insert on mighty_private.hands for each row execute function mighty_private.withdraw_check_hand();

-- Some old personal replays contain names copied at the start of the hand.
-- Mask former members on read without editing the immutable match record.
create function mighty_private.withdraw_personal_replay(p_user uuid,p_hand uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare rec jsonb:=mighty_private.replay_service('replay',p_user,p_hand,null,0); names jsonb;
begin
  if jsonb_typeof(rec->'names') is distinct from 'array' then return rec; end if;
  select jsonb_agg(case when s.uid is not null and (u.id is null or u.deleted_at is not null) then to_jsonb('탈퇴 회원'::text)
    else rec->'names'->((s.i-1)::int) end order by s.i) into names
    from mighty_private.hands h cross join lateral unnest(h.seats) with ordinality s(uid,i)
    left join auth.users u on u.id=s.uid where h.id=p_hand;
  return jsonb_set(rec,'{names}',names);
end; $$;
revoke all on function mighty_private.withdraw_personal_replay(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function mighty_private.withdraw_personal_replay(uuid,uuid) to service_role;
create or replace function public.mighty_replay_vault(p_op text,p_user uuid,p_hand uuid,p_entry uuid,p_offset integer)
returns jsonb language sql security invoker set search_path=''
return case when p_op='hall' then mighty_private.replay_hall_page(p_offset)
  when p_op='replay' then mighty_private.withdraw_personal_replay(p_user,p_hand)
  else mighty_private.replay_service(p_op,p_user,p_hand,p_entry,p_offset) end;

-- Deployment interlock for the account service. It may not delete an Auth
-- user against the old cascading room schema or without retirement accounting.
create function public.mighty_withdrawal_ready() returns boolean language sql stable security invoker set search_path='' as $$
  select count(*)=3 from pg_catalog.pg_trigger t join pg_catalog.pg_class c on c.oid=t.tgrelid
    join pg_catalog.pg_namespace n on n.oid=c.relnamespace
    where (n.nspname,c.relname,t.tgname) in (('auth','users','mighty_withdraw_login'),
      ('auth','users','z_economy_auth_membership'),('mighty_private','hands','mighty_withdraw_hand_gate'))
    and t.tgenabled in ('O','A')
$$;
revoke all on function public.mighty_withdrawal_ready() from public,anon,authenticated,service_role;
grant execute on function public.mighty_withdrawal_ready() to service_role;

-- Use the issue time of the Auth session, not the access token (which refreshes).
-- Keep a watermark even after logout so a delayed request cannot regain control.
create table mighty_private.game_signins (
  user_id uuid primary key references auth.users(id) on delete cascade,
  session_id uuid not null, started_at timestamptz not null
);
alter table mighty_private.game_signins enable row level security;
revoke all on mighty_private.game_signins from public, anon, authenticated, service_role;

create function mighty_private.check_game_session() returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor uuid:=auth.uid(); sid uuid:=(auth.jwt()->>'session_id')::uuid;
  issued timestamptz; previous mighty_private.game_signins; identity jsonb; slot_num integer;
begin
  if actor is null or sid is null then return '{"replaced":true}'::jsonb; end if;
  select jsonb_build_object('id',u.id,'email',u.email,'email_confirmed_at',u.email_confirmed_at,'session_id',sid)
    into identity from auth.users u where u.id=actor and u.email is not null;
  if identity is null or identity->>'email_confirmed_at' is null then return coalesce(identity,'{}'::jsonb); end if;
  select s.created_at into issued from auth.sessions s where s.user_id=actor and s.id=sid;
  if issued is null then return '{"replaced":true}'::jsonb; end if;
  select * into previous from mighty_private.game_signins where user_id=actor;
  if previous.session_id=sid then return identity; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(actor::text,109));
  select * into previous from mighty_private.game_signins where user_id=actor;
  if previous.session_id=sid then return identity; end if;
  if (issued,sid)<(previous.started_at,previous.session_id) then return '{"replaced":true}'::jsonb; end if;
  insert into mighty_private.game_signins values(actor,sid,issued)
    on conflict(user_id) do update set session_id=excluded.session_id,started_at=excluded.started_at;
  if previous.session_id is not null then
    -- Only revoke the replaced login. Other accounts and password proofs are untouched.
    delete from auth.sessions where user_id=actor and id=previous.session_id;
    -- Expire seats through the existing lobby departure, host transfer and AI machinery.
    -- Serialize with mighty_lobby_commit, which takes the directory lock first.
    for slot_num in select l.slot from mighty_private.public_lobbies l
       where exists(select from jsonb_each(l.state->'members') m where m.value->>'accountId'=actor::text)
       order by l.slot loop
      perform 1 from mighty_private.directory_slots where slot=slot_num for update;
      update mighty_private.public_lobbies l set revision=revision+1,
        state=jsonb_set(l.state,'{members}',(select jsonb_object_agg(m.key,case when m.value->>'accountId'=actor::text
          then m.value||'{"seenAt":0}'::jsonb else m.value end) from jsonb_each(l.state->'members') m))
        where l.slot=slot_num and exists(select from jsonb_each(l.state->'members') m where m.value->>'accountId'=actor::text);
    end loop;
  end if;
  return identity;
end; $$;

create function public.mighty_game_session() returns jsonb language sql security invoker
set search_path='' return mighty_private.check_game_session();
revoke all on function mighty_private.check_game_session(),public.mighty_game_session() from public,anon,authenticated,service_role;
grant execute on function mighty_private.check_game_session(),public.mighty_game_session() to authenticated;

-- Personal game RPCs also reject an old signed JWT during its remaining lifetime.
create or replace function mighty_private.require_verified(p_user uuid) returns void
language plpgsql set search_path='' as $$
begin
  if not exists(select from auth.users where id=p_user and email_confirmed_at is not null and coalesce(email,'')<>'') then
    raise exception '이메일 인증을 완료한 계정으로 로그인해 주세요.' using errcode='42501';
  end if;
  if auth.uid()=p_user and exists(select from mighty_private.game_signins where user_id=p_user
    and session_id::text is distinct from (auth.jwt()->>'session_id')) then
    raise exception '다른 기기에서 로그인하여 이전 접속이 종료되었습니다.' using errcode='42501';
  end if;
end; $$;

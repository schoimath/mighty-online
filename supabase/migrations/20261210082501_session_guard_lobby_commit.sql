-- Login replacement and a signed-in lobby mutation must have a single order.
-- Lock this account's session before acquiring the directory lock. If the
-- previous login wins the race its change is then expired by the replacement.
create function mighty_private.lock_game_session(p_actor uuid,p_session uuid)
returns void language plpgsql security invoker set search_path='' as $$
begin
  perform 1 from mighty_private.game_signins g join auth.sessions s
    on s.id=g.session_id and s.user_id=g.user_id
    where g.user_id=p_actor and g.session_id=p_session for share of g;
  if not found then
    raise exception '다른 기기에서 로그인하여 접속이 종료되었습니다.'
      using errcode='P0001',detail='SESSION_REPLACED';
  end if;
end; $$;
revoke all on function mighty_private.lock_game_session(uuid,uuid) from public,anon,authenticated,service_role;

create function public.mighty_lobby_session_commit(p_actor uuid,p_session uuid,p_slot integer,
  p_revision bigint,p_room_id uuid,p_state jsonb,p_summary jsonb,p_owner uuid,p_controller uuid,
  p_message jsonb default null,p_hand jsonb default null)
returns jsonb language plpgsql security definer set search_path='' as $$
begin
  perform mighty_private.lock_game_session(p_actor,p_session);
  return public.mighty_lobby_commit(p_slot,p_revision,p_room_id,p_state,p_summary,p_owner,p_controller,p_message,p_hand);
end; $$;
revoke all on function public.mighty_lobby_session_commit(uuid,uuid,integer,bigint,uuid,jsonb,jsonb,uuid,uuid,jsonb,jsonb)
  from public,anon,authenticated,service_role;
grant execute on function public.mighty_lobby_session_commit(uuid,uuid,integer,bigint,uuid,jsonb,jsonb,uuid,uuid,jsonb,jsonb)
  to service_role;

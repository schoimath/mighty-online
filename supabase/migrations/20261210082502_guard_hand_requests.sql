-- A signed request that passed the Edge check before a replacement login
-- may still be in flight. Lock the same session row through the final hand RPC.
create function public.mighty_session_hand_rpc(p_actor uuid,p_session uuid,p_operation text,p_args jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
begin
  perform mighty_private.lock_game_session(p_actor,p_session);
  case p_operation
    when 'chips_read_hand' then return public.chips_read_hand((p_args->>'p_hand')::uuid);
    when 'chips_update_hand' then return public.chips_update_hand((p_args->>'p_hand')::uuid,
      (p_args->>'p_revision')::integer,p_args->'p_state',nullif(p_args->'p_deltas','null'::jsonb));
    when 'chips_start_hand' then return public.chips_start_hand((p_args->>'p_hand')::uuid,p_args->>'p_room',
      (p_args->>'p_host')::uuid,p_args->'p_seats',p_args->'p_state');
    when 'mighty_chip_room_control' then return public.mighty_chip_room_control((p_args->>'p_hand')::uuid,
      p_args->>'p_credential',(p_args->>'p_term')::bigint,(p_args->>'p_actor')::uuid,
      (p_args->>'p_legacy')::boolean,(p_args->>'p_revision')::integer,nullif(p_args->'p_state','null'::jsonb));
    else raise exception '지원하지 않는 요청입니다.' using errcode='22023';
  end case;
end; $$;
revoke all on function public.mighty_session_hand_rpc(uuid,uuid,text,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.mighty_session_hand_rpc(uuid,uuid,text,jsonb) to service_role;

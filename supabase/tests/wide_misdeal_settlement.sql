-- Exact large settlement over the former 32-bit intermediate, with all five
-- seats recorded, including ranked AI accounts.
begin;
set local plpgsql.check_asserts = on;
do $test$
declare
  u uuid:=gen_random_uuid(); h uuid:=gen_random_uuid(); digest text:=repeat('c',64);
  state jsonb:=jsonb_build_object('manifest',digest,'rankedAI',1,
    'models',jsonb_build_array('astra_62_v4_1','astra_62_v4_1','astra_62_v4_1','claude_opus55_v4','claude_opus55_v4'),
    'names','["회원","a","b","c","d"]'::jsonb,'bots','[false,true,true,true,true]'::jsonb,
    'round','{"result":null}'::jsonb);
  delta bigint := 160::bigint * (1::bigint << 26);
  charges jsonb:=jsonb_build_array(delta,-delta/4,-delta/4,-delta/4,-delta/4);
  before jsonb; after_result jsonb; repeated jsonb; i integer;
begin
  insert into auth.users(id,email,email_confirmed_at) values(u,u||'@example.invalid',now());
  perform set_config('request.jwt.claim.sub',u::text,true);
  perform public.chips_ready(h,'WIDE26',0,digest);
  before:=public.chips_start_hand(h,'WIDE26',u,jsonb_build_array(u,null,null,null,null),state);
  state:=jsonb_set(before->'state','{round,result}',
    '{"won":true,"points":20,"target":16,"declarer":0,"friend":null,"misdealDoubles":26}'::jsonb);
  after_result:=public.chips_update_hand(h,0,state,charges);
  assert after_result->>'applied'='true';
  for i in 0..4 loop
    assert (after_result->'seatBalances'->>i)::bigint=(before->'seatBalances'->>i)::bigint+(charges->>i)::bigint;
  end loop;
  assert (select count(*)=1 from mighty_private.chip_entries e where e.hand_id=h and e.delta=(charges->>0)::bigint);
  assert (select count(*)=4 from mighty_private.ranked_ai_entries e where e.hand_id=h and e.delta=(charges->>1)::bigint);
  repeated:=public.chips_update_hand(h,0,state,charges);
  assert repeated->>'applied'='false' and repeated->'seatBalances'=after_result->'seatBalances';
end
$test$;
rollback;

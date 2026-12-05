-- Only a signed-in administrator using a registered local installation can get this snapshot.
create function public.mighty_admin_chip_issuance()
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare totals jsonb;
begin
  perform mighty_private.check_admin();
  select jsonb_object_agg(k,v) into totals
  from jsonb_each(mighty_private.chip_issuance_status()) as metrics(k,v)
  where k = any(array['humanAccounts','rankedAiAccounts','humanBalance','rankedAiBalance','poolBalance',
    'accountCount','targetByAccounts','totalBalance','grossIssued','grossBurned','netIssued',
    'extraNetIssued','difference','baselineDifference']);
  return totals;
end;
$$;
revoke all on function public.mighty_admin_chip_issuance() from public,anon,authenticated,service_role;
grant execute on function public.mighty_admin_chip_issuance() to authenticated;

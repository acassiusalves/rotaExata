-- Leitura em lote para a conferência do financeiro. A mesma janela e o mesmo critério
-- de reserva de pedidos de rota_earnings_weekly_context, sem retornar extratos inteiros.
create function rota_earnings_private.weekly_fee_sources(
  p_user_id uuid, p_session_id uuid, p_scope_id uuid, p_week_start date, p_order_keys text[]
) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_actor jsonb;
begin
  v_actor := rota_earnings_private.authorize_actor(p_user_id,p_session_id,p_scope_id,'lunna','payment:read');
  if v_actor ? 'errorCode' then return v_actor; end if;
  if p_week_start is null or extract(isodow from p_week_start) <> 1 or cardinality(p_order_keys) > 5000 then
    return jsonb_build_object('errorCode','earnings_invalid_weekly_request');
  end if;
  if coalesce(cardinality(p_order_keys),0) = 0 or not exists (
    select 1 from rota_earnings_private.weekly_settings where scope_id=p_scope_id and enabled
  ) then return '[]'::jsonb; end if;

  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'orderKey',s->>'orderKey','stopKey',s->>'stopKey','routeDate',s->>'routeDate','routeCode',s->>'routeCode',
      'driverName',coalesce(nullif(btrim(p.name),''),'Entregador sem nome'),
      'feeCents',s->'feeCents','extra',s->>'classification' in ('manual_attempt','manual_redelivery')
    ) order by s->>'routeDate',s->>'stopKey')
    from rota_earnings_private.weekly_closings c
    left join public.platform_profiles p on p.user_id=c.driver_id
    cross join lateral jsonb_array_elements(c.statement->'days') d
    cross join lateral jsonb_array_elements(d->'stops') s
    join (select distinct unnest(p_order_keys) as key) wanted on wanted.key=s->>'orderKey'
    where c.scope_id=p_scope_id and c.week_start<>p_week_start
      and c.week_start between p_week_start-56 and p_week_start+56
      and rota_earnings_private.weekly_closing_owns_orders(c)
      and s->>'payable'='true'
      and (s->>'orderKey'=any(c.paid_orders) or s->>'classification' in ('manual_attempt','manual_redelivery'))
  ),'[]'::jsonb);
end;
$$;

-- A API só executa a consulta autorizada. A referência resolvida na criação dispensa
-- conceder USAGE no schema privado ou SELECT nas tabelas ao service_role.
create function public.rota_earnings_weekly_fee_sources(
  p_user_id uuid, p_session_id uuid, p_scope_id uuid, p_week_start date, p_order_keys text[]
) returns jsonb language sql stable security invoker set search_path = ''
begin atomic
  select rota_earnings_private.weekly_fee_sources(p_user_id,p_session_id,p_scope_id,p_week_start,p_order_keys);
end;

revoke all on function rota_earnings_private.weekly_fee_sources(uuid,uuid,uuid,date,text[]),
  public.rota_earnings_weekly_fee_sources(uuid,uuid,uuid,date,text[]) from public, anon, authenticated;
grant execute on function rota_earnings_private.weekly_fee_sources(uuid,uuid,uuid,date,text[]),
  public.rota_earnings_weekly_fee_sources(uuid,uuid,uuid,date,text[]) to service_role;

-- Permite publicar regra do fechamento semanal a partir de uma semana passada que ainda está aberta.
-- Antes só valia da semana atual em diante, e a semana em conferência (a que acabou de terminar) ficava presa na regra antiga.
-- Não publica nenhuma regra e não recalcula nada: só troca a trava da publicação. Mesma assinatura e mesmas permissões.
do $$
declare v_function regprocedure := to_regprocedure('public.rota_earnings_weekly_publish_rule(uuid,uuid,uuid,integer,date,jsonb)');
begin
  if v_function is null or position('earnings_invalid_weekly_rule_past_week' in pg_get_functiondef(v_function))=0 then
    raise exception 'Parado: a publicação de regras deste banco não é a esperada. Nada foi gravado.';
  end if;
end;
$$;

create or replace function public.rota_earnings_weekly_publish_rule(
  p_user_id uuid,p_session_id uuid,p_scope_id uuid,p_expected_version integer,p_effective_week date,p_definition jsonb
) returns jsonb language plpgsql security definer set search_path='' as $$
declare v_actor jsonb; v_current integer; v_version integer;
begin
  v_actor := rota_earnings_private.weekly_staff_actor(p_user_id,p_session_id,p_scope_id,'rule:publish');
  if v_actor ? 'errorCode' then return v_actor; end if;
  if p_expected_version is null or p_expected_version<0 or p_effective_week is null or extract(isodow from p_effective_week)<>1
     or jsonb_typeof(p_definition) is distinct from 'object' or pg_column_size(p_definition)>65536 then
    return jsonb_build_object('errorCode','earnings_invalid_weekly_rule');
  end if;
  -- Uma publicação por vez, e na mesma trava de fechar semana: o fechamento confere a versão da regra depois dela.
  perform rota_earnings_private.route_lock(p_scope_id,'weekly:paid-orders');
  select coalesce(max(version),0) into v_current from rota_earnings_private.weekly_rules where scope_id=p_scope_id;
  if v_current<>p_expected_version then return jsonb_build_object('errorCode','earnings_weekly_rule_conflict'); end if;
  -- Semana passada ainda aberta também aceita regra nova: o financeiro confere a semana depois que ela termina.
  -- Semana com entregador fechado, ou anterior a uma fechada, continua recusada logo abaixo.
  if p_effective_week<coalesce((select s.first_week from rota_earnings_private.weekly_settings s where s.scope_id=p_scope_id),
      rota_earnings_private.weekly_current_week()) then
    return jsonb_build_object('errorCode','earnings_invalid_weekly_rule_past_week');
  end if;
  if exists(select 1 from rota_earnings_private.weekly_closings c
    where c.scope_id=p_scope_id and c.week_start>=p_effective_week and c.status='closed') then
    return jsonb_build_object('errorCode','earnings_weekly_rule_closed_conflict');
  end if;
  v_version := v_current+1;
  insert into rota_earnings_private.weekly_rules(scope_id,version,effective_week,definition,actor_id)
  values (p_scope_id,v_version,p_effective_week,p_definition,p_user_id);
  insert into rota_earnings_private.audit_events(scope_id,action,actor_id,detail)
  values (p_scope_id,'weekly_rule_published',p_user_id,jsonb_build_object('version',v_version,'effectiveWeek',p_effective_week));
  return jsonb_build_object('status','ok','version',v_version);
end;
$$;

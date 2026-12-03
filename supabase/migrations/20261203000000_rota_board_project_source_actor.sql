create function public.rota_board_project_source_actor(
  p_user_id uuid,
  p_session_id uuid,
  p_scope_id uuid,
  p_source jsonb
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  projection jsonb;
begin
  projection := public.rota_staff_project_source(p_user_id, p_session_id, p_scope_id, p_source);
  if projection -> 'ok' is distinct from 'true'::jsonb then
    return projection;
  end if;

  return projection || jsonb_build_object(
    'boardActor', public.rota_board_resolve_actor(p_user_id, p_session_id, p_scope_id)
  );
end;
$$;

revoke execute on function public.rota_board_project_source_actor(uuid, uuid, uuid, jsonb)
  from public, anon, authenticated;
grant execute on function public.rota_board_project_source_actor(uuid, uuid, uuid, jsonb)
  to service_role;

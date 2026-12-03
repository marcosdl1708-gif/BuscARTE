-- Existing listings retain their original publication date and expiry policy.
alter table public.anuncios
  add column confirmado_at timestamptz,
  add column resuelto_at timestamptz,
  add constraint anuncios_busqueda_resuelta_terminal check (
    resuelto_at is null or estado is not distinct from 'resuelto'
    or (oculto is true and estado is not distinct from 'pausado')
  ) not valid;

-- Direct public table reads may see open ads. Only the gateway can expose
-- the small closed notice or an authenticated author's full management list.
create policy "Ocultar busquedas resueltas" on public.anuncios
  as restrictive for select to anon,authenticated
  using (resuelto_at is null and estado is distinct from 'resuelto');

-- Closing an ad is a withdrawal, like pausing it. Confirmation and content
-- changes still require accepted terms.
create or replace function public.terminos_guardar_anuncio_web()
returns trigger language plpgsql security invoker set search_path='' as $$
begin
  if tg_op='INSERT' then perform public.exigir_terminos_web(new.user_id);
  elsif exists(select 1 from jsonb_each(to_jsonb(new)) as field where not(field.key=any(array[
    'id','created_at','updated_at','estado','vistas','oculto','oculto_at','vencido_at','resuelto_at']))
    and field.value is distinct from to_jsonb(old)->field.key) then perform public.exigir_terminos_web(new.user_id); end if;
  return new;
end;
$$;

create function public.gestionar_vigencia_busqueda(p_anuncio_id bigint, p_user_id bigint, p_accion text)
returns table(id bigint, user_id bigint, estado text, oculto boolean, confirmado_at timestamptz, resuelto_at timestamptz)
language plpgsql security invoker set search_path='' as $$
declare
  anuncio public.anuncios%rowtype;
  hoy date := (now() at time zone 'America/Argentina/Buenos_Aires')::date;
begin
  if p_accion is null or p_accion not in ('confirmar_busqueda','resolver_busqueda') then
    raise exception using errcode='22023', message='ACCION_INVALIDA';
  end if;
  select a.* into anuncio from public.anuncios a
    where a.id=p_anuncio_id and a.user_id=p_user_id and a.tipo in ('busco','musico')
      and a.oculto is not true and a.oculto_at is null
    for update;
  if not found then
    raise exception using errcode='P0001', message='BUSQUEDA_NO_DISPONIBLE';
  end if;
  if p_accion='resolver_busqueda' and anuncio.estado='resuelto' then
    null; -- Retrying a successful close returns the original timestamp.
  elsif anuncio.estado is distinct from 'activo' or anuncio.resuelto_at is not null then
    raise exception using errcode='P0001', message='BUSQUEDA_NO_DISPONIBLE';
  elsif p_accion='resolver_busqueda' then
    update public.anuncios a set estado='resuelto', resuelto_at=now()
      where a.id=anuncio.id returning a.* into anuncio;
  elsif (anuncio.tipo='busco' or anuncio.confirmado_at is not null)
      and coalesce(anuncio.confirmado_at,anuncio.created_at) < now()-interval '365 days' then
    raise exception using errcode='P0001', message='BUSQUEDA_NO_DISPONIBLE';
  elsif anuncio.confirmado_at is null or (anuncio.confirmado_at at time zone 'America/Argentina/Buenos_Aires')::date < hoy then
    update public.anuncios a set confirmado_at=now()
      where a.id=anuncio.id returning a.* into anuncio;
  end if;
  return query select anuncio.id,anuncio.user_id,anuncio.estado,anuncio.oculto,anuncio.confirmado_at,anuncio.resuelto_at;
end;
$$;
revoke all on function public.gestionar_vigencia_busqueda(bigint,bigint,text) from public,anon,authenticated;
grant execute on function public.gestionar_vigencia_busqueda(bigint,bigint,text) to service_role;

-- Preserve the legacy action names, permissions and four-column result.
create or replace function public.gestionar_anuncio(p_anuncio_id bigint, p_user_id bigint, p_accion text)
returns table(id bigint, user_id bigint, estado text, oculto boolean)
language plpgsql security invoker set search_path='' as $$
declare
  accion text := lower(trim(coalesce(p_accion,'')));
begin
  if accion not in ('pausar','reactivar','republicar','eliminar') then
    raise exception 'ACCION_INVALIDA';
  end if;
  return query
    update public.anuncios a set
      confirmado_at=case when a.tipo in ('busco','musico') and accion in ('republicar','reactivar')
        and a.estado='vencido' then now() else a.confirmado_at end,
      estado=case when accion in ('reactivar','republicar') then 'activo' else 'pausado' end,
      oculto=(accion='eliminar'),
      oculto_at=case when accion='eliminar' then now() when accion in ('reactivar','republicar') then null else a.oculto_at end
    where a.id=p_anuncio_id and a.user_id=p_user_id
      and (accion='eliminar' or a.tipo not in ('busco','musico') or a.tipo is null
        or (a.oculto is not true and a.oculto_at is null and a.resuelto_at is null))
    returning a.id::bigint,a.user_id::bigint,a.estado::text,a.oculto;
  if not found then
    raise exception using errcode='P0001',message='BUSQUEDA_NO_DISPONIBLE';
  end if;
end;
$$;

create or replace function public.vencer_anuncios_viejos()
returns integer language plpgsql security invoker set search_path='' as $$
declare
  cantidad integer;
begin
  update public.anuncios set estado='vencido', vencido_at=now()
  where coalesce(oculto,false)=false and estado='activo' and (
    (tipo='busco' and coalesce(confirmado_at,created_at)<now()-interval '365 days')
    or (tipo='musico' and confirmado_at<now()-interval '365 days')
    or (tipo in ('ofrezco','vende','vendo') and created_at<now()-interval '365 days')
    or (tipo='jam' and coalesce(fecha_evento,created_at)<now()-interval '30 days')
  );
  get diagnostics cantidad=row_count;
  return cantidad;
end;
$$;

-- A reply and a simultaneous close serialize on the ad. A send RPC retry that
-- already succeeded returns its saved message before reaching this insert.
create function public.comprobar_respuesta_busqueda()
returns trigger language plpgsql security invoker set search_path='' as $$
declare
  cerrada boolean;
begin
  select (a.resuelto_at is not null or a.estado='resuelto') into cerrada
    from public.anuncios a where a.id=new.anuncio_id and a.tipo in ('busco','musico') for share;
  if cerrada then
    raise exception using errcode='P0001', message='BUSQUEDA_RESUELTA';
  end if;
  return new;
end;
$$;
revoke all on function public.comprobar_respuesta_busqueda() from public,anon,authenticated;
create trigger comprobar_respuesta_busqueda before insert on public.mensajes
  for each row when (new.anuncio_id is not null) execute function public.comprobar_respuesta_busqueda();

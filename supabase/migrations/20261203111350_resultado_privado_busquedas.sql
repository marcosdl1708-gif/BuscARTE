-- One private, voluntary answer per search. The closure date belongs to anuncios.
create table public.resultados_busquedas (
  anuncio_id bigint primary key references public.anuncios(id) on delete cascade,
  resultado text not null check (resultado in ('si','no'))
);
alter table public.resultados_busquedas enable row level security;
revoke all on table public.resultados_busquedas from public,anon,authenticated,service_role;
grant select,insert on table public.resultados_busquedas to service_role;

-- Existing clients can keep using the three-argument function. Both versions
-- serialize on the same ad row; the first close decides the answer, even if
-- a concurrent tab submitted a different answer or the first close skipped it.
create function public.gestionar_vigencia_busqueda(
  p_anuncio_id bigint, p_user_id bigint, p_accion text, p_resultado text
)
returns table(id bigint, user_id bigint, estado text, oculto boolean, confirmado_at timestamptz, resuelto_at timestamptz)
language plpgsql security invoker set search_path='' as $$
declare
  estado_previo text;
begin
  if p_accion is distinct from 'resolver_busqueda' or p_resultado is null or p_resultado not in ('si','no') then
    raise exception using errcode='22023', message='RESULTADO_INVALIDO';
  end if;
  select a.estado into estado_previo from public.anuncios a
    where a.id=p_anuncio_id and a.user_id=p_user_id for update;
  if not found then
    raise exception using errcode='P0001', message='BUSQUEDA_NO_DISPONIBLE';
  end if;

  -- The existing close checks type, visibility and state and returns the
  -- original timestamp on retries. Its update and this insert commit together.
  return query select * from public.gestionar_vigencia_busqueda(p_anuncio_id,p_user_id,p_accion);
  if estado_previo='activo' then
    insert into public.resultados_busquedas(anuncio_id,resultado) values (p_anuncio_id,p_resultado);
  end if;
end;
$$;
revoke all on function public.gestionar_vigencia_busqueda(bigint,bigint,text,text) from public,anon,authenticated;
grant execute on function public.gestionar_vigencia_busqueda(bigint,bigint,text,text) to service_role;

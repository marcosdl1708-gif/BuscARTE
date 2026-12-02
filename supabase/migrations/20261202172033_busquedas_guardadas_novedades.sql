-- Saved criteria are private and match newly created, currently visible records.
create table public.busquedas_guardadas (
  id bigint generated always as identity primary key,
  actor_id bigint not null references public.perfiles(id) on delete cascade,
  kind text not null check (kind in ('perfiles','anuncios')),
  discipline text not null check (discipline in ('musica','actuacion','audiovisual','modelaje','diseno','tatuaje','danza','maquillaje','circo','escritura')),
  role text not null check (length(role)<=80), zone text not null check (length(zone)<=100),
  ad_type text not null check (ad_type in ('','busco','ofrezco','jam','clases')),
  created_at timestamptz not null default clock_timestamp(),
  check (kind='anuncios' or ad_type='')
);
create table public.busquedas_resumen (
  actor_id bigint primary key references public.perfiles(id) on delete cascade,
  checked_through timestamptz not null default clock_timestamp(),
  next_check timestamptz not null default (clock_timestamp()+interval '15 days')
);
create index busquedas_resumen_pendiente on public.busquedas_resumen(next_check);
alter table public.busquedas_guardadas enable row level security;
alter table public.busquedas_resumen enable row level security;
revoke all on public.busquedas_guardadas, public.busquedas_resumen from public,anon,authenticated;
revoke all on sequence public.busquedas_guardadas_id_seq from public,anon,authenticated;
grant select,insert,update,delete on public.busquedas_guardadas, public.busquedas_resumen to service_role;
grant usage on sequence public.busquedas_guardadas_id_seq to service_role;

create function public.busqueda_normalizar(p_value text) returns text language sql immutable security invoker set search_path='' as $$
 select translate(lower(btrim(regexp_replace(coalesce(p_value,''),'[[:space:]]+',' ','g'))),'áéíóúü','aeiouu')
$$;
create unique index busquedas_guardadas_criterios on public.busquedas_guardadas
  (actor_id,kind,discipline,public.busqueda_normalizar(role),public.busqueda_normalizar(zone),ad_type);
create function public.busqueda_zona(p_value text) returns text language sql immutable security invoker set search_path='' as $$
 select case when public.busqueda_normalizar(p_value) in ('capital federal','caba','ciudad autonoma de buenos aires','buenos aires (caba)') then 'caba' else public.busqueda_normalizar(p_value) end
$$;
create function public.busqueda_tiene_rol(p_rol text, p_tags text, p_extra jsonb) returns boolean
language plpgsql immutable security invoker set search_path='' as $$
declare campos jsonb:=p_extra;
begin
  if p_rol='' then return true; end if;
  if exists(select from regexp_split_to_table(coalesce(p_tags,''),',') tag where public.busqueda_normalizar(tag)=public.busqueda_normalizar(p_rol)) then return true; end if;
  if jsonb_typeof(campos)='string' then
    begin campos:=(campos#>>'{}')::jsonb; exception when invalid_text_representation then return false; end;
  end if;
  if jsonb_typeof(campos) is distinct from 'object' then return false; end if;
  return exists (
    select from jsonb_each(campos) kv
    cross join lateral jsonb_array_elements_text(case jsonb_typeof(kv.value) when 'array' then kv.value else jsonb_build_array(kv.value) end) item
    cross join lateral regexp_split_to_table(item,',') token
    where (kv.key in ('rol','roles','especialidad','disciplina','tipo_trabajo','instrumento','instrumentos') or kv.key ~ '^chips-(rol|esp|disc|tipo-modelo)')
    and public.busqueda_normalizar(token)=public.busqueda_normalizar(p_rol)
  );
end $$;

create function public.busqueda_guardar(p_actor bigint,p_kind text,p_discipline text,p_role text,p_zone text,p_ad_type text)
returns bigint language plpgsql security invoker set search_path='' as $$
declare found_id bigint;
begin
  if not public.push_enabled(p_actor,'digest') then return null; end if;
  -- All save operations for one account share the lock, including simultaneous duplicate requests.
  perform pg_advisory_xact_lock(hashtextextended('busquedas/'||p_actor,0));
  select id into found_id from public.busquedas_guardadas
  where actor_id=p_actor and kind=p_kind and discipline=p_discipline and ad_type=p_ad_type
    and public.busqueda_normalizar(role)=public.busqueda_normalizar(p_role)
    and public.busqueda_normalizar(zone)=public.busqueda_normalizar(p_zone);
  if found then return found_id; end if;
  if (select count(*) from public.busquedas_guardadas where actor_id=p_actor)>=15 then return 0; end if;
  insert into public.busquedas_guardadas(actor_id,kind,discipline,role,zone,ad_type)
  values(p_actor,p_kind,p_discipline,btrim(p_role),btrim(p_zone),p_ad_type) returning id into found_id;
  insert into public.busquedas_resumen(actor_id) values(p_actor) on conflict do nothing;
  return found_id;
end $$;
create function public.busqueda_quitar(p_actor bigint,p_id bigint) returns void
language plpgsql security invoker set search_path='' as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('busquedas/'||p_actor,0));
  delete from public.busquedas_guardadas where actor_id=p_actor and id=p_id;
  delete from public.busquedas_resumen where actor_id=p_actor and not exists(select from public.busquedas_guardadas where actor_id=p_actor);
end $$;

create function public.busqueda_coincidencias(p_actor bigint,p_after timestamptz,p_until timestamptz,p_search bigint default null)
returns table(kind text,id bigint,title text,zone text,created_at timestamptz)
language sql stable security invoker set search_path='' as $$
  with criterios as (
    select b.* from public.busquedas_guardadas b where b.actor_id=p_actor and (p_search is null or p_search=b.id)
  ), artistas as (
    select 'perfiles'::text as kind,p.id,p.nombre as title,p.ciudad as zone,p.created_at
    from public.perfiles p where p.id<>p_actor and p.baneado is not true and p.tipo_cuenta='artista'
    and p.created_at>p_after and p.created_at<=p_until
    and not exists(select from public.bloqueos_usuarios z where (z.actor_id=p_actor and z.otro_id=p.id) or (z.actor_id=p.id and z.otro_id=p_actor))
    and exists (
      select from criterios b where b.kind='perfiles' and p.created_at>b.created_at
      and (coalesce(p.rubro,'musica')=b.discipline or (p.disciplinas->'selected') ? b.discipline)
      and (b.zone='' or public.busqueda_zona(b.zone) in (public.busqueda_zona(p.ciudad),public.busqueda_zona(p.barrio)))
      and public.busqueda_tiene_rol(b.role,
        case when p.disciplinas->'details' ? b.discipline then p.disciplinas->'details'->b.discipline->>'instrumento' else p.instrumento end,
        case when p.disciplinas->'details' ? b.discipline then p.disciplinas->'details'->b.discipline->'campos_especificos' else p.campos_especificos end)
    )
  ), anuncios as (
    select 'anuncios'::text,a.id,a.titulo,a.zona,a.created_at
    from public.anuncios a join public.perfiles autor on autor.id=a.user_id
    where a.user_id<>p_actor and autor.baneado is not true and a.oculto is not true
    and a.estado in ('activo','activa','publicado','publicada') and a.tipo in ('busco','musico','ofrezco','jam','clases')
    and a.created_at>p_after and a.created_at<=p_until
    and (a.tipo<>'jam' or a.fecha_evento is null or (a.fecha_evento at time zone 'America/Argentina/Buenos_Aires')::date >= (p_until at time zone 'America/Argentina/Buenos_Aires')::date)
    and not exists(select from public.bloqueos_usuarios z where (z.actor_id=p_actor and z.otro_id=a.user_id) or (z.actor_id=a.user_id and z.otro_id=p_actor))
    and exists (
      select from criterios b where b.kind='anuncios' and a.created_at>b.created_at
      and (case when a.tipo in ('busco','musico') then coalesce(nullif(a.rubro_buscado,''),'musica') else coalesce(nullif(a.rubro,''),'musica') end)=b.discipline
      and (b.ad_type='' or b.ad_type=case when a.tipo='musico' then 'busco' else a.tipo end)
      and (b.zone='' or exists(select from regexp_split_to_table(coalesce(a.zona,''),',') part where public.busqueda_zona(part)=public.busqueda_zona(b.zone)))
      and public.busqueda_tiene_rol(b.role,concat_ws(',',a.instrumentos,a.tags),a.campos_especificos)
    )
  )
  select * from artistas union all select * from anuncios
$$;

create function public.buscarte_planificar_resumenes() returns integer
language plpgsql security invoker set search_path='' as $$
declare actor record; consent timestamptz; latest timestamptz; stamp timestamptz:=statement_timestamp(); total integer:=0;
begin
  for actor in select * from public.busquedas_resumen where next_check<=stamp order by next_check,actor_id limit 80 for update skip locked loop
    consent:=public.push_digest_since(actor.actor_id);
    if consent is null or not public.push_enabled(actor.actor_id,'digest') then
      update public.busquedas_resumen set checked_through=stamp,next_check=stamp+interval '1 day' where actor_id=actor.actor_id;
    elsif consent+interval '15 days'>stamp then
      update public.busquedas_resumen set next_check=consent+interval '15 days' where actor_id=actor.actor_id;
    else
      select max(created_at) into latest from public.busqueda_coincidencias(actor.actor_id,greatest(actor.checked_through,consent),stamp);
      if latest is not null then
        total:=total+public.push_enqueue_digest(actor.actor_id,'saved:'||floor(extract(epoch from stamp))::bigint,latest);
      end if;
      update public.busquedas_resumen set checked_through=stamp,next_check=stamp+interval '15 days' where actor_id=actor.actor_id;
    end if;
  end loop;
  return total;
end $$;

revoke all on function public.busqueda_normalizar(text),public.busqueda_zona(text),public.busqueda_tiene_rol(text,text,jsonb),
  public.busqueda_guardar(bigint,text,text,text,text,text),public.busqueda_quitar(bigint,bigint),
  public.busqueda_coincidencias(bigint,timestamptz,timestamptz,bigint),public.buscarte_planificar_resumenes() from public,anon,authenticated;
grant execute on function public.busqueda_normalizar(text),public.busqueda_zona(text),public.busqueda_tiene_rol(text,text,jsonb),
  public.busqueda_guardar(bigint,text,text,text,text,text),public.busqueda_quitar(bigint,bigint),
  public.busqueda_coincidencias(bigint,timestamptz,timestamptz,bigint),public.buscarte_planificar_resumenes() to service_role;

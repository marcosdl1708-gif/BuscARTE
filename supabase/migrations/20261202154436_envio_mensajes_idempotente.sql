-- Existing clients and messages keep a NULL request ID. No historical rows change.
alter table public.mensajes add column request_id uuid;
create unique index mensajes_request_id_por_autor on public.mensajes(de_user_id,request_id)
  where request_id is not null;

create function public.enviar_mensaje_web(p_actor bigint, p_destino bigint, p_contenido text,
  p_anuncio bigint, p_conversacion bigint, p_request uuid)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  previo public.mensajes%rowtype;
  enviado public.mensajes%rowtype;
  hilo bigint;
begin
  if p_request is null or p_actor is null or p_destino is null or p_actor=p_destino
     or p_contenido is null or char_length(p_contenido) not between 1 and 8000 then
    raise exception using errcode='22023',message='INVALID_MESSAGE';
  end if;
  -- This is the same pair lock used by the existing block and insert triggers.
  perform public.moderacion_lock_par(p_actor,p_destino);
  select * into previo from public.mensajes where de_user_id=p_actor and request_id=p_request;
  if found then
    if previo.para_user_id<>p_destino or previo.contenido<>p_contenido or previo.anuncio_id is distinct from p_anuncio then
      raise exception using errcode='22023',message='MESSAGE_REQUEST_MISMATCH';
    end if;
    return jsonb_build_object('id',previo.id,'nuevo',false);
  end if;

  select id into hilo from public.conversaciones
  where ((user1_id=p_actor and user2_id=p_destino) or (user2_id=p_actor and user1_id=p_destino))
    and (p_conversacion is null or id=p_conversacion)
  order by updated_at desc nulls last,id desc limit 1;
  if hilo is null and p_conversacion is not null then
    raise exception using errcode='22023',message='INVALID_CONVERSATION';
  end if;

  insert into public.mensajes(de_user_id,para_user_id,contenido,anuncio_id,request_id)
    values(p_actor,p_destino,p_contenido,p_anuncio,p_request) returning * into enviado;
  if hilo is null then
    insert into public.conversaciones(user1_id,user2_id,anuncio_id,ultimo_mensaje,updated_at)
      values(p_actor,p_destino,p_anuncio,p_contenido,clock_timestamp());
  else
    update public.conversaciones set ultimo_mensaje=p_contenido,updated_at=clock_timestamp(),
      anuncio_id=coalesce(p_anuncio,anuncio_id) where id=hilo;
  end if;
  return jsonb_build_object('id',enviado.id,'nuevo',true);
end;
$$;
revoke all on function public.enviar_mensaje_web(bigint,bigint,text,bigint,bigint,uuid) from public,anon,authenticated;
grant execute on function public.enviar_mensaje_web(bigint,bigint,text,bigint,bigint,uuid) to service_role;

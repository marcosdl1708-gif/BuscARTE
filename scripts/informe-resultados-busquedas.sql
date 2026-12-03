-- Informe privado de sólo lectura. Ejecutar con un rol de análisis que pueda
-- leer estas tablas, después de instalar la medición del cierre. Devuelve una
-- fila agregada. La ventana incluye hoy y las 29 fechas argentinas anteriores.
with periodo as (
  select
    (((current_timestamp at time zone 'America/Argentina/Buenos_Aires')::date - 29)::timestamp
      at time zone 'America/Argentina/Buenos_Aires') as desde,
    current_timestamp as hasta
),
cuentas_vigentes as (
  select p.id
  from public.perfiles p cross join periodo
  where p.baneado is not true and p.created_at < periodo.hasta
),
-- Agrupar todo el historial antes de seleccionar los nuevos contactos. Los
-- primeros mensajes en ambos sentidos bastan para saber si hubo respuesta,
-- incluso si tienen la misma fecha o se enviaron desde anuncios distintos.
pares as (
  select
    min(m.created_at) as primer_contacto,
    min(m.created_at) filter (where m.de_user_id < m.para_user_id) as primera_ida,
    min(m.created_at) filter (where m.de_user_id > m.para_user_id) as primera_vuelta
  from public.mensajes m
  join cuentas_vigentes emisor on emisor.id = m.de_user_id
  join cuentas_vigentes receptor on receptor.id = m.para_user_id
  cross join periodo
  where m.de_user_id <> m.para_user_id and m.created_at < periodo.hasta
  group by least(m.de_user_id, m.para_user_id), greatest(m.de_user_id, m.para_user_id)
),
contactos as (
  -- Denominador: pares iniciados en la ventana con siete días completos de
  -- seguimiento. Sólo cuenta la respuesta de la otra persona dentro de la app.
  select
    count(*) as contactos_elegibles,
    count(*) filter (
      where primera_ida <= primer_contacto + interval '168 hours'
        and primera_vuelta <= primer_contacto + interval '168 hours'
    ) as contactos_con_respuesta_7d
  from pares cross join periodo
  where primer_contacto >= periodo.desde
    and primer_contacto <= periodo.hasta - interval '168 hours'
),
-- La fecha del cierre define la cohorte, aunque luego el autor oculte el
-- anuncio. Un cierre sin declaración queda separado de una respuesta «No».
-- El resultado declarado sólo se conoce desde la activación de la pregunta.
-- Los tres recuentos (sí, no y sin respuesta) suman las búsquedas cerradas.
cierres as (
  select
    count(*) as busquedas_cerradas,
    count(*) filter (where r.resultado = 'si') as encontro_por_buscarte,
    count(*) filter (where r.resultado = 'no') as no_encontro_por_buscarte,
    count(*) filter (where r.anuncio_id is null) as sin_respuesta_al_cierre
  from public.anuncios a
  cross join periodo
  left join public.resultados_busquedas r on r.anuncio_id = a.id
  where a.tipo in ('busco','musico')
    and a.resuelto_at >= periodo.desde and a.resuelto_at < periodo.hasta
)
select periodo.desde, periodo.hasta,
  contactos_elegibles, contactos_con_respuesta_7d,
  round(100.0 * contactos_con_respuesta_7d / nullif(contactos_elegibles, 0), 1) as porcentaje_respuesta_7d,
  busquedas_cerradas, encontro_por_buscarte, no_encontro_por_buscarte, sin_respuesta_al_cierre
from periodo cross join contactos cross join cierres;

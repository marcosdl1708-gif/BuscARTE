import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const modulePath = process.env.BUSCARTE_PGLITE_MODULE;
const { PGlite } = await import(modulePath ? pathToFileURL(modulePath).href : '@electric-sql/pglite');
const sql = readFileSync(new URL('./informe-resultados-busquedas.sql', import.meta.url), 'utf8');

test('el informe cuenta pares maduros y cierres declarados, y devuelve totales aun sin datos', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    -- No hay columnas de identidad personal ni de contenido en la réplica.
    create table perfiles(id bigint primary key, baneado boolean, created_at timestamptz);
    create table mensajes(de_user_id bigint, para_user_id bigint, created_at timestamptz);
    create table anuncios(id bigint primary key, tipo text, resuelto_at timestamptz, oculto boolean);
    create table resultados_busquedas(anuncio_id bigint primary key, resultado text);
    -- La ventana argentina debe ser independiente de la zona de la sesión.
    set time zone 'Pacific/Auckland';
    begin read only;
  `);
  const report = async () => {
    const { rows } = await db.query(sql);
    assert.equal(rows.length, 1);
    const { desde, hasta, ...counts } = rows[0];
    const dates = await db.query(`
      select ($1::timestamptz at time zone 'America/Argentina/Buenos_Aires')::time = time '00:00' as medianoche,
        ($2::timestamptz at time zone 'America/Argentina/Buenos_Aires')::date -
        ($1::timestamptz at time zone 'America/Argentina/Buenos_Aires')::date as dias
    `, [desde, hasta]);
    assert.deepEqual(dates.rows[0], { medianoche:true, dias:29 });
    return Object.fromEntries(Object.entries(counts).map(([k,v]) => [k, v === null ? null : Number(v)]));
  };
  assert.deepEqual(await report(), {
    contactos_elegibles:0, contactos_con_respuesta_7d:0, porcentaje_respuesta_7d:null,
    busquedas_cerradas:0, encontro_por_buscarte:0, no_encontro_por_buscarte:0, sin_respuesta_al_cierre:0
  });
  await db.exec(`
    commit;
    begin;
    insert into perfiles select n, false, now() - interval '1 year' from generate_series(1,12) as n;
    update perfiles set baneado=true where id=11;
    update perfiles set created_at=now()+interval '2 days' where id=12;
    insert into mensajes values
      (1,2,now()-interval '480 hours'), (1,2,now()-interval '456 hours'), (2,1,now()-interval '312 hours'),
      (1,3,now()-interval '480 hours'), (3,1,now()-interval '312 hours'+interval '1 second'),
      (4,1,now()-interval '18 days'), (1,4,now()-interval '18 days'),
      (1,5,now()-interval '168 hours'),
      -- Casos fuera de la cohorte: nuevo sin siete días, par antiguo y remitentes no elegibles.
      (1,6,now()-interval '6 days'), (6,1,now()-interval '5 days'),
      (7,1,now()-interval '1 year'), (1,7,now()-interval '15 days'),
      (1,1,now()-interval '11 days'), (11,1,now()-interval '11 days'),
      (1,12,now()-interval '11 days'), (1,33,now()-interval '11 days'), (null,1,now()-interval '11 days'),
      -- El corte excluye mensajes posteriores, aunque se registraron en la réplica.
      (5,1,now()+interval '1 minute');
    insert into anuncios values
      (71,'busco',now()-interval '3 days',true),
      (72,'musico',now()-interval '2 days',false),
      (73,'busco',now()-interval '1 day',false),
      (74,'ofrezco',now()-interval '1 day',false),
      (75,'busco',null,false),
      (76,'busco',now()-interval '50 days',false),
      (77,'busco',now()+interval '1 day',false);
    insert into resultados_busquedas values (71,'si'),(72,'no'),(76,'si');
  `);
  assert.deepEqual(await report(), {
    contactos_elegibles:4, contactos_con_respuesta_7d:2, porcentaje_respuesta_7d:50,
    busquedas_cerradas:3, encontro_por_buscarte:1, no_encontro_por_buscarte:1, sin_respuesta_al_cierre:1
  });
  await db.exec('rollback');
});

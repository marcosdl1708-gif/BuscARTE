import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';

const name=process.env.BUSCARTE_PGLITE_MODULE;
const { PGlite }=await import(name?pathToFileURL(name).href:'@electric-sql/pglite');
const migration=file=>readFileSync(new URL('../supabase/migrations/'+file,import.meta.url),'utf8');

test('vigencia, expiración, reintentos y respuestas a búsquedas cerradas',async t=>{
  const db=new PGlite();
  t.after(()=>db.close());
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    create table anuncios(id bigint primary key,user_id bigint not null,tipo text,estado text default 'activo',
      oculto boolean default false,oculto_at timestamptz,vencido_at timestamptz,
      fecha_evento timestamptz,created_at timestamptz default now());
    create table mensajes(id bigint generated always as identity primary key,de_user_id bigint,para_user_id bigint,anuncio_id bigint,contenido text);
    create table conversaciones(id bigint generated always as identity primary key,user1_id bigint,user2_id bigint,anuncio_id bigint,ultimo_mensaje text,updated_at timestamptz);
    alter table anuncios enable row level security;
    create policy "Leer anuncios publicos" on anuncios for select to anon,authenticated using (oculto=false);
    grant select on anuncios to anon,authenticated;
    grant select,insert,update on all tables in schema public to service_role;
    grant usage on all sequences in schema public to service_role;
    insert into anuncios(id,user_id,tipo,created_at) values
      (1,7,'busco',now()-interval '300 days'),(2,7,'busco',now()-interval '400 days'),
      (3,7,'ofrezco',now()-interval '400 days'),(4,7,'jam',now()-interval '45 days'),
      (5,7,'clases',now()-interval '900 days'),(6,7,'jam',now()-interval '45 days'),
      (7,7,'vende',now()-interval '400 days'),(8,7,'busco',now()),
      (9,7,'busco',now()),(10,7,'musico',now()-interval '400 days'),
      (11,7,'busco',now()-interval '300 days'),(12,7,'busco',now()-interval '300 days');
    update anuncios set fecha_evento=now()+interval '1 day' where id=6;
    update anuncios set oculto=true,oculto_at=now() where id=8;
    update anuncios set estado='pausado' where id=9;`);
  const moderacion=migration('20261015125839_user_blocks_reports.sql');
  await db.exec(moderacion.match(/create function public\.moderacion_lock_par\([\s\S]*?\n\$\$;/)[0]);
  await db.exec(migration('20261202154436_envio_mensajes_idempotente.sql'));
  await db.exec(migration('20261203015532_vigencia_busquedas_artistas.sql'));
  await db.exec(migration('20261203111350_resultado_privado_busquedas.sql'));
  const one=async(query,args=[])=> (await db.query(query,args)).rows[0];
  const change=(ad,user,action)=>one('select * from gestionar_vigencia_busqueda($1,$2,$3)',[ad,user,action]);
  const current=ad=>one('select * from anuncios where id=$1',[ad]);
  for(const role of ['anon','authenticated','service_role']) {
    const {allowed}=await one("select has_function_privilege($1,'gestionar_vigencia_busqueda(bigint,bigint,text)','execute') allowed",[role]);
    assert.equal(allowed,role==='service_role');
  }
  await db.exec('set role service_role');
  for(const [ad,user] of [[1,77],[3,7],[8,7],[9,7],[2,7],[99,7]]) {
    await assert.rejects(change(ad,user,'confirmar_busqueda'),/BUSQUEDA_NO_DISPONIBLE/);
  }
  const original=await current(1);
  const confirmed=await change(1,7,'confirmar_busqueda');
  assert(confirmed.confirmado_at);
  assert.equal(confirmed.resuelto_at,null);
  assert.deepEqual(await change(1,7,'confirmar_busqueda'),confirmed);
  assert.deepEqual((await current(1)).created_at,original.created_at);
  await change(10,7,'confirmar_busqueda'); // Historical type alias.
  await change(11,7,'confirmar_busqueda');
  await db.exec("update anuncios set created_at=now()-interval '400 days' where id=11");
  await db.exec("update anuncios set created_at=now()-interval '500 days', confirmado_at=now()-interval '366 days' where id=12");
  await one('select vencer_anuncios_viejos()');
  const expired=(await db.query("select id from anuncios where estado='vencido' order by id")).rows.map(row=>row.id);
  assert.deepEqual(expired,[2,3,4,7,12]);
  const key=randomUUID();
  const send=(ad,request)=>one("select enviar_mensaje_web(91,7,'Consulta',$1,null,$2) as result",[ad,request]);
  const accepted=await send(1,key);
  assert.equal(accepted.result.nuevo,true);
  const closed=await change(1,7,'resolver_busqueda');
  assert.equal(closed.estado,'resuelto');
  assert(closed.resuelto_at);
  assert.deepEqual(await change(1,7,'resolver_busqueda'),closed);
  await db.exec('reset role; set role anon;');
  assert.equal(await current(1),undefined);
  assert.equal((await current(5)).id,5);
  await db.exec('reset role; set role service_role;');
  assert.deepEqual(await send(1,key),{result:{id:accepted.result.id,nuevo:false}});
  await assert.rejects(send(1,randomUUID()),/BUSQUEDA_RESUELTA/);
  await assert.rejects(db.exec("insert into mensajes(de_user_id,para_user_id,anuncio_id,contenido) values(91,7,1,'Anterior')"),/BUSQUEDA_RESUELTA/);
  assert.equal((await send(null,randomUUID())).result.nuevo,true);
  await assert.rejects(change(1,7,'confirmar_busqueda'),/BUSQUEDA_NO_DISPONIBLE/);
  const manage=(ad,action)=>one('select * from gestionar_anuncio($1,7,$2)',[ad,action]);
  await assert.rejects(manage(1,'republicar'),/BUSQUEDA_NO_DISPONIBLE/);
  await manage(1,'eliminar');
  await assert.rejects(manage(1,'reactivar'),/BUSQUEDA_NO_DISPONIBLE/);
  await assert.rejects(db.exec("update anuncios set estado='activo',oculto=false where id=1"),e=>e.code==='23514');
  await assert.rejects(change(1,7,'resolver_busqueda'),/BUSQUEDA_NO_DISPONIBLE/);
  await assert.rejects(send(1,randomUUID()),/BUSQUEDA_RESUELTA/);
  const oldPublication=(await current(12)).created_at;
  await manage(12,'republicar');
  await one('select vencer_anuncios_viejos()');
  assert.equal((await current(12)).estado,'activo');
  assert.deepEqual((await current(12)).created_at,oldPublication);
  await t.test('el resultado es opcional, privado y solo se guarda con el primer cierre', async()=>{
    const answer=(ad,user,result,action='resolver_busqueda')=>
      one('select * from gestionar_vigencia_busqueda($1,$2,$3,$4)',[ad,user,action,result]);
    const stored=ad=>one('select resultado from resultados_busquedas where anuncio_id=$1',[ad]);
    await db.exec("insert into anuncios(id,user_id,tipo) values (20,7,'busco'),(21,7,'musico'),(22,7,'busco'),(23,7,'busco')");
    for (const role of ['anon','authenticated']) {
      await db.exec('reset role; set role '+role);
      await assert.rejects(stored(20),e=>e.code==='42501');
      await assert.rejects(db.exec("insert into resultados_busquedas values (20,'si')"),e=>e.code==='42501');
      await assert.rejects(answer(20,7,'si'),e=>e.code==='42501');
    }
    await db.exec('reset role; set role service_role');
    for (const invalid of ['tal vez','',null]) {
      await assert.rejects(answer(20,7,invalid),/RESULTADO_INVALIDO/);
    }
    await assert.rejects(answer(20,7,'si','confirmar_busqueda'),/RESULTADO_INVALIDO/);
    for (const [ad,user] of [[20,8],[3,7],[8,7],[9,7],[99,7]]) {
      await assert.rejects(answer(ad,user,'si'),/BUSQUEDA_NO_DISPONIBLE/);
      assert.equal(await stored(ad),undefined);
    }
    assert.equal((await current(20)).estado,'activo');
    const positive=await answer(20,7,'si');
    assert.equal(positive.estado,'resuelto');
    assert.equal('resultado' in positive,false);
    assert.deepEqual(await answer(20,7,'si'),positive);
    assert.deepEqual(await answer(20,7,'no'),positive);
    assert.deepEqual(await change(20,7,'resolver_busqueda'),positive);
    assert.deepEqual(await stored(20),{resultado:'si'});
    await answer(21,7,'no');
    assert.deepEqual(await stored(21),{resultado:'no'});
    const skipped=await change(22,7,'resolver_busqueda');
    assert.deepEqual(await answer(22,7,'si'),skipped);
    assert.equal(await stored(22),undefined);

    // Inject a write failure to prove the close cannot outlive its failed answer.
    await db.exec('reset role; alter table resultados_busquedas add constraint fixture_falla check (anuncio_id<>23); set role service_role');
    await assert.rejects(answer(23,7,'si'),e=>e.code==='23514');
    assert.equal((await current(23)).estado,'activo');
    assert.equal((await current(23)).resuelto_at,null);
    await db.exec('reset role; delete from anuncios where id=20; set role service_role');
    assert.equal(await stored(20),undefined);
  });
  await db.exec(`reset role;
    create function exigir_terminos_web(bigint) returns void language plpgsql as $$
      begin raise exception 'TERMS_REQUIRED'; end $$;
    create trigger terminos_anuncio_write before insert or update on public.anuncios
      for each row execute function public.terminos_guardar_anuncio_web();
    set role service_role;`);
  await db.exec("update anuncios set estado='activo' where id=9");
  await assert.rejects(change(9,7,'confirmar_busqueda'),/TERMS_REQUIRED/);
  assert.equal((await change(9,7,'resolver_busqueda')).estado,'resuelto');
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const moduleName = process.env.BUSCARTE_PGLITE_MODULE;
const { PGlite } = await import(moduleName ? pathToFileURL(moduleName).href : '@electric-sql/pglite');
const migration = readFileSync(new URL('../supabase/migrations/20261202154436_envio_mensajes_idempotente.sql',import.meta.url),'utf8');
const moderation = readFileSync(new URL('../supabase/migrations/20261015125839_user_blocks_reports.sql',import.meta.url),'utf8');
const lock = moderation.match(/create function public\.moderacion_lock_par\([\s\S]*?\n\$\$;/)[0];

test('atomic send creates one message, queue event and conversation across retries',async t=>{
  const db = new PGlite();
  t.after(()=>db.close());
  await db.exec(`create role anon; create role authenticated; create role service_role;
    create table mensajes(id bigint generated always as identity primary key, de_user_id bigint,para_user_id bigint,anuncio_id bigint,contenido text);
    create table conversaciones(id bigint generated always as identity primary key,user1_id bigint,user2_id bigint,anuncio_id bigint,ultimo_mensaje text,updated_at timestamptz);
    create table outbox(id bigint);
    create function enqueue_fixture() returns trigger language plpgsql as $$begin insert into public.outbox values(new.id); return new; end$$;
    create trigger after_message after insert on mensajes for each row execute function enqueue_fixture();
    insert into mensajes(de_user_id,para_user_id,contenido) values(20,30,'historical');
    insert into conversaciones(user1_id,user2_id,ultimo_mensaje) values(20,30,'historical');
    grant select,insert,update on all tables in schema public to service_role;
    grant usage on all sequences in schema public to service_role;`);
  await db.exec(lock);
  await db.exec(migration);
  const firstRow=async(sql,args=[]) => (await db.query(sql,args)).rows[0];
  for(const role of ['anon','authenticated','service_role']) {
    const rights=await firstRow("select has_function_privilege($1,'public.enviar_mensaje_web(bigint,bigint,text,bigint,bigint,uuid)','EXECUTE') allowed",[role]);
    assert.equal(rights.allowed,role==='service_role');
  }
  await db.exec('set role service_role;');
  const send=async(from,to,text,ad,conv,key)=> (await firstRow('select enviar_mensaje_web($1,$2,$3,$4,$5,$6) as sent',[from,to,text,ad,conv,key])).sent;
  const counts=()=>firstRow('select (select count(*)::int from mensajes) messages,(select count(*)::int from conversaciones) threads,(select count(*)::int from outbox) notices');
  const key=randomUUID();
  const first=await send(1,2,'Primero',77,null,key);
  assert.equal(first.nuevo,true);
  assert.deepEqual(await send(1,2,'Primero',77,null,key),{id:first.id,nuevo:false});
  assert.deepEqual(await counts(),{messages:2,threads:2,notices:2});
  await assert.rejects(send(1,2,'Otro texto',77,null,key),e=>e.code==='22023');
  const conv=await firstRow('select id from conversaciones where user1_id=1');
  await assert.rejects(send(1,2,'Fuera de contexto',null,1,randomUUID()),e=>e.code==='22023');
  await send(2,1,'Respuesta',null,conv.id,randomUUID());
  const summary=await firstRow('select anuncio_id,ultimo_mensaje from conversaciones where id=$1',[conv.id]);
  assert.equal(String(summary.anuncio_id),'77');assert.equal(summary.ultimo_mensaje,'Respuesta');
  await send(1,2,'Primero',77,null,key);
  assert.equal((await firstRow('select ultimo_mensaje from conversaciones where id=$1',[conv.id])).ultimo_mensaje,'Respuesta');
  await db.exec("reset role; alter table conversaciones add constraint fixture_failure check (ultimo_mensaje<>'Fallo'); set role service_role;");
  const pending=randomUUID(),before=await counts();
  await assert.rejects(send(1,2,'Fallo',null,null,pending),e=>e.code==='23514');
  assert.deepEqual(await counts(),before);
  await db.exec('reset role; alter table conversaciones drop constraint fixture_failure; set role service_role;');
  assert.equal((await send(1,2,'Fallo',null,null,pending)).nuevo,true);
  assert.equal((await firstRow("select request_id from mensajes where contenido='historical'")).request_id,null);
});

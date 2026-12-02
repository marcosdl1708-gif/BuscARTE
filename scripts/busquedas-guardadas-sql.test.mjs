import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import {normalizeDisciplines} from '../netlify/lib/disciplinas.mjs';
const {PGlite}=await import(process.env.BUSCARTE_PGLITE_MODULE ? pathToFileURL(process.env.BUSCARTE_PGLITE_MODULE).href : '@electric-sql/pglite');
const migration=readFileSync(new URL('../supabase/migrations/20261202172033_busquedas_guardadas_novedades.sql',import.meta.url),'utf8');

test('criterios privados, coincidencias únicamente nuevas y resumen quincenal con consentimiento',async t=>{
 const db=new PGlite();t.after(()=>db.close());
 await db.exec(`create role anon;create role authenticated;create role service_role bypassrls;
 create table perfiles(id bigint primary key,nombre text,rubro text default 'musica',ciudad text,barrio text,
  instrumento text,baneado boolean default false,tipo_cuenta text default 'artista',disciplinas jsonb,campos_especificos jsonb,created_at timestamptz default now());
 create table anuncios(id bigint primary key,user_id bigint,titulo text,tipo text default 'busco',estado text default 'activo',
  zona text,oculto boolean,rubro text,rubro_buscado text,instrumentos text,tags text,campos_especificos jsonb,created_at timestamptz default now(),fecha_evento timestamptz);
 create table bloqueos_usuarios(actor_id bigint,otro_id bigint);
 create table consent(actor bigint primary key,enabled boolean,since timestamptz);
 create table digest(actor bigint,key text,latest timestamptz,primary key(actor,key));
 create function push_enabled(bigint,text) returns boolean language sql as 'select coalesce((select enabled from public.consent where actor=$1),false)';
 create function push_digest_since(bigint) returns timestamptz language sql as 'select since from public.consent where actor=$1';
 create function push_enqueue_digest(bigint,text,timestamptz) returns int language plpgsql as $$ begin
  insert into public.digest values ($1,$2,$3) on conflict do nothing; return case when found then 1 else 0 end;end $$;
 grant select on perfiles,anuncios,bloqueos_usuarios,consent to service_role;
 grant select,insert on digest to service_role;
 insert into perfiles(id,nombre) values (1,'Dueño'),(2,'Autor'),(3,'Bloqueado'),(4,'Baneado');
 update perfiles set baneado=true where id=4;
 insert into consent values (1,true,now()-interval '20 days'),(2,false,null);`);
 await db.exec(migration);
 const sql=(q,args=[])=>db.query(q,args).then(x=>x.rows);
 const save=(who,kind,rubro,rol,zona,tipo='')=>sql('select busqueda_guardar($1,$2,$3,$4,$5,$6) as id',[who,kind,rubro,rol,zona,tipo]).then(rows=>rows[0].id);
 assert.equal((await sql("select has_table_privilege('anon','busquedas_guardadas','SELECT') yes"))[0].yes,false);
 assert.equal((await sql("select has_function_privilege('authenticated','busqueda_coincidencias(bigint,timestamptz,timestamptz,bigint)','EXECUTE') yes"))[0].yes,false);
 await db.exec('set role service_role');
 assert.equal(await save(2,'perfiles','musica','Bajo','CABA'),null);
 const artist=await save(1,'perfiles','musica','Bajo','CABA');
 assert.equal(await save(1,'perfiles','musica',' bajo ','caba'),artist);
 const ad=await save(1,'anuncios','musica','Bajo','CABA','busco');
 await save(1,'anuncios','musica','','CABA','busco');
 const circo=await save(1,'perfiles','circo','Acróbata','');
 await db.exec(`reset role;
 update busquedas_guardadas set created_at=now()-interval '16 days';update busquedas_resumen set checked_through=now()-interval '16 days',next_check=now()-interval '1 day';
 insert into perfiles(id,nombre,instrumento,ciudad,created_at) values (11,'Primera','Bajo','Buenos Aires (CABA)',now()-interval '3 days'),(12,'Del conurbano','Bajo','Gran Buenos Aires',now()-interval '2 days'),(13,'Histórica','Bajo','CABA',now()-interval '30 days');
 insert into bloqueos_usuarios values (3,1);
 insert into anuncios(id,user_id,titulo,instrumentos,zona,created_at) values
  (21,2,'Coincide','Bajo, Guitarra','Palermo, CABA',now()-interval '1 day'),
  (22,1,'Propio','Bajo','CABA',now()),(23,2,'Sin zona','Bajo',null,now()),(24,2,'Viejo','Bajo','CABA',now()-interval '19 days'),
  (25,3,'Bloqueado','Bajo','CABA',now()),(26,4,'Baneado','Bajo','CABA',now()),(27,2,'Oculto','Bajo','CABA',now());
 update anuncios set oculto=true where id=27;
 `);
 // Build exactly the current production v1 envelope with independent primary and secondary details.
 for (const [id,danza,circoRol] of [[19,'Docente','Acrobata'],[20,'Acróbata','Malabarista']]) {
   const details=normalizeDisciplines({version:1,selected:['danza','circo'],details:{
     danza:{campos_especificos:{rol:[danza]}},circo:{campos_especificos:{especialidad:[circoRol]}}
   }},'danza');
   await db.query('insert into perfiles(id,nombre,rubro,campos_especificos,disciplinas) values($1,$2,$3,$4::jsonb,$5::jsonb)',
     [id,'Perfil multidisciplinario','danza',JSON.stringify(details.details.danza.campos_especificos),JSON.stringify(details)]);
 }
 await db.exec('set role service_role');
 const matches=()=>sql("select id from busqueda_coincidencias(1,'-infinity',now()) order by id");
 assert.deepEqual((await matches()).map(x=>Number(x.id)),[11,19,21]);
 assert.deepEqual((await sql("select id from busqueda_coincidencias(1,'-infinity',now(),$1)",[ad])).map(x=>Number(x.id)),[21]);
 assert.equal((await sql('select buscarte_planificar_resumenes() n'))[0].n,1);
 assert.equal((await sql('select buscarte_planificar_resumenes() n'))[0].n,0);
 await db.exec("reset role;update busquedas_resumen set next_check=now()-interval '1 hour';set role service_role;");
 assert.equal((await sql('select buscarte_planificar_resumenes() n'))[0].n,0,'sin nuevas coincidencias');
 await sql('select busqueda_quitar(2,$1)',[circo]);
 assert.equal((await matches()).length,3);
 await sql('select busqueda_quitar(1,$1)',[circo]);
 assert.deepEqual((await matches()).map(x=>Number(x.id)),[11,21]);
 await db.exec("reset role;delete from perfiles where id=1");
 assert.equal((await sql('select count(*)::int n from busquedas_guardadas'))[0].n,0);
 assert.equal((await sql('select count(*)::int n from busquedas_resumen'))[0].n,0);
});

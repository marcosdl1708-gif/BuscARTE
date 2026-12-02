import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
const {PGlite}=await import(process.env.BUSCARTE_PGLITE_MODULE?pathToFileURL(process.env.BUSCARTE_PGLITE_MODULE).href:'@electric-sql/pglite');
const migration=name=>readFileSync(new URL('../supabase/migrations/'+name,import.meta.url),'utf8');
const base=migration('20261202172016_web_push_por_sesion.sql');
const change=migration('20261202211730_avisos_actividad_quincenal.sql');
const endpoint='https://fcm.googleapis.com/fcm/send/a';
const both=['messages','activity'];
const credential=(session,url)=>createHash('sha256').update(session+':'+url).digest('hex');

test('consentimiento, transición y entrega quincenal sin ninguna búsqueda ni correo',async t=>{
  const db=new PGlite(); t.after(()=>db.close());
  const val=async(sql,values=[])=>(await db.query(sql,values)).rows[0]?.v;
  const control=(action,{account=1,session='one',url=endpoint,channel=null,offered=both,keys={auth:'a',p256dh:'p'},conv=null,muted=null}={})=>{
    const subscribing=['subscribe','subscribe_available'].includes(action);
    const args=[account,session,action,channel,url,subscribing?JSON.stringify({endpoint:url,keys}):null,conv,muted];
    if(action==='subscribe_available' || (action==='subscribe' && channel==='activity'))
      args.push(action==='subscribe_available'?offered:null,credential(session,url),null);
    return val('select public.push_control('+args.map((_,i)=>'$'+(i+1)).join(',')+') v',args);
  };
  const schedule=()=>val('select public.push_plan_activity() v');
  const claim=()=>val('select public.push_claim() v');
  const markDue=()=>db.exec("update push_devices set activity_since=now()-interval '68 days',activity_next_at=now()-interval '53 days' where activity_since is not null");
  const finish=j=>db.query("select push_finish($1,$2,'sent',60)",[j.id,j.lease]);
  const adVariant=()=>val("select push_activity_variant(1,now()-interval '16 days') v");
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create table perfiles(id bigint primary key,password text,baneado boolean,tipo_cuenta text,bio text,
      nombre text default 'Nombre',foto_url text default 'https://example.org/foto.jpg');
    create table sesiones_web(token_hash text primary key,perfil_id bigint,expires_at timestamptz,password_fingerprint text);
    create table mensajes(id bigint primary key,de_user_id bigint,para_user_id bigint,leido boolean default false);
    create table conversaciones(id bigint primary key,user1_id bigint,user2_id bigint,updated_at timestamptz);
    create table bloqueos_usuarios(actor_id bigint,otro_id bigint);
    create table anuncios(id bigint primary key,user_id bigint,oculto boolean,estado text,tipo text,created_at timestamptz,fecha_evento timestamptz);
    insert into perfiles values(1,'pwd',false,'artista',''),(2,'pwd',false,'artista','bio'),(3,'pwd',false,'visitante','');
    insert into sesiones_web select t,i,now()+interval '2 days',encode(sha256(convert_to('pwd','UTF8')),'hex')
      from (values('one',1),('oneElse',1),('two',2),('three',3)) as s(t,i);
    insert into conversaciones values(15,1,2,now());
    grant all on all tables in schema public to service_role;`);
  await db.exec(base);
  await db.exec("set role service_role; update push_rollout set mode='all'");
  // Existing message subscriber, saved-search-only subscriber, and a queued
  // digest enter the migration as they existed before this feature.
  await control('subscribe',{channel:'messages'});
  const legacy={account:2,session:'two',url:endpoint+'2'};
  await control('subscribe',{...legacy,channel:'digest'});
  assert.equal(await val("select push_enqueue_digest(2,'legacy') v"),1);
  await control('mute',{conv:15,muted:true});
  const original=await val("select messages_since::text v from push_devices where perfil_id=1");
  await db.exec('reset role');
  await db.exec(change);
  const rpc='push_control(bigint,text,text,text,text,jsonb,bigint,boolean,text[],text,text)';
  for(const role of ['anon','authenticated']) {
    for(const signature of [rpc,'push_plan_activity()','push_activity_variant(bigint,timestamptz)',
      'push_public_activity(text,text,text,boolean)','push_installation_login(text,text,text)'])
      assert.equal(await val('select has_function_privilege($1,$2,\'execute\') v',[role,signature]),false);
    assert.equal(await val('select has_table_privilege($1,\'push_declines\',\'select\') v',[role]),false);
  }
  await db.exec('set role service_role');
  assert.equal((await control('status')).available.activity,false);
  assert.equal(await val("select push_enabled(2,'digest') v"),true,'búsquedas permanecen accesibles');
  assert.equal(await val("select push_enqueue_digest(2,'otra') v"),0);
  assert.equal(await val('select push_digest_since(2) v'),null);
  assert.equal(await claim(),null,'un digest preexistente nunca se entrega');
  assert.equal(await schedule(),0);
  assert.deepEqual((await control('status',legacy)).declined,{messages:true,activity:false});
  assert.equal((await control('status',{conv:15})).muted,true);
  await db.exec("update push_rollout set mode='pilot' where channel='activity'; insert into push_pilots values (1,'activity')");
  await assert.rejects(control('subscribe_available',{...legacy,offered:['activity']}),/UNAVAILABLE/);
  await assert.rejects(control('subscribe_available',{offered:[]}),/CHANNEL/);
  await assert.rejects(control('subscribe_available',{offered:['digest']}),/CHANNEL/);
  await assert.rejects(control('subscribe_available',{session:'two'}),/SESSION/);
  await assert.rejects(control('subscribe_available',{session:'oneElse'}),/SUBSCRIPTION/);
  await assert.rejects(control('subscribe_available',{keys:{auth:'changed',p256dh:'p'}}),/SUBSCRIPTION/);
  await control('subscribe_available',{offered:['messages']});
  assert.equal((await control('status')).enabled.activity,false,'un flag nuevo no amplía el texto aceptado');
  const opted=await control('subscribe_available');
  assert.deepEqual(opted.enabled,{messages:true,activity:true,digest:false});
  const due=()=>val("select activity_next_at::text v from push_devices where perfil_id=1");
  const firstDue=await due();
  await control('subscribe_available');
  assert.equal(await due(),firstDue);
  assert.equal(await val("select messages_since::text v from push_devices where perfil_id=1"),original);
  assert.equal(await val("select activity_next_at-activity_since=interval '15 days' v from push_devices where perfil_id=1"),true);
  assert.equal(await schedule(),0);
  await markDue();
  assert.equal(await schedule(),1); assert.equal(await schedule(),0,'sin envíos acumulados de meses perdidos');
  let j=await claim();
  assert.deepEqual(j.payload,{kind:'activity',accountId:'1',variant:'profile'});
  assert.equal(await claim(),null,'alquiler impide entrega doble');
  await db.query("select push_finish($1,$2,'retry',120)",[j.id,j.lease]);
  assert.equal(await claim(),null);
  await db.exec("update push_jobs set available_at=now() where channel='activity'");
  j=await claim(); assert.equal(j.attempt,2); await finish(j); assert.equal(await claim(),null);
  await db.exec("update perfiles set bio='Mi biografía' where id=1");
  assert.equal(await adVariant(),'explore');
  await db.exec("insert into anuncios values(1,2,false,'activo','busco',now()-interval '1 day',null)");
  assert.equal(await adVariant(),'news');
  await db.exec("update perfiles set foto_url=null where id=1");
  assert.equal(await adVariant(),'news','primera quincena, con novedades verificadas');
  assert.equal(await val("select push_activity_variant(1,now()-interval '31 days') v"),'profile','segunda quincena alterna foto pendiente y anuncios');
  await db.exec("update perfiles set tipo_cuenta='visitante' where id=1");
  assert.equal(await val("select push_activity_variant(1,now()-interval '31 days') v"),'news','visitantes no reciben invitación de completar');
  await db.exec("update perfiles set tipo_cuenta='artista',foto_url='https://example.org/a.jpg' where id=1");
  for(const [sql,restore] of [
    ["update anuncios set oculto=true","update anuncios set oculto=false"],
    ["update anuncios set estado='cerrado'","update anuncios set estado='activo'"],
    ["update anuncios set user_id=1","update anuncios set user_id=2"],
    ["insert into bloqueos_usuarios values(2,1)","delete from bloqueos_usuarios"],
    ["update perfiles set baneado=true where id=2","update perfiles set baneado=false where id=2"],
    ["update anuncios set created_at=now()-interval '16 days'","update anuncios set created_at=now()-interval '1 day'"],
    ["update anuncios set tipo='jam',fecha_evento=now()-interval '2 days'","update anuncios set tipo='busco',fecha_evento=null"]
  ]) {
    await db.exec(sql); assert.equal(await adVariant(),'explore',sql); await db.exec(restore);
  }
  await markDue(); assert.equal(await schedule(),1);
  await db.exec("delete from push_pilots where channel='activity'");
  assert.equal(await claim(),null);
  await db.exec("insert into push_pilots values(1,'activity')");
  j=await claim(); assert.deepEqual(j.payload,{kind:'activity',accountId:'1',variant:'news'}); await finish(j);
  await control('disable',{channel:'messages'});
  assert.deepEqual((await control('subscribe_available')).enabled,{messages:false,activity:true,digest:false});
  await control('disable',{channel:'activity'});
  const revoked=await control('subscribe_available',{url:endpoint+'rotado'});
  assert.deepEqual(revoked.declined,{messages:true,activity:true});
  assert.deepEqual(revoked.enabled,{messages:false,activity:false,digest:false});
  assert.equal(await val('select count(*)::int v from push_devices where perfil_id=1'),0);
  assert.equal((await control('status',{url:null})).declined.messages,true);
  assert.equal((await control('status',{session:'oneElse',url:endpoint+'otro'})).declined.messages,false);
  await control('subscribe',{channel:'activity'}); await control('subscribe_available');
  assert.equal((await control('status')).enabled.messages,false);
  await control('subscribe',{channel:'messages'});
  await db.exec('insert into mensajes values(1,2,1,false)');
  assert.equal(await claim(),null,'silencio de conversación preservado');
  await control('mute',{conv:15,muted:false});
  await db.exec('insert into mensajes values(2,2,1,false)');
  j=await claim(); assert.deepEqual(j.payload,{kind:'messages',accountId:'1',conversationId:'15'}); await finish(j);
  for(let i=1;i<=9;i++) await control('subscribe_available',{url:endpoint+'extra'+i});
  await assert.rejects(control('subscribe_available',{url:endpoint+'once'}),/DEVICE_LIMIT/);
  await control('disable',{channel:'activity'});
  await db.exec("delete from sesiones_web where token_hash='one'");
  assert.equal(await val('select count(*)::int v from push_devices where perfil_id=1'),0);
  const sameBrowser=await control('subscribe_available',{session:'oneElse'});
  assert.equal(sameBrowser.declined.activity,true,'un reingreso con el mismo endpoint respeta la baja');
  assert.equal(sameBrowser.enabled.activity,false);

  const activeGrant=credential('oneElse',endpoint);
  const limited=(grant=activeGrant,url=endpoint,session=null,disable=false)=>
    val('select push_public_activity($1,$2,$3,$4) v',[grant,url,session,disable]);
  const boundary=(grant,next,previous=null)=>val('select push_installation_login($1,$2,$3) v',[grant,next,previous]);
  await control('subscribe',{session:'oneElse',channel:'activity'});
  assert.equal(await limited(),true);
  assert.equal(await limited('no such credential'),false);
  assert.equal(await limited(activeGrant,endpoint+'another'),false);
  assert.equal(await limited(activeGrant,endpoint,'three'),false);

  // Simulate day 45, including the natural cleanup used by limitar_operacion_web.
  await db.exec("update sesiones_web set expires_at=now()-interval '15 days' where token_hash='oneElse'");
  await markDue();
  assert.equal(await schedule(),1);
  j=await claim();assert.deepEqual(j.payload,{kind:'activity_public',variant:'explore'});await finish(j);
  await db.exec("delete from sesiones_web where token_hash='oneElse'");
  assert.equal(await limited(),true);
  assert.equal(await val('select session_hash v from push_devices where activity_grant=$1',[activeGrant]),null);
  await db.exec('insert into mensajes values(3,2,1,false)');
  assert.equal(await claim(),null);
  // Day 60, with no session record at all, still yields a generic reminder.
  await markDue();assert.equal(await schedule(),1);j=await claim();
  assert.deepEqual(j.payload,{kind:'activity_public',variant:'explore'});await finish(j);
  assert.equal(await limited(activeGrant,endpoint,null,true),false);
  assert.equal(await limited(),false);assert.equal(await schedule(),0);
  const createSession=(sid,actor)=>db.query("insert into sesiones_web values ($1,$2,now()+interval '30 days',encode(sha256(convert_to('pwd','UTF8')),'hex'))",[sid,actor]);
  async function optedSession(sid) {
    await createSession(sid,1);
    await control('subscribe',{session:sid,channel:'activity'});
    return credential(sid,endpoint);
  }
  const signedOut=await optedSession('beforeLogout');
  await db.exec("update sesiones_web set expires_at=now()-interval '2 days' where token_hash='beforeLogout'; delete from sesiones_web where token_hash='beforeLogout'");
  assert.equal(await boundary(signedOut,null),false);assert.equal(await limited(signedOut),false);
  const switching=await optedSession('beforeSwitch');
  assert.equal(await boundary(switching,'three','beforeSwitch'),false);
  assert.equal(await limited(switching),false);assert.equal(await val("select count(*)::int v from sesiones_web where token_hash='beforeSwitch'"),0);
  const renewing=await optedSession('beforeRenewal');
  await createSession('renewed',1);
  assert.equal(await boundary(renewing,'renewed','beforeRenewal'),true);
  assert.equal(await limited(renewing,endpoint,'renewed'),true);
  assert.equal((await control('status',{session:'renewed'})).enabled.messages,false);
  await control('subscribe',{session:'renewed',channel:'messages'});
  assert.equal(await val('select activity_resume_messages v from push_devices where activity_grant=$1',[renewing]),true);
  await db.exec("update sesiones_web set expires_at=now()-interval '15 days' where token_hash='renewed'; delete from sesiones_web where token_hash='renewed'; insert into mensajes values(7,2,1,false)");
  assert.equal(await claim(),null);
  await createSession('backAgain',1);
  assert.equal(await boundary(renewing,'backAgain'),true);
  assert.equal((await control('status',{session:'backAgain'})).enabled.messages,true,'retoma desde el nuevo ingreso del titular, sólo si lo había elegido');
  assert.equal(await claim(),null,'ningún mensaje histórico de la pausa');
  await db.exec('insert into mensajes values(8,2,1,false)');
  j=await claim();assert.deepEqual(j.payload,{kind:'messages',accountId:'1',conversationId:'15'});await finish(j);
  await control('disable',{session:'backAgain',channel:'messages'});
  await createSession('afterOptOut',1);
  assert.equal(await boundary(renewing,'afterOptOut','backAgain'),true);
  assert.equal((await control('status',{session:'afterOptOut'})).enabled.messages,false,'una baja impide restaurar');
  await db.exec("update perfiles set password='new' where id=1");
  assert.equal(await limited(renewing),false); await assert.rejects(control('subscribe_available',{session:'afterOptOut'}),/SESSION/);
  await db.exec("update perfiles set password='pwd' where id=1");
  assert.equal(await limited(renewing),false,'cambiar y restaurar clave no reactiva');
  const banned=await optedSession('beforeBan');
  await db.exec("update perfiles set baneado=true where id=1; update perfiles set baneado=false where id=1");
  assert.equal(await limited(banned),false);
  const removed=await optedSession('beforeDelete');
  await db.exec("delete from perfiles where id=1");
  assert.equal(await limited(removed),false);
});

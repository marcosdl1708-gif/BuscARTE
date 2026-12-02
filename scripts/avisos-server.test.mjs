import test from 'node:test';
import assert from 'node:assert/strict';
import {createECDH,createHash,randomBytes} from 'node:crypto';
import {generateVAPIDKeys} from 'web-push';
import avisos from '../netlify/functions/avisos.mjs';
import sessionRoute from '../netlify/functions/sesion.mjs';
import {startSession} from '../netlify/lib/session.mjs';
import {pushEndpoint,validSubscription,pushConfig,dispatchPush} from '../netlify/lib/push-runtime.mjs';

const subject='mailto:buscarte.webmail@gmail.com';
const vapid={...generateVAPIDKeys(),subject};
const key=createECDH('prime256v1');key.generateKeys();
const subscription={endpoint:'https://fcm.googleapis.com/fcm/send/local:test',keys:{
  auth:randomBytes(16).toString('base64url'),p256dh:key.getPublicKey().toString('base64url')
}};
test('los destinos de entrega y claves están delimitados al servicio compatible',()=>{
  assert.deepEqual(validSubscription({...subscription,expirationTime:null}),subscription);
  for(const endpoint of ['http://fcm.googleapis.com/fcm/send/test','https://fcm.googleapis.com.example.com/fcm/send/x',
    'https://fcm.googleapis.com@localhost/fcm/send/test','https://fcm.googleapis.com:8443/fcm/send/x',
    'https://fcm.googleapis.com/fcm/send/x?next=http://localhost','https://fcm.googleapis.com/v1/projects/fixture/messages:send',
    'https://127.0.0.1/fcm/send/x','https://updates.push.services.mozilla.com/admin'])assert.equal(pushEndpoint(endpoint),'');
  assert.ok(pushEndpoint('https://fcm.googleapis.com/wp/a_3'));
  assert.ok(pushEndpoint('https://updates.push.services.mozilla.com/wpush/v2/eyJ_dGVzdA=='));
  assert.equal(validSubscription({...subscription,keys:{auth:'bad',p256dh:subscription.keys.p256dh}}),null);
  assert.equal(validSubscription({...subscription,keys:{...subscription.keys,p256dh:Buffer.alloc(65,4).toString('base64url')}}),null);
  assert.equal(pushConfig(()=>''),null);
  assert.equal(pushConfig(k=>k.endsWith('PRIVATE_KEY')?generateVAPIDKeys().privateKey:vapid.publicKey),null);
  assert.deepEqual(pushConfig(k=>k.endsWith('PRIVATE_KEY')?vapid.privateKey:vapid.publicKey),vapid);
});
test('la entrega cifra el contenido y sólo usa proveedores simulados; respuesta fallida termina o se reintenta',async t=>{
  const initial=globalThis.fetch;t.after(()=>{globalThis.fetch=initial});
  const payload={kind:'messages',accountId:'9',conversationId:'12'};
  const job={id:'11',lease:'uuid',attempt:1,subscription,payload};
  const makeRpc=(item,results)=>async(name,body)=>{
    if(name==='push_claim'){if(!item)return null;const next=item;item=null;return next;}
    assert.equal(name,'push_finish');results.push(body);
  };
  const results=[];
  globalThis.fetch=async(url,init)=>{
    assert.equal(url,subscription.endpoint); assert.equal(init.redirect,'error');assert.equal(init.method,'POST');
    const headers=new Headers(init.headers);
    assert.match(headers.get('authorization'),/^vapid t=/i);assert.equal(headers.get('content-encoding'),'aes128gcm');
    assert.equal(headers.get('topic').length,32);assert.equal(headers.get('ttl'),'3600');
    assert.ok(init.body.length>JSON.stringify(payload).length);
    assert.equal(Buffer.from(init.body).includes(Buffer.from('conversationId')),false);
    return new Response(null,{status:201});
  };
  await dispatchPush({config:vapid,rpc:makeRpc(job,results)});
  assert.equal(results[0].p_outcome,'sent');
  const activity={kind:'activity',accountId:'9',variant:'explore'};
  globalThis.fetch=async(url,init)=>{
    assert.equal(url,subscription.endpoint);
    const headers=new Headers(init.headers);
    assert.equal(headers.get('ttl'),'86400');assert.equal(headers.get('urgency'),'normal');
    assert.ok(init.body.length>JSON.stringify(activity).length);
    assert.equal(Buffer.from(init.body).includes(Buffer.from('explore')),false);
    return new Response(null,{status:201});
  };
  await dispatchPush({config:vapid,rpc:makeRpc({...job,payload:activity},results)});
  assert.equal(results.at(-1).p_outcome,'sent');
  await dispatchPush({config:vapid,rpc:makeRpc({...job,payload:{kind:'digest',accountId:'9'}},results),
    transport:()=>assert.fail('no debe enviar el resumen retirado')});
  assert.equal(results.at(-1).p_outcome,'failed');
  await dispatchPush({config:vapid,rpc:makeRpc({...job,payload:{kind:'activity_public',variant:'explore',accountId:'9'}},results),
    transport:()=>assert.fail('un aviso público nunca puede llevar identidad')});
  assert.equal(results.at(-1).p_outcome,'failed');
  for(const [status,outcome] of [[410,'gone'],[404,'gone'],[400,'failed'],[429,'retry'],[503,'retry']]){
    await dispatchPush({config:vapid,rpc:makeRpc(job,results),transport:async()=>({status,retryAfter:'300'})});
    assert.equal(results.at(-1).p_outcome,outcome);
    if(outcome==='retry') assert.equal(results.at(-1).p_retry,300);
  }
  await dispatchPush({config:null,rpc:()=>assert.fail('no active VAPID')});
});

test('el endpoint exige la sesión correcta, consentimiento del canal y origen antes de modificar',async t=>{
  const oldFetch=globalThis.fetch;
  for(const [name,value] of Object.entries({SUPABASE_SERVICE_ROLE_KEY:'sb_secret_'+'X'.repeat(30),WEB_PUSH_PUBLIC_KEY:vapid.publicKey,WEB_PUSH_PRIVATE_KEY:vapid.privateKey})){
    const previous=process.env[name];process.env[name]=value;
    t.after(()=>{if(previous===undefined)delete process.env[name];else process.env[name]=previous;});
  }
  t.after(()=>{globalThis.fetch=oldFetch});
  const sha=s=>createHash('sha256').update(s).digest('hex');
  const token='A'.repeat(43), calls=[];
  const publicCalls=[];
  globalThis.fetch=async(url,init)=>{
    const u=new URL(url);assert.equal(u.host,'xiaanchoanxmampegoay.supabase.co');
    if(u.pathname.endsWith('sesiones_web'))return Response.json([{perfil_id:9,password_fingerprint:sha('hashed_password')}]);
    if(u.pathname.endsWith('perfiles'))return Response.json([{id:9,password:'hashed_password',baneado:false}]);
    if(u.pathname.endsWith('limitar_operacion_web'))return Response.json(true);
    if(u.pathname.endsWith('push_public_activity')){
      const body=JSON.parse(init.body);publicCalls.push(body);
      return Response.json(!body.p_disable);
    }
    if(u.pathname.endsWith('push_control')){
      const body=JSON.parse(init.body);calls.push(body);
      return Response.json({userId:'9',enabled:{messages:true,activity:body.p_action==='subscribe_available',digest:false},
        available:{messages:true,activity:true,digest:false},declined:{messages:false,activity:false},muted:false});
    }
    throw Error('unexpected fixture');
  };
  const make=(body,extra={},cookie=true)=>new Request('https://buscarte.com.ar/.netlify/functions/avisos',{
    method:'POST',headers:{origin:'https://buscarte.com.ar','content-type':'application/json','x-buscarte-account':'9',
      'x-nf-client-connection-ip':'192.0.2.1',...(cookie?{cookie:'__Host-ba_session='+token}:{}),...extra},body:JSON.stringify(body)});
  const body={action:'subscribe',subscription,channel:'messages'};
  assert.equal((await avisos(make(body,{origin:'https://elsewhere.example'}))).status,403);
  assert.equal((await avisos(make(body,{},false))).status,401);
  assert.equal((await avisos(make(body,{'x-buscarte-account':'8'}))).status,409);
  assert.equal((await avisos(make({...body,channel:'unknown'}))).status,400);
  assert.equal(calls.length,0);
  const r=await avisos(make(body));
  assert.equal(r.status,200); const result=await r.json();assert.equal(result.publicKey,vapid.publicKey);
  assert.deepEqual(result.enabled,{messages:true,activity:false,digest:false});assert.equal(result.privateKey,undefined);
  assert.equal(calls[0].p_actor,'9');assert.equal(calls[0].p_session,sha(token));
  assert.deepEqual(calls[0].p_subscription,subscription);
  assert.equal((await avisos(make({action:'mute',conversation:'22',muted:true}))).status,200);
  assert.equal(calls.at(-1).p_conversation,'22');
  const both={action:'subscribe_available',channels:['messages','activity'],subscription};
  const before=calls.length;
  for(const invalid of [{...both,channel:'messages'},{...both,conversation:'1'},{...both,channels:[]},{...both,channels:['digest']},
      {...both,channels:['messages','messages']},{...both,channels:null},{...both,subscription:{}}])
    assert.equal((await avisos(make(invalid))).status,400);
  assert.equal((await avisos(make(both,{'x-buscarte-account':'7'}))).status,409);
  assert.equal((await avisos(make(both,{},false))).status,401);
  assert.equal((await avisos(make(both,{origin:'https://example.net'}))).status,403);
  assert.equal(calls.length,before);
  const united=await avisos(make(both));
  assert.equal(united.status,200);
  const installed=united.headers.getSetCookie()[0];
  assert.match(installed,/^__Host-ba_activity=[a-zA-Z0-9_-]{43}; Path=\/; Max-Age=31536000; Secure; HttpOnly; SameSite=Lax$/);
  const grantCookie=installed.split(';')[0],grant=grantCookie.split('=')[1];
  assert.notEqual(grant,token);assert.equal(calls.at(-1).p_grant,sha(grant));
  assert.equal(calls.at(-1).p_old_grant,null);assert.equal(JSON.stringify(calls).includes(grant),false);
  assert.deepEqual((await united.json()).enabled,{messages:true,activity:true,digest:false});
  assert.equal(calls.length,before+1,'una sola mutación en base');
  assert.equal(calls.at(-1).p_actor,'9'); assert.equal(calls.at(-1).p_session,sha(token));
  assert.deepEqual(calls.at(-1).p_offered,both.channels); assert.equal(calls.at(-1).p_channel,null);
  assert.deepEqual(calls.at(-1).p_subscription,subscription);
  const tryPublic=async(action='public_activity_status',extra={},cookie=grantCookie)=>{
    const req=make({action,endpoint:subscription.endpoint,...extra},{cookie},false);
    req.headers.delete('x-buscarte-account');
    return avisos(req);
  };
  assert.deepEqual(await (await tryPublic()).json(),{allowed:true});
  assert.deepEqual(publicCalls[0],{p_grant:sha(grant),p_endpoint:subscription.endpoint,p_session:null,p_disable:false});
  assert.deepEqual(await (await tryPublic('public_activity_status',{},'')).json(),{allowed:false});
  assert.equal((await tryPublic('public_activity_status',{conversation:'12'})).status,400);
  assert.equal((await avisos(make({action:'status'},{cookie:grantCookie},false))).status,401);
  const account=await sessionRoute(new Request('https://buscarte.com.ar/.netlify/functions/sesion',{headers:{cookie:grantCookie}}));
  assert.equal(account.status,401);assert.equal(account.headers.getSetCookie().some(v=>v.startsWith('__Host-ba_activity=')),false);
  assert.equal((await avisos(make({action:'mute',conversation:'22',muted:true},{cookie:grantCookie},false))).status,401);
  const disabled=await tryPublic('public_activity_disable');
  assert.deepEqual(await disabled.json(),{allowed:false});assert.match(disabled.headers.getSetCookie()[0],/Max-Age=0/);
  const replay=await avisos(make(both));assert.equal(replay.headers.getSetCookie()[0],installed);
  assert.equal((await avisos(make({...body,channel:'digest'}))).status,400);
  delete process.env.WEB_PUSH_PRIVATE_KEY;
  assert.equal((await avisos(make(both))).status,403);
  const paused=await avisos(make({action:'status'}));
  assert.deepEqual((await paused.json()).available,{messages:false,digest:false,activity:false});
});

test('el ingreso y el cierre de sesión vinculan o revocan sólo esta instalación, aun si ya venció la sesión',async t=>{
  const originalFetch=globalThis.fetch;
  const key=process.env.SUPABASE_SERVICE_ROLE_KEY;
  process.env.SUPABASE_SERVICE_ROLE_KEY='sb_secret_'+'X'.repeat(30);
  t.after(()=>{globalThis.fetch=originalFetch;if(key===undefined)delete process.env.SUPABASE_SERVICE_ROLE_KEY;else process.env.SUPABASE_SERVICE_ROLE_KEY=key;});
  const normal='S'.repeat(43),installation='I'.repeat(43),digest=s=>createHash('sha256').update(s).digest('hex');
  const calls=[];let retain=false,offline=false,failRevoke=false;
  const withCookies=(active=false)=>new Request('https://buscarte.com.ar/.netlify/functions/sesion',{
    method:'POST',headers:{origin:'https://buscarte.com.ar','content-type':'application/json',
      cookie:'__Host-ba_activity='+installation+(active?'; __Host-ba_session='+normal:'')},
    body:JSON.stringify({action:'logout'})
  });
  globalThis.fetch=async(url,init)=>{
    const path=new URL(url).pathname;
    assert.equal(new URL(url).host,'xiaanchoanxmampegoay.supabase.co');
    if(path.endsWith('perfiles'))return Response.json([{id:9,password:'hashed',baneado:false}]);
    if(path.endsWith('sesiones_web'))return new Response(null,{status:201});
    if(path.endsWith('push_installation_login')) {
      calls.push(JSON.parse(init.body));
      assert.equal(JSON.stringify(calls).includes(installation),false);
      return offline?new Response(null,{status:503}):Response.json(retain);
    }
    if(path.endsWith('push_devices')){
      assert.equal(init.method,'DELETE'); assert.equal(new URL(url).searchParams.get('activity_grant'),'eq.'+digest(installation));
      return new Response(null,{status:failRevoke?503:204});
    }
    assert.fail('fixture desconocida');
  };
  const login=await startSession(9,withCookies(true));
  assert.equal(login.clearActivity,true);assert.match(login.cookie,/Max-Age=2592000/);
  assert.equal(calls.at(-1).p_new_session,digest(login.cookie.split(';')[0].split('=')[1]));
  assert.equal(calls.at(-1).p_grant,digest(installation));assert.equal(calls.at(-1).p_previous_session,digest(normal));
  retain=true; assert.equal((await startSession(9,withCookies())).clearActivity,false);
  retain=false;
  const logout=await sessionRoute(withCookies());
  assert.equal(logout.status,200);assert.deepEqual(calls.at(-1),{p_grant:digest(installation),p_previous_session:null,p_new_session:null});
  assert.deepEqual(logout.headers.getSetCookie().map(c=>c.split('=')[0]),['__Host-ba_session','__Host-ba_activity']);
  assert.ok(logout.headers.getSetCookie().every(c=>c.includes('Max-Age=0')));
  offline=true;assert.equal((await sessionRoute(withCookies())).status,200,'revocación alternativa por hash');
  failRevoke=true;assert.equal((await sessionRoute(withCookies())).status,503,'permite reintentar un cierre que no logró persistir');
});

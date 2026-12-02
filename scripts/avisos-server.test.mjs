import test from 'node:test';
import assert from 'node:assert/strict';
import {createECDH,createHash,randomBytes} from 'node:crypto';
import {generateVAPIDKeys} from 'web-push';
import avisos from '../netlify/functions/avisos.mjs';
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
  globalThis.fetch=async(url,init)=>{
    const u=new URL(url);assert.equal(u.host,'xiaanchoanxmampegoay.supabase.co');
    if(u.pathname.endsWith('sesiones_web'))return Response.json([{perfil_id:9,password_fingerprint:sha('hashed_password')}]);
    if(u.pathname.endsWith('perfiles'))return Response.json([{id:9,password:'hashed_password',baneado:false}]);
    if(u.pathname.endsWith('limitar_operacion_web'))return Response.json(true);
    if(u.pathname.endsWith('push_control')){
      const body=JSON.parse(init.body);calls.push(body);
      return Response.json({userId:'9',enabled:{messages:body.p_action==='subscribe',digest:false},available:{messages:true,digest:true},muted:false});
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
  assert.deepEqual(result.enabled,{messages:true,digest:false});assert.equal(result.privateKey,undefined);
  assert.equal(calls[0].p_actor,'9');assert.equal(calls[0].p_session,sha(token));
  assert.deepEqual(calls[0].p_subscription,subscription);
  assert.equal((await avisos(make({action:'mute',conversation:'22',muted:true}))).status,200);
  assert.equal(calls.at(-1).p_conversation,'22');
});

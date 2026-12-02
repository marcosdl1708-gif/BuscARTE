import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import endpoint, {validCriteria} from '../netlify/functions/busquedas-guardadas.mjs';
const sample={action:'save',kind:'anuncios',discipline:'musica',role:'Bajo',zone:'Córdoba',adType:'busco'};
test('valida dominios de los criterios y longitudes',()=>{
 assert.ok(validCriteria(sample));
 for(const change of [{actor:22},{kind:'perfiles'},{discipline:'all'},{adType:'x'},{role:'a'.repeat(81)},{zone:123}]){
  assert.equal(validCriteria({...sample,...change}),false);
 }
 assert.ok(validCriteria({...sample,kind:'perfiles',adType:''}));
});
test('la sesión vincula lectura y escritura a una cuenta y al piloto',async t=>{
 const oldFetch=globalThis.fetch,oldKey=process.env.SUPABASE_SERVICE_ROLE_KEY;
 t.after(()=>{globalThis.fetch=oldFetch;if(oldKey===undefined)delete process.env.SUPABASE_SERVICE_ROLE_KEY;else process.env.SUPABASE_SERVICE_ROLE_KEY=oldKey;});
 process.env.SUPABASE_SERVICE_ROLE_KEY='sb_secret_'+'A'.repeat(30);
 let enabled=true;const calls=[];
 globalThis.fetch=async(href,opts)=>{
  const u=new URL(href);const data=opts?.body?JSON.parse(opts.body):null;calls.push({path:u.pathname,query:u.search,data});
  const ok=obj=>Response.json(obj);
  if(u.pathname.endsWith('/sesiones_web'))return ok([{perfil_id:1,password_fingerprint:createHash('sha256').update('fixture').digest('hex')}]);
  if(u.pathname.endsWith('/perfiles'))return ok([{id:1,baneado:false,password:'fixture'}]);
  if(u.pathname.endsWith('/push_enabled')){
    assert.deepEqual(data,{p_actor:'1',p_channel:'digest'},'preserva el acceso de las cuentas del piloto original');
    return ok(enabled);
  }
  if(u.pathname.endsWith('/busquedas_guardadas'))return ok([]);
  if(u.pathname.endsWith('/busqueda_coincidencias'))return ok([]);
  if(u.pathname.endsWith('/busqueda_guardar'))return ok(12);
  if(u.pathname.endsWith('/busqueda_quitar'))return new Response(null,{status:204});
  if(u.pathname.endsWith('/limitar_operacion_web'))return ok(true);
  throw Error('Unexpected fixture request '+u.pathname);
 };
 const origin='https://buscarte.com.ar';
 const call=(body=null,{uid='1',cookie=true,requestOrigin=origin,search=''}={})=>endpoint(new Request(origin+'/.netlify/functions/busquedas-guardadas'+search,{
  method:body?'POST':'GET',headers:{'X-Buscarte-Actor':uid,'Content-Type':'application/json','x-nf-client-connection-ip':'127.0.0.1',Origin:requestOrigin,...(cookie?{cookie:'__Host-ba_session='+'a'.repeat(43)}:{})},...(body?{body:JSON.stringify(body)}:{})}));
 assert.equal((await call(null,{cookie:false})).status,401);
 assert.equal((await call(null,{uid:'2'})).status,409);
 assert.equal((await call(sample,{requestOrigin:'https://otra.test'})).status,403);
 enabled=false;assert.deepEqual(await (await call()).json(),{enabled:false});assert.equal((await call(sample)).status,403);
 enabled=true;assert.deepEqual(await (await call(null,{search:'?availability=1'})).json(),{enabled:true});
 assert.equal((await call(null,{search:'?search=wrong'})).status,400);
 assert.deepEqual(await (await call()).json(),{enabled:true,searches:[],matches:[],hasMore:false});
 assert.equal((await call({...sample,actor:2})).status,400);
 assert.deepEqual(await (await call(sample)).json(),{ok:true,id:'12'});
 let write=calls.find(x=>x.path.endsWith('/busqueda_guardar'));assert.equal(write.data.p_actor,'1');
 assert.deepEqual(await (await call({action:'remove',id:9})).json(),{ok:true});
 assert.deepEqual(calls.find(x=>x.path.endsWith('/busqueda_quitar')).data,{p_actor:'1',p_id:'9'});
});

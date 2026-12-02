const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const http = require('node:http');
const { chromium } = require(process.env.BUSCARTE_PLAYWRIGHT_MODULE || 'playwright');
const root = path.resolve(__dirname, '..');
const read = name => readFileSync(path.join(root, name),'utf8');
const origin = 'https://buscarte.test';
const subscription = {endpoint:'https://fcm.googleapis.com/fcm/send/test',keys:{p256dh:'public-fixture',auth:'auth-fixture'}};
const message = {kind:'messages',accountId:'4',conversationId:'8'};
const publicActivity = {kind:'activity_public',variant:'explore'};

function worker({userId='4', enabled=true, muted=false, offline=false, inThread=false, subscribed=true,clientPath='/buscARTE_mensajes.html?conv=8',clientAccount='4',installation={allowed:false}} = {}) {
  const handlers = {}, shown = [], opened = [], requests = [];
  const client = {url:origin+clientPath,visibilityState:'visible',focused:true,
    postMessage(data, [port]) {
      assert.ok(['ba-thread-visible','ba-current-account'].includes(data.type));
      port.postMessage(data.type==='ba-current-account' ? clientAccount===data.accountId : inThread);
      port.close();
    },
    async focus() { opened.push('focus'); }};
  const self = {location:new URL(origin),addEventListener(name,call){handlers[name]=call;},
    registration:{pushManager:{getSubscription:async()=>subscribed ? subscription : null},showNotification:async (title,opts)=>shown.push({title,...opts})},
    clients:{matchAll:async()=>[client],openWindow:async address=>opened.push(address)}};
  vm.runInNewContext(read('sw.js'),{self,URL,MessageChannel,setTimeout,clearTimeout,fetch:async (url,req)=>{
    assert.equal(url,'/.netlify/functions/avisos'); assert.equal(req.credentials,'same-origin');
    const body=JSON.parse(req.body);requests.push(body);
    if (offline) throw new Error('sin red');
    if(body.action==='public_activity_status'){
      assert.equal(req.headers['X-BuscARTE-Account'],undefined);
      assert.deepEqual(Object.keys(body).sort(),['action','endpoint']);
      return {ok:true,json:async()=>installation};
    }
    return {ok:true,json:async()=>({userId,available:{messages:true,digest:true,activity:true},enabled:{messages:enabled,digest:enabled,activity:enabled},muted})};
  }});
  async function fire(type,data){
    let task; const event={waitUntil(value){task=value;},data:{json:()=>data},notification:{data,close(){}}};
    handlers[type](event); await task;
  }
  return {shown,opened,requests,fire};
}

test('el push agrupa por hilo, descarta texto o URLs del payload y abre el destino autorizado',async()=>{
  const w=worker();const input={...message,body:'contenido privado',url:'https://otra.test'};
  await w.fire('push',input);await w.fire('push',input);
  assert.equal(w.shown.length,2);assert.equal(w.shown[0].tag,w.shown[1].tag);assert.equal(w.shown[0].renotify,false);
  assert.equal(w.shown[0].body,'Tenés un mensaje en BuscARTE.');
  assert.deepEqual(Object.keys(w.shown[0].data).sort(),['accountId','conversationId','kind']);
  await w.fire('notificationclick',input);
  assert.deepEqual(w.opened,[origin+'/buscARTE_mensajes.html?conv=8']);
  assert.equal(w.requests.length,3);
  assert.equal(w.requests[0].conversation,'8'); assert.equal(w.requests[0].endpoint,subscription.endpoint);
});
test('un hilo visible y enfocado se reutiliza y no muestra un aviso duplicado',async()=>{
  const w=worker({inThread:true});await w.fire('push',message);await w.fire('notificationclick',message);
  assert.equal(w.shown.length,0);assert.deepEqual(w.opened,['focus']);
});
test('el resumen abre las búsquedas y no incluye identificadores de un chat',async()=>{
  const w=worker();const data={kind:'digest',accountId:'4',conversationId:'8'};
  await w.fire('push',data);await w.fire('notificationclick',data);
  assert.equal(w.shown[0].tag,'ba-aviso:4:digest:resumen');
  assert.deepEqual(Object.keys(w.shown[0].data).sort(),['accountId','kind']);
  assert.deepEqual(w.opened,[origin+'/buscARTE_guardados.html#busquedas']);
});
test('actividad usa destinos permitidos, conserva la variante y diferencia recordatorios de novedades',async()=>{
  for(const [variant,path] of Object.entries({news:'anuncios',explore:'busqueda',profile:'perfil'})) {
    const w=worker();const data={kind:'activity',variant,accountId:'4',body:'privado',url:'https://otra.test'};
    await w.fire('push',data);
    assert.equal(w.shown.length,1);assert.equal(w.shown[0].data.variant,variant);
    assert.equal(w.shown[0].body.includes('privado'),false);
    assert.equal(/nuevo|novedad/i.test(w.shown[0].body),variant==='news');
    await w.fire('notificationclick',w.shown[0].data);
    assert.deepEqual(w.opened,[origin+'/buscARTE_'+path+'.html']);
    const switched=worker({userId:'5'});await switched.fire('notificationclick',data);assert.deepEqual(switched.opened,[]);
  }
});
test('una pestaña con el perfil de otra sesión nunca se reutiliza para abrir el aviso',async()=>{
  const data={kind:'activity',variant:'profile',accountId:'4'},clientPath='/buscARTE_perfil.html';
  for(const clientAccount of ['4','5']) {
    const w=worker({clientPath,clientAccount});await w.fire('notificationclick',data);
    assert.deepEqual(w.opened,[clientAccount==='4'?'focus':origin+clientPath]);
  }
});
test('día 45 sin sesión: el recordatorio de instalación abre sólo la búsqueda pública y se revalida al tocar',async()=>{
  const installation={allowed:true};
  const w=worker({userId:null,installation});
  await w.fire('push',publicActivity);assert.equal(w.shown.length,1);
  assert.deepEqual(Object.keys(w.shown[0].data).sort(),['kind','variant']);
  assert.doesNotMatch(w.shown[0].body,/novedad|mensaje|perfil/i);
  await w.fire('notificationclick',w.shown[0].data);assert.deepEqual(w.opened,[origin+'/buscARTE_busqueda.html']);
  installation.allowed=false;
  await w.fire('notificationclick',publicActivity);
  await w.fire('push',publicActivity);
  assert.equal(w.shown.length,1);assert.equal(w.opened.length,1);
  assert.ok(w.requests.every(r=>r.action==='public_activity_status'));
  const privateWorker=worker({userId:null,installation:{allowed:true}});
  for(const data of [message,{kind:'activity',variant:'profile',accountId:'4'}])await privateWorker.fire('push',data);
  assert.equal(privateWorker.shown.length,0);assert.ok(privateWorker.requests.every(r=>r.action==='status'));
});
test('el canal público descarta variantes, campos extra, falta de instalación, mala conexión y endpoint ausente',async()=>{
  const rejected=worker({installation:{allowed:true}});
  for(const input of [{...publicActivity,accountId:'4'},{...publicActivity,variant:'profile'},{...publicActivity,body:'texto'},{...publicActivity,url:'https://otra.test'}]){
    await rejected.fire('push',input);await rejected.fire('notificationclick',input);
  }
  assert.equal(rejected.requests.length,0);
  for(const opts of [{},{subscribed:false},{offline:true}]){
    const w=worker(opts);await w.fire('push',publicActivity);await w.fire('notificationclick',publicActivity);
    assert.equal(w.shown.length,0);assert.equal(w.opened.length,0);
  }
});
for(const opts of [{userId:'9'},{enabled:false},{muted:true},{offline:true},{subscribed:false}]){
  test('push y click vuelven a validar la entrega con '+JSON.stringify(opts),async()=>{
    const w=worker(opts);await w.fire('push',message);await w.fire('notificationclick',message);
    assert.equal(w.shown.length,0);assert.equal(w.opened.length,0);
  });
}
test('destinos ajenos a los dos tipos permitidos no se procesan',async()=>{
  const w=worker();
  for(const d of [null,{...message,conversationId:'https://otra.test'},{...message,accountId:'-4'},{...message,kind:'marketing'},{...message,kind:'activity',variant:'constructor'}]){
    await w.fire('push',d);await w.fire('notificationclick',d);
  }
  assert.equal(w.requests.length,0);
});

async function browserFixture(t, {pilot=true, denied=false, installed=false, hasDialog=false, previous={}, firstResult='granted',publicView=false,firstUser='4'}={}) {
  const browser=await chromium.launch({channel:process.platform==='win32'?'msedge':undefined});
  t.after(()=>browser.close());
  const context=await browser.newContext({viewport:{width:390,height:844},hasTouch:true,
    userAgent:'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/130.0.0.0 Mobile Safari/537.36',serviceWorkers:'block'});
  await context.addInitScript(({subscription,denied,installed,previous,firstResult,firstUser})=>{
    let permission=denied?'denied':'default', sub=Object.values(previous).some(Boolean)?{...subscription,toJSON:()=>subscription}:null;
    if(installed)sessionStorage.setItem('ba_installed_context','1');
    window.testPermissions=[];window.testUser=firstUser;
    const session={get status(){return window.testUser?'verified':'anonymous';},get user(){return {id:window.testUser};}};
    Object.defineProperty(window,'BuscARTESesion',{value:session});
    Object.defineProperty(window,'Notification',{value:{get permission(){return permission;},async requestPermission(){
      window.testPermissions.push(navigator.userActivation.isActive);return permission=firstResult;}}});
    Object.defineProperty(window,'PushManager',{value:class {}});
    const registration={getNotifications:async()=>[],pushManager:{getSubscription:async()=>sub,subscribe:async opts=>{
      if(!opts.userVisibleOnly || opts.applicationServerKey.length!==65)throw Error('Suscripción inválida');
      return sub={...subscription,toJSON:()=>subscription};
    }}};
    const worker=new EventTarget(); worker.getRegistration=async()=>registration;
    Object.defineProperty(navigator,'serviceWorker',{value:worker,configurable:true});
  },{subscription,denied,installed,previous,firstResult,firstUser});
  const enabled={messages:false,activity:false,digest:false,...previous},declined={messages:false,activity:false},calls=[],errors=[];
  const faults={failNext:false};let muted=false,installation=!!previous.activity;
  const headerKey=Buffer.concat([Buffer.from([4]),Buffer.alloc(64,1)]).toString('base64url');
  await context.route('**/*',async route=>{
    const req=route.request(), url=new URL(req.url());
    assert.equal(url.origin,origin,'Todo el tráfico queda en el origen ficticio');
    if(url.pathname==='/.netlify/functions/avisos'){
      const body=req.postDataJSON(); calls.push(body);
      if(body.action.startsWith('public_activity_')){
        assert.deepEqual(Object.keys(body).sort(),['action','endpoint']);
        assert.equal(req.headers()['x-buscarte-account'],undefined);
        if(body.action==='public_activity_disable'){
          if(faults.failNext){faults.failNext=false;return route.fulfill({status:503,json:{}});}
          installation=false;
        }
        return route.fulfill({json:{allowed:installation}});
      }
      const userId=req.headers()['x-buscarte-account'];assert.ok(['4','5'].includes(userId));
      if(body.action==='subscribe_available'){
        assert.deepEqual(Object.keys(body).sort(),['action','channels','subscription']);assert.deepEqual(body.subscription,subscription);
        if(faults.failNext){faults.failNext=false;return route.fulfill({status:503,json:{error:'transitorio'}});}
        for(const name of body.channels)if(!declined[name])enabled[name]=true;
      }
      if(body.action==='subscribe'){ assert.deepEqual(body.subscription,subscription);enabled[body.channel]=true; }
      if(body.action==='disable'){enabled[body.channel]=false;declined[body.channel]=true;}
      if(body.action==='mute')muted=body.muted;
      return route.fulfill({json:{userId,publicKey:headerKey,available:{messages:pilot,digest:pilot,activity:pilot},enabled,declined,muted}});
    }
    if(url.pathname==='/send')return route.fulfill({status:201,json:[{id:15}]});
    if(url.pathname.startsWith('/assets/'))return route.fulfill({contentType:'application/javascript; charset=utf-8',body:read(url.pathname.slice(1))});
    if(url.pathname==='/favicon.ico')return route.fulfill({status:204,body:''});
    const modal=hasDialog?'<dialog open>Otra decisión</dialog>':'';
    if(publicView)return route.fulfill({contentType:'text/html; charset=utf-8',body:'<!doctype html><html><body><div data-ba-avisos="public-activity" hidden></div><script src="/assets/js/avisos-dispositivo.js"></script></body></html>'});
    return route.fulfill({contentType:'text/html; charset=utf-8',body:'<!doctype html><html><body>'+modal+'<section data-ba-avisos-settings hidden><aside data-ba-avisos="general" hidden></aside><aside data-ba-avisos="messages" hidden></aside><aside data-ba-avisos="activity" hidden></aside></section><section id="contact-card"></section><details id="chat-options" open><summary>Opciones</summary><div class="ba-mod-menu-actions"></div></details><script src="/assets/js/envio-mensajes.js"></script><script src="/assets/js/avisos-dispositivo.js"></script></body></html>'});
  });
  const page=await context.newPage();page.on('pageerror',err=>errors.push(err.message));t.after(()=>assert.deepEqual(errors,[]));
  await page.goto(origin);await page.waitForFunction(()=>!!window.BuscARTEAvisos);
  return {page,calls,enabled,faults};
}
test('alta conjunta manual en Android web, sin invitación por enviar, silenciamiento y baja independiente',async t=>{
  const {page,calls,enabled}=await browserFixture(t);
  const button=name=>page.getByRole('button',{name,exact:true});
  await button('Activar avisos de mensajes').waitFor();
  assert.equal(await page.getByText('Avisame cuando me respondan').count(),0);
  assert.deepEqual(await page.evaluate(()=>window.testPermissions),[]);
  await page.evaluate(()=>window.BuscARTEEnvios.enviar('/send',{}, {de_user_id:4,para_user_id:2,contenido:'Ejemplo'}));
  assert.equal(await page.locator('[data-ba-avisos="welcome"]').count(),0);
  await button('Activar avisos').tap();
  await button('Desactivar avisos de mensajes').waitFor();
  assert.deepEqual(await page.evaluate(()=>window.testPermissions),[true]);
  assert.deepEqual(enabled,{messages:true,activity:true,digest:false});
  await page.evaluate(()=>BuscARTEAvisos.conversation('8'));
  await button('Silenciar avisos de este chat').tap();await button('Volver a recibir avisos de este chat').waitFor();
  assert.ok(calls.some(call=>call.action==='mute' && call.conversation==='8' && call.muted));
  await button('Desactivar novedades y recordatorios').waitFor();
  await button('Desactivar avisos de mensajes').tap();await button('Activar avisos de mensajes').waitFor();
  assert.deepEqual(enabled,{messages:false,activity:true,digest:false});
  assert.equal(await page.getByRole('button',{name:'Activar avisos',exact:true}).count(),0);
});
test('piloto cerrado no ofrece ninguna alta ni pide permiso',async t=>{
  const {page,calls}=await browserFixture(t,{pilot:false});
  await page.evaluate(()=>BuscARTEAvisos.refresh());
  assert.equal(await page.getByRole('button').count(),0);
  assert.ok(calls.every(call=>call.action==='status'));
  assert.deepEqual(await page.evaluate(()=>window.testPermissions),[]);
});
test('permiso bloqueado ofrece orientación sin volver a solicitarlo',async t=>{
  const {page}=await browserFixture(t,{denied:true});
  await page.getByText('Para recibir avisos, habilitá las notificaciones en los permisos del sitio.').first().waitFor();
  assert.equal(await page.getByRole('button',{name:'Activar avisos de mensajes'}).isDisabled(),true);
  assert.deepEqual(await page.evaluate(()=>window.testPermissions),[]);
});
test('la bienvenida instalada espera otros diálogos y la sesión, recuerda Ahora no y permite volver desde preferencias',async t=>{
  const {page,calls}=await browserFixture(t,{installed:true,hasDialog:true});
  const welcome=page.locator('[data-ba-avisos="welcome"]'),settings=page.locator('[data-ba-avisos-settings]');
  await settings.waitFor();assert.equal(await welcome.count(),0);
  await page.locator('dialog').evaluate(el=>el.close());
  await welcome.waitFor();assert.match(await welcome.innerText(),/Cada 15 días/);
  assert.deepEqual(await page.evaluate(()=>window.testPermissions),[]);
  await welcome.getByRole('button',{name:'Ahora no'}).tap();
  await page.reload();await settings.waitFor();assert.equal(await welcome.isVisible(),false);
  assert.ok(calls.every(c=>c.action==='status'));
  await page.evaluate(()=>{window.testUser='';window.dispatchEvent(new Event('buscarte:sessionchange'));});
  await settings.waitFor({state:'hidden'});assert.equal(await welcome.isVisible(),false);
  await page.evaluate(()=>{window.testUser='5';window.dispatchEvent(new Event('buscarte:sessionchange'));});
  await settings.waitFor();
  await page.locator('dialog').evaluate(el=>el.close());await welcome.waitFor();
  await welcome.getByRole('button',{name:'Ahora no'}).tap();
  await settings.getByRole('button',{name:'Activar avisos',exact:true}).tap();
  await settings.getByRole('button',{name:'Desactivar novedades y recordatorios'}).waitFor();
});
test('una cuenta con mensajes previos puede elegir actividad explícitamente; el fallo permite reintentar',async t=>{
  const {page,faults,calls,enabled}=await browserFixture(t,{installed:true,previous:{messages:true,digest:true}});
  const welcome=page.locator('[data-ba-avisos="welcome"]');
  await welcome.waitFor();
  assert.match(await welcome.innerText(),/Cada 15 días/);
  assert.doesNotMatch(await welcome.innerText(),/si alguien te escribe/);
  assert.equal(enabled.activity,false);
  faults.failNext=true;
  await welcome.getByRole('button',{name:'Activar avisos'}).tap();
  await welcome.getByRole('status').getByText(/No pudimos guardar/).waitFor();
  assert.equal(enabled.activity,false);
  await welcome.getByRole('button',{name:'Activar avisos'}).tap();
  await page.getByRole('button',{name:'Desactivar novedades y recordatorios'}).waitFor();
  assert.equal(calls.filter(c=>c.action==='subscribe_available').length,2);
  assert.deepEqual(calls.at(-1).channels,['activity']);
  assert.equal(enabled.messages,true);
});
test('si omite el permiso del SO la bienvenida no se repite y ninguna suscripción se guarda',async t=>{
  const {page,calls}=await browserFixture(t,{installed:true,firstResult:'default'});
  const welcome=page.locator('[data-ba-avisos="welcome"]');
  await welcome.getByRole('button',{name:'Activar avisos'}).tap();
  await welcome.waitFor({state:'hidden'});
  assert.deepEqual(await page.evaluate(()=>window.testPermissions),[true]);
  await page.reload();await page.getByRole('button',{name:'Activar avisos',exact:true}).waitFor();
  assert.equal(await welcome.isVisible(),false);
  assert.ok(calls.every(call=>call.action==='status'));
});
test('una impresión sin decisión se pospone treinta días; con el plazo vencido vuelve a ofrecer sin pedir permiso',async t=>{
  const {page}=await browserFixture(t,{installed:true});
  const welcome=page.locator('[data-ba-avisos="welcome"]');
  await welcome.waitFor();
  const key='ba_avisos_bienvenida_actividad_1_4';
  const remaining=await page.evaluate(key=>Number(localStorage.getItem(key))-Date.now(),key);
  assert.ok(remaining>29.9*86400000 && remaining<=30*86400000);
  await page.reload();await page.locator('[data-ba-avisos-settings]').waitFor();
  assert.equal(await welcome.isVisible(),false);
  await page.evaluate(key=>localStorage.setItem(key,String(Date.now()-1000)),key);
  await page.reload();await welcome.waitFor();
  assert.deepEqual(await page.evaluate(()=>window.testPermissions),[]);
});
test('rechazar en Android inhibe nuevas invitaciones aunque el navegador restablezca el permiso por inactividad',async t=>{
  const {page,calls}=await browserFixture(t,{installed:true,firstResult:'denied'});
  const welcome=page.locator('[data-ba-avisos="welcome"]');
  await welcome.getByRole('button',{name:'Activar avisos'}).tap();
  await welcome.waitFor({state:'hidden'});
  assert.equal(await page.evaluate(()=>localStorage.getItem('ba_avisos_bienvenida_actividad_1_4')),'denied');
  await page.reload();await page.locator('[data-ba-avisos-settings]').waitFor();
  assert.equal(await welcome.isVisible(),false);
  assert.ok(calls.every(c=>c.action==='status'));
});
test('sin sesión se permite desactivar exclusivamente el recordatorio de instalación y reintentar ante un error',async t=>{
  const {page,calls,faults}=await browserFixture(t,{installed:true,publicView:true,firstUser:'',previous:{activity:true}});
  const button=page.getByRole('button',{name:'Desactivar recordatorios en este dispositivo'});
  await button.waitFor();
  faults.failNext=true;await button.tap();
  await page.getByText(/No pudimos confirmar/).waitFor();
  await button.tap();await page.getByText('Recordatorios desactivados en este dispositivo.').waitFor();
  await page.reload();await page.evaluate(()=>BuscARTEAvisos.refresh());
  assert.equal(await button.isVisible(),false);assert.ok(calls.every(r=>r.action.startsWith('public_activity_')));
  await page.evaluate(()=>{window.testUser='4';window.dispatchEvent(new Event('buscarte:sessionchange'));});
  assert.equal(await page.locator('[data-ba-avisos="welcome"]').count(),0);
});

test('el worker registrado recibe un push simulado y consulta la sesión con origen y cookie',async t=>{
  const received=[];
  const server=http.createServer((req,res)=>{
    if(req.url==='/sw.js'){
      res.writeHead(200,{'Content-Type':'application/javascript'});
      return res.end(read('sw.js'));
    }
    if(req.url==='/.netlify/functions/avisos'){
      let body='';
      req.on('data',chunk=>{body+=chunk;});
      return req.on('end',()=>{
        received.push({origin:req.headers.origin,account:req.headers['x-buscarte-account'],
          cookie:req.headers.cookie,body:JSON.parse(body)});
        res.writeHead(200,{'Content-Type':'application/json'});
        const publicStatus=JSON.parse(body).action==='public_activity_status';
        res.end(JSON.stringify(publicStatus?{allowed:req.headers.cookie==='instalacion_test=vigente'}:
          {userId:'4',available:{messages:true},enabled:{messages:true},muted:false}));
      });
    }
    res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});
    res.end('<!doctype html><title>Prueba local</title>');
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const base='http://127.0.0.1:'+server.address().port;
  const browser=await chromium.launch({channel:process.platform==='win32'?'msedge':undefined});
  t.after(()=>browser.close());
  const context=await browser.newContext();
  await context.addCookies([{name:'sesion_test',value:'ficticia',url:base,httpOnly:true}]);
  const page=await context.newPage();const cdp=await context.newCDPSession(page);
  let id;
  cdp.on('ServiceWorker.workerRegistrationUpdated',({registrations})=>{
    const item=registrations.find(reg=>reg.scopeURL===base+'/' && !reg.isDeleted);
    if(item)id=item.registrationId;
  });
  await cdp.send('ServiceWorker.enable');
  await page.goto(base);await page.evaluate(async()=>{await navigator.serviceWorker.register('/sw.js');await navigator.serviceWorker.ready;});
  await page.waitForFunction(()=>!!navigator.serviceWorker.controller);
  assert.ok(id,'Registración del worker verificada por Chromium');
  const worker=context.serviceWorkers()[0];
  await worker.evaluate(endpoint=>{
    // Replace only the OS/provider boundary of this disposable local registration.
    Object.defineProperty(self.registration.pushManager,'getSubscription',{value:async()=>({endpoint})});
    Object.defineProperty(self.registration,'showNotification',{value:async(title,data)=>{
      for(const client of await self.clients.matchAll())client.postMessage({type:'test-notice',title,body:data.body});
    }});
  },subscription.endpoint);
  await page.evaluate(()=>{navigator.serviceWorker.addEventListener('message',e=>{if(e.data.type==='test-notice')window.testNotice=e.data;});});
  await cdp.send('ServiceWorker.deliverPushMessage',{origin:base,registrationId:id,data:JSON.stringify(message)});
  await page.waitForFunction(()=>window.testNotice,undefined,{timeout:5000});
  assert.equal((await page.evaluate(()=>window.testNotice)).body,'Tenés un mensaje en BuscARTE.');
  assert.deepEqual(received,[{origin:base,account:'4',cookie:'sesion_test=ficticia',
    body:{action:'status',endpoint:subscription.endpoint,conversation:'8'}}]);
  await context.clearCookies();
  await context.addCookies([{name:'instalacion_test',value:'vigente',url:base,httpOnly:true}]);
  await page.evaluate(()=>{window.testNotice=null;});
  await cdp.send('ServiceWorker.deliverPushMessage',{origin:base,registrationId:id,data:JSON.stringify(publicActivity)});
  await page.waitForFunction(()=>window.testNotice,undefined,{timeout:5000});
  assert.match((await page.evaluate(()=>window.testNotice)).body,/explorá artistas/);
  assert.deepEqual(received.at(-1),{origin:base,account:undefined,cookie:'instalacion_test=vigente',
    body:{action:'public_activity_status',endpoint:subscription.endpoint}});
});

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

function worker({userId='4', enabled=true, muted=false, offline=false, inThread=false, subscribed=true} = {}) {
  const handlers = {}, shown = [], opened = [], requests = [];
  const client = {url:origin+'/buscARTE_mensajes.html?conv=8',visibilityState:'visible',focused:true,
    postMessage(data, [port]) { assert.equal(data.type,'ba-thread-visible'); port.postMessage(inThread); port.close(); },
    async focus() { opened.push('focus'); }};
  const self = {location:new URL(origin),addEventListener(name,call){handlers[name]=call;},
    registration:{pushManager:{getSubscription:async()=>subscribed ? subscription : null},showNotification:async (title,opts)=>shown.push({title,...opts})},
    clients:{matchAll:async()=>[client],openWindow:async address=>opened.push(address)}};
  vm.runInNewContext(read('sw.js'),{self,URL,MessageChannel,setTimeout,clearTimeout,fetch:async (url,req)=>{
    assert.equal(url,'/.netlify/functions/avisos'); assert.equal(req.credentials,'same-origin');
    requests.push(JSON.parse(req.body));
    if (offline) throw new Error('sin red');
    return {ok:true,json:async()=>({userId,available:{messages:true,digest:true},enabled:{messages:enabled,digest:enabled},muted})};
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
for(const opts of [{userId:'9'},{enabled:false},{muted:true},{offline:true},{subscribed:false}]){
  test('push y click vuelven a validar la entrega con '+JSON.stringify(opts),async()=>{
    const w=worker(opts);await w.fire('push',message);await w.fire('notificationclick',message);
    assert.equal(w.shown.length,0);assert.equal(w.opened.length,0);
  });
}
test('destinos ajenos a los dos tipos permitidos no se procesan',async()=>{
  const w=worker();
  for(const d of [null,{...message,conversationId:'https://otra.test'},{...message,accountId:'-4'},{...message,kind:'marketing'}]){
    await w.fire('push',d);await w.fire('notificationclick',d);
  }
  assert.equal(w.requests.length,0);
});

async function browserFixture(t, {pilot=true, denied=false}={}) {
  const browser=await chromium.launch({channel:process.platform==='win32'?'msedge':undefined});
  t.after(()=>browser.close());
  const context=await browser.newContext({viewport:{width:390,height:844},hasTouch:true,
    userAgent:'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/130.0.0.0 Mobile Safari/537.36',serviceWorkers:'block'});
  await context.addInitScript(({subscription,denied})=>{
    let permission=denied?'denied':'default', sub=null;
    window.testPermissions=[];window.testUser='4';
    const session={get status(){return 'verified';},get user(){return {id:window.testUser};}};
    Object.defineProperty(window,'BuscARTESesion',{value:session});
    Object.defineProperty(window,'Notification',{value:{get permission(){return permission;},async requestPermission(){
      window.testPermissions.push(navigator.userActivation.isActive);return permission='granted';}}});
    Object.defineProperty(window,'PushManager',{value:class {}});
    const registration={getNotifications:async()=>[],pushManager:{getSubscription:async()=>sub,subscribe:async opts=>{
      if(!opts.userVisibleOnly || opts.applicationServerKey.length!==65)throw Error('Suscripción inválida');
      return sub={...subscription,toJSON:()=>subscription};
    }}};
    const worker=new EventTarget(); worker.getRegistration=async()=>registration;
    Object.defineProperty(navigator,'serviceWorker',{value:worker,configurable:true});
  },{subscription,denied});
  const enabled={messages:false,digest:false},calls=[],errors=[];
  let muted=false;
  const headerKey=Buffer.concat([Buffer.from([4]),Buffer.alloc(64,1)]).toString('base64url');
  await context.route('**/*',async route=>{
    const req=route.request(), url=new URL(req.url());
    assert.equal(url.origin,origin,'Todo el tráfico queda en el origen ficticio');
    if(url.pathname==='/.netlify/functions/avisos'){
      const body=req.postDataJSON(); calls.push(body);
      assert.equal(req.headers()['x-buscarte-account'],'4');
      if(body.action==='subscribe'){ assert.deepEqual(body.subscription,subscription);enabled[body.channel]=true; }
      if(body.action==='disable')enabled[body.channel]=false;
      if(body.action==='mute')muted=body.muted;
      return route.fulfill({json:{userId:'4',publicKey:headerKey,available:{messages:pilot,digest:pilot},enabled,muted}});
    }
    if(url.pathname==='/send')return route.fulfill({status:201,json:[{id:15}]});
    if(url.pathname.startsWith('/assets/'))return route.fulfill({contentType:'application/javascript; charset=utf-8',body:read(url.pathname.slice(1))});
    if(url.pathname==='/favicon.ico')return route.fulfill({status:204,body:''});
    return route.fulfill({contentType:'text/html; charset=utf-8',body:'<!doctype html><html><body><aside data-ba-avisos="messages" hidden></aside><section id="contact-card"></section><aside data-ba-avisos="digest" hidden></aside><details id="chat-options" open><summary>Opciones</summary><div class="ba-mod-menu-actions"></div></details><script src="/assets/js/envio-mensajes.js"></script><script src="/assets/js/avisos-dispositivo.js"></script></body></html>'});
  });
  const page=await context.newPage();page.on('pageerror',err=>errors.push(err.message));t.after(()=>assert.deepEqual(errors,[]));
  await page.goto(origin);await page.waitForFunction(()=>!!window.BuscARTEAvisos);
  return {page,calls,enabled};
}
test('registro explícito después de envío confirmado, canales independientes, silenciar y baja',async t=>{
  const {page,calls,enabled}=await browserFixture(t);
  const button=name=>page.getByRole('button',{name,exact:true});
  await button('Activar avisos de mensajes').waitFor();
  assert.equal(await page.getByText('Avisame cuando me respondan').count(),0);
  assert.deepEqual(await page.evaluate(()=>window.testPermissions),[]);
  await page.evaluate(()=>window.BuscARTEEnvios.enviar('/send',{}, {de_user_id:4,para_user_id:2,contenido:'Ejemplo'}));
  await button('Avisame cuando me respondan').tap();
  await button('Desactivar avisos de mensajes').waitFor();
  assert.deepEqual(await page.evaluate(()=>window.testPermissions),[true]);
  assert.deepEqual(enabled,{messages:true,digest:false});
  await page.evaluate(()=>BuscARTEAvisos.conversation('8'));
  await button('Silenciar avisos de este chat').tap();await button('Volver a recibir avisos de este chat').waitFor();
  assert.ok(calls.some(call=>call.action==='mute' && call.conversation==='8' && call.muted));
  await button('Recibir un resumen quincenal en este dispositivo').tap();
  await button('Desactivar resumen quincenal en este dispositivo').waitFor();
  await button('Desactivar avisos de mensajes').tap();await button('Activar avisos de mensajes').waitFor();
  assert.deepEqual(enabled,{messages:false,digest:true});
});
test('piloto cerrado no ofrece ninguna alta ni pide permiso',async t=>{
  const {page,calls}=await browserFixture(t,{pilot:false});
  await page.evaluate(()=>BuscARTEAvisos.refresh());await page.evaluate(()=>BuscARTEAvisos.sent(4));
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
        res.end(JSON.stringify({userId:'4',available:{messages:true},enabled:{messages:true},muted:false}));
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
});

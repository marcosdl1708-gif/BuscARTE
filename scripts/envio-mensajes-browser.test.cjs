const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');
const source = fs.readFileSync(path.join(__dirname,'../assets/js/envio-mensajes.js'),'utf8');
const {chromium} = require('playwright');
const {setupFixture} = require('./mobile-ux-fixture.cjs');

test('lost response uses the same key on reload; confirmed sends allow identical new messages',async()=>{
  const cache = new Map(), attempts=[];
  const sessionStorage={getItem:k=>cache.get(k),setItem:(k,v)=>cache.set(k,v),removeItem:k=>cache.delete(k)};
  const payload={de_user_id:1,para_user_id:2,contenido:'Mensaje privado de prueba'};
  let disconnect=true;
  function browser() {
    const ctx={window:{},crypto:webcrypto,TextEncoder,sessionStorage,fetch:async (url,opts)=>{
      const body=JSON.parse(opts.body); attempts.push(body.request_id);
      if (disconnect) throw new Error('Respuesta perdida');
      return {ok:true};
    }};
    vm.runInNewContext(source,ctx);
    return ctx.window.BuscARTEEnvios.enviar;
  }
  await assert.rejects(browser()('fixture',{},payload));
  assert.equal(cache.size,1);
  assert.ok(!JSON.stringify([...cache]).includes(payload.contenido));
  disconnect=false;
  const enviar=browser();
  assert.ok((await enviar('fixture',{},payload)).ok);
  assert.equal(cache.size,0);assert.equal(attempts[0],attempts[1]);
  await enviar('fixture',{},payload);
  assert.notEqual(attempts[1],attempts[2]);
});

test('el toque de reintento conserva el mismo envío desde chat, anuncio y perfil',async t=>{
  const browser=await chromium.launch({channel:process.platform==='win32'?'msedge':undefined});
  t.after(()=>browser.close());
  const me={id:1,nombre:'Artista Uno',tipo_cuenta:'artista',rubro:'musica',baneado:false};
  const profiles=[me,{...me,id:2,nombre:'Artista Dos'}];
  const ad={id:21,user_id:2,titulo:'Busco baterista',tipo:'busco',estado:'activo',rubro:'musica',oculto:false,vistas:0};
  for(const [route,field,button] of [
    ['buscARTE_mensajes.html?conv=10','#chat-input','#chat-send-btn'],
    ['buscARTE_perfil_publico.html?id=2','.contact-form textarea','.contact-form .btn-send'],
    ['buscARTE_anuncio_detalle.html?id=21','#contact-card textarea','#contact-card .btn-send']
  ]) await t.test(route,async t=>{
    const f=await setupFixture({browser,user:me,profiles,route,
      init:()=>localStorage.setItem('buscarte_meta_consent_v2_2026-10-15','denied'),
      api:({call})=>{
        if(call.path.endsWith('/conversaciones')&&call.method==='GET')return {body:[{id:10,user1_id:1,user2_id:2}]};
        if(call.path.endsWith('/anuncios'))return {body:call.method==='GET'?[ad]:[]};
      }});
    t.after(()=>f.close());
    const saved=new Set(), attempts=[];
    await f.context.route('**/.netlify/functions/datos?*',async handler=>{
      const req=handler.request();
      if(req.method()!=='POST'||new URL(req.url()).searchParams.get('path')!=='/rest/v1/mensajes') return handler.fallback();
      const body=req.postDataJSON();attempts.push(body);saved.add(body.request_id);
      if(attempts.length===1) return handler.abort('connectionreset');
      return handler.fulfill({status:200,contentType:'application/json',body:'[{"id":100}]'});
    });
    const input=f.page.locator(field).filter({visible:true}).first(), send=f.page.locator(button).filter({visible:true}).first();
    await input.fill('Ensayo el jueves');
    await send.tap();
    await f.page.waitForFunction(selector=>[...document.querySelectorAll(selector)].some(el=>el.offsetHeight&&!el.disabled),button);
    assert.equal(await input.inputValue(),'Ensayo el jueves');
    await send.tap();
    await f.page.waitForFunction(s=>[...document.querySelectorAll(s)].some(el=>el.offsetHeight&&!el.value),field);
    assert.equal(attempts.length,2);assert.equal(saved.size,1);
    assert.deepEqual(attempts[0],attempts[1]);assert.equal(String(attempts[0].para_user_id),'2');
    assert.equal(f.state.calls.filter(c=>c.method!=='GET'&&c.path.endsWith('/conversaciones')).length,0);
  });
});

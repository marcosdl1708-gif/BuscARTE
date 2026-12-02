const { before, after, test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { setupFixture, snapshot } = require('./mobile-ux-fixture.cjs');
const sources = snapshot();
const me = {id:1, nombre:'Artista de prueba', rubro:'musica', tipo_cuenta:'artista'};
const profiles = [me, {...me,id:2,nombre:'Artista Dos'}, {...me,id:3,nombre:'Artista Tres'}];
const conv = id => ({id,user1_id:1,user2_id:id,updated_at:'2026-11-01T00:00:00Z'});
const message = id => ({id,de_user_id:2,para_user_id:1,leido:true,contenido:'Ensayo '+id,created_at:new Date(1720000000000+id*1000).toISOString()});
let browser;
before(async () => { browser = await chromium.launch({channel:process.platform==='win32'?'msedge':undefined}); });
after(async () => { await browser?.close(); });

async function fixture(t,{inbox=false,total=1,width=390,rows}={}) {
  const data = {threads:[conv(2)],rows:rows||Array.from({length:total},(_,i)=>message(i+1)),fails:false,read:[]};
  const f = await setupFixture({browser,sources,width,height:844,user:me,profiles,
    route:'buscARTE_mensajes.html'+(inbox?'':'?conv=2'),
    init:()=>localStorage.setItem('buscarte_meta_consent_v2_2026-10-15','denied'),
    api:({url,call})=>{
      if(call.method==='PATCH' && call.path==='/rest/v1/mensajes' && call.body.leido===true){
        const ids=url.searchParams.get('id').slice(4,-1).split(',').map(Number);
        const confirmed=data.rows.filter(m=>ids.includes(m.id)&&m.para_user_id===1);
        confirmed.forEach(m=>{m.leido=true;data.read.push(m.id);});
        return {body:confirmed.map(m=>({id:m.id,leido:true}))};
      }
      if(call.method!=='GET') return;
      if(call.path.endsWith('/conversaciones')) return {body:data.threads};
      if(!call.path.endsWith('/mensajes')) return;
      const query=url.searchParams;
      if(query.has('para_user_id')) return {body:data.rows.filter(m=>m.para_user_id===1&&!m.leido)};
      if(data.fails) return {status:503,body:{}};
      assert.equal(query.get('order'),'id.desc');
      const beforeId=query.has('id')?Number(query.get('id').replace(/^lt\./,'')):Infinity;
      return {body:data.rows.filter(row=>row.id<beforeId).sort((a,b)=>b.id-a.id).slice(0,Number(query.get('limit')))};
    }});
  t.after(async()=>{try { assert.deepEqual(f.state.errors,[]); } finally {await f.close();}});
  await f.page.locator(inbox?'.conv-item':'#chat-messages .msg').first().waitFor();
  return {...f,data};
}

for(const [width,height] of [[390,300],[844,300],[320,240],[390,430]]) test(width+'×'+height+' deja Enviar al alcance del dedo',async t=>{
  const {page}=await fixture(t,{width});
  await page.locator('#chat-input').fill('Texto sintético');
  await page.setViewportSize({width,height});
  await page.waitForFunction(()=>document.body.classList.contains('chat-short'));
  await page.waitForFunction(()=>!document.getElementById('chat-send-btn').disabled);
  await page.evaluate(()=>document.addEventListener('click',e=>{
    window.__tap=e.target.closest('button,a')?.id;
    e.preventDefault();e.stopImmediatePropagation(); // Only test touch dispatch, never send a real message.
  },{once:true,capture:true}));
  const r=await page.locator('#chat-send-btn').boundingBox();
  assert.ok(r.width>=44 && r.height>=44 && r.y>=0 && r.y+r.height<=height);
  await page.touchscreen.tap(r.x+r.width/2,r.y+r.height/2);
  assert.equal(await page.evaluate(()=>window.__tap),'chat-send-btn');
  assert.equal(await page.locator('#mbn-panel.open').count(),0);
  assert.ok((await page.locator('#chat-messages').boundingBox()).height>0);
});

test('bandeja incorpora una conversación y conserva foco y lista al volver', async t=>{
  const {page,data}=await fixture(t,{inbox:true});
  const row=page.getByRole('button',{name:/Artista Dos/});
  await row.focus();
  data.threads.push(conv(3));data.rows.push({...message(2),de_user_id:3,leido:false});
  await page.evaluate(()=>window.dispatchEvent(new Event('online')));
  await page.getByRole('button',{name:/Artista Tres/}).waitFor();
  assert.equal(await page.evaluate(()=>document.activeElement.dataset.convId),'2');
  assert.match(await page.locator('#conv-count').innerText(),/1 nuevo/i);
  await page.keyboard.press('Enter');
  await page.locator('#chat-header-name').waitFor();
  await page.locator('.mobile-chat-back').click();
  await page.evaluate(()=>cargarConversaciones());
  assert.equal(await page.locator('#chat-panel').isVisible(),false);
  assert.equal(await page.evaluate(()=>document.activeElement.dataset.convId),'2');
});

test('una falla de red preserva burbujas y borrador, y el aviso desaparece al recuperarse', async t=>{
  const {page,data}=await fixture(t);
  await page.locator('#chat-input').fill('Borrador');
  data.fails=true;
  await page.evaluate(()=>cargarMensajes(false));
  assert.equal(await page.locator('.msg').count(),1);
  assert.equal(await page.locator('#chat-network').isVisible(),true);
  data.fails=false;
  await page.evaluate(()=>window.dispatchEvent(new Event('online')));
  await page.locator('#chat-network').waitFor({state:'hidden'});
  assert.equal(await page.locator('.msg').count(),1);
  assert.equal(await page.locator('#chat-input').inputValue(),'Borrador');
});

test('1.001 mensajes abren en el último, los anteriores conservan su orden y una respuesta nueva llega al hilo', async t=>{
  const {page,data}=await fixture(t,{total:1001});
  assert.equal(await page.locator('.msg').count(),250);
  assert.equal(await page.locator('.msg').last().getAttribute('data-message-id'),'1001');
  const older=page.getByRole('button',{name:'Cargar mensajes anteriores'});
  for(const expected of [500,750,1000,1001]){
    await older.click();
    await page.waitForFunction(n=>document.querySelectorAll('.msg').length===n,expected);
  }
  assert.equal(await older.count(),0);
  const ids=await page.locator('.msg').evaluateAll(els=>els.map(el=>Number(el.dataset.messageId)));
  assert.deepEqual(ids,Array.from({length:1001},(_,i)=>i+1));
  data.rows.push(message(1002));
  await page.evaluate(()=>cargarMensajes(false));
  assert.equal(await page.locator('.msg').count(),1002);
  assert.equal(await page.locator('.msg').last().getAttribute('data-message-id'),'1002');
  assert.equal(await older.count(),0);
});

test('un recibido fuera de la primera página queda sin leer hasta cargarlo bajo un ancla visible',async t=>{
  const rows=Array.from({length:251},(_,i)=>i===0?{...message(1),leido:false}:{...message(i+1),de_user_id:1,para_user_id:2});
  const {page,data}=await fixture(t,{rows});
  assert.equal(await page.locator('.msg.received').count(),0);
  await page.evaluate(()=>confirmarLecturaVisible());
  assert.deepEqual(data.read,[]);
  assert.match(await page.locator('#conv-count').innerText(),/1 nuevo/i);
  await page.getByRole('button',{name:'Cargar mensajes anteriores'}).click();
  await page.locator('.msg.received').waitFor();
  await page.locator('#chat-messages').evaluate(el=>{el.scrollTop=el.scrollHeight;});
  await page.evaluate(()=>confirmarLecturaVisible());
  await page.waitForFunction(()=>document.getElementById('conv-count').style.display==='none');
  assert.equal(data.rows[0].leido,true);
  assert.deepEqual([...new Set(data.read)],[1]);
});

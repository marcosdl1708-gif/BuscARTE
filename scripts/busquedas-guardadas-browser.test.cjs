const {test,before,after}=require('node:test');
const assert=require('node:assert/strict');
const {chromium}=require('playwright');
const {setupFixture,origin}=require('./mobile-ux-fixture.cjs');
let browser;
before(async()=>{browser=await chromium.launch({channel:process.platform==='win32'?'msedge':undefined});});
after(async()=>{await browser?.close();});
const user={id:1,nombre:'Artista Uno',tipo_cuenta:'artista',rubro:'musica',baneado:false};
function mockApi() {
 localStorage.setItem('buscarte_meta_consent_v2_2026-10-15','denied');
 const original=window.fetch.bind(window);window.__searchCalls=[];
 window.fetch=(input,opts={})=>{
  const url=new URL(input.url||input,location.href);
  if(url.pathname==='/.netlify/functions/avisos')return Promise.resolve(Response.json({userId:'1',available:{messages:false,activity:false},enabled:{messages:false,activity:false}}));
  if(url.pathname!=='/.netlify/functions/busquedas-guardadas')return original(input,opts);
  window.__searchCalls.push(opts);
  let searches=JSON.parse(sessionStorage.getItem('saved-test')||'[]');
  if(new Headers(opts.headers).get('X-Buscarte-Actor')!=='1')return Promise.resolve(Response.json({error:'sesión'},{status:409}));
  if(new URLSearchParams(location.search).has('off'))return Promise.resolve(Response.json({enabled:false}));
  if(opts.method==='POST'){
    const data=JSON.parse(opts.body);
    if(data.action==='save')searches.push({...data,id:7});
    if(data.action==='remove')searches=searches.filter(s=>String(s.id)!==String(data.id));
    sessionStorage.setItem('saved-test',JSON.stringify(searches));return Promise.resolve(Response.json({ok:true,id:'7'}));
  }
  return Promise.resolve(Response.json({enabled:true,searches,matches:searches.length?[{id:21,kind:searches[0].kind,title:'Nueva coincidencia',zone:'Rosario'}]:[],hasMore:false}));
 };
}
for(const [pageFile,kind] of [['buscARTE_busqueda.html','perfiles'],['buscARTE_anuncios.html','anuncios']]){
 test(kind+': crear, ver coincidencias y eliminar desde el celular',async t=>{
  const f=await setupFixture({browser,user,profiles:[user],route:pageFile+'?rubro=musica',init:mockApi});t.after(f.close);
  const page=f.page, entry=page.locator('[data-search-source]');
  await entry.getByRole('button',{name:'Guardar búsqueda'}).click();
  const form=page.getByRole('dialog');assert.ok(await form.isVisible());
  await form.getByLabel('Instrumento o rol exacto (opcional)').fill('Bajo');
  await form.getByLabel('Ciudad o barrio exacto (opcional)').fill('Rosario');
  if(kind==='anuncios')await form.getByLabel('Tipo de anuncio').selectOption('busco');
  await form.getByRole('button',{name:'Guardar',exact:true}).click();
  await entry.getByRole('link',{name:'Ver en Guardados'}).click();
  const box=page.locator('#busquedas');await box.getByRole('link',{name:'Nueva coincidencia'}).waitFor();
  assert.equal(await box.locator('[data-ba-avisos]').count(),0);
  assert.match(await box.locator('[data-saved-list]').innerText(),/Bajo · Rosario/);
  const expected=kind==='perfiles'?'perfil_publico':'anuncio_detalle';
  assert.equal(await box.getByRole('link',{name:'Nueva coincidencia'}).getAttribute('href'),'/buscARTE_'+expected+'.html?id=21');
  await box.getByRole('button',{name:/Quitar búsqueda/}).click();
  await box.getByRole('link',{name:'Buscar artistas'}).waitFor();
  assert.equal(await box.getByRole('link',{name:'Nueva coincidencia'}).count(),0);
 });
}
test('piloto apagado y visita anónima mantienen el buscador actual',async t=>{
 const off=await setupFixture({browser,user,profiles:[user],route:'buscARTE_busqueda.html?off=1',init:mockApi});t.after(off.close);
 await off.page.waitForFunction(()=>window.__searchCalls.length===1);
 assert.equal(await off.page.locator('[data-search-source]').isVisible(),false);
 const guest=await setupFixture({browser,route:'buscARTE_busqueda.html',init:mockApi});t.after(guest.close);
 await guest.page.evaluate(()=>window.BuscARTESesion.ready);
 assert.equal(await guest.page.locator('[data-search-source]').isVisible(),false);
 assert.equal(await guest.page.evaluate(()=>window.__searchCalls.length),0);
});

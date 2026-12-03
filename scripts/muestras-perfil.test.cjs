const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { chromium } = require(process.env.BUSCARTE_PLAYWRIGHT_MODULE || 'playwright');
const { setupFixture, snapshot } = require('./mobile-ux-fixture.cjs');

const sources = snapshot();
const artist = {id:501, nombre:'Pilar Prueba', tipo_cuenta:'artista', rubro:'audiovisual', baneado:false, perfil_revision:0};
let browser, prepareProfileChanges;
before(async () => {
  ({prepareProfileChanges} = await import('../netlify/lib/disciplinas.mjs'));
  browser = await chromium.launch({channel:process.platform === 'win32' ? 'msedge' : undefined});
});
after(async () => browser?.close());

test('Sólo se publican enlaces web y el rótulo distingue una cuenta de una obra', () => {
  const context = {window:{}, URL};
  vm.runInNewContext(sources.get('assets/js/muestras.js').toString(), context);
  const {normalize, label, split} = context.window.BuscARTEMuestras;
  for (const raw of ['javascript:alert(1)', 'mailto:artista@example.org', 'file:///foto', 'https://x:y@example.org', 'https://', 'texto sin URL']) {
    assert.equal(normalize(raw), '');
  }
  assert.deepEqual(Array.from(split('//ejemplo.org/obra,https://example.com/1,2, https://example.com/3')),
    ['//ejemplo.org/obra','https://example.com/1,2','https://example.com/3']);
  assert.equal(normalize('//ejemplo.org/obra'),'https://ejemplo.org/obra');
  assert.equal(label(normalize('youtu.be/abc')), 'Ver video en YouTube');
  assert.equal(label(normalize('youtube.com/@artista')), 'Abrir YouTube');
  assert.equal(label(normalize('soundcloud.com/artista')), 'Abrir SoundCloud');
  assert.equal(label(normalize('youtube.com.example.org/obra')), 'Abrir en youtube.com.example.org');
});

async function fixture(t, profile, opts = {}) {
  const f = await setupFixture({browser, sources, profiles:[profile], route:'buscARTE_perfil_publico.html?id=501',
    init:() => localStorage.setItem('buscarte_meta_consent_v2_2026-10-15','denied'), ...opts});
  t.after(f.close);
  return f;
}

for (const width of [320,390]) {
  test('Perfil público a ' + width + ' px muestra un trabajo, conserva enlaces previos y permite contactar', async t => {
    const videos = 'javascript:alert(1), https://soundcloud.com/demo/tema,https://instagram.com/reel/123, https://instagram.com/demo, https://example.org/folio?coords=1,2';
    const {page:p} = await fixture(t, {...artist,videos,barrio:'Palermo',ciudad:'Buenos Aires (CABA)',
      bio:'Fotografía editorial en estudio y exteriores.',campos_especificos:{rol:['Fotógrafo'],especialidad:['Moda']}},
      {width,height:width===320?568:844});
    await p.locator('#work-samples').waitFor();
    const first = p.locator('#perfil-videos > a');
    assert.match(await first.innerText(), /Escuchar en SoundCloud/);
    assert.equal(await first.getAttribute('href'), 'https://soundcloud.com/demo/tema');
    assert.ok((await first.boundingBox()).height >= 44);
    const contact = p.locator('#contact-profile-btn');
    const play = p.locator('.hero-content .ba-play-link');
    const [button,nav] = await Promise.all([contact.boundingBox(),p.locator('.mobile-bottom-nav').boundingBox()]);
    assert.ok(button.height >= 44 && button.y + button.height <= nav.y, 'Contacto completo sobre la barra inferior');
    assert.equal(await play.count(),1);
    assert.equal(await play.evaluate(link => Boolean(document.getElementById('contact-profile-btn')
      .compareDocumentPosition(link) & Node.DOCUMENT_POSITION_FOLLOWING)),true);
    assert.equal(await p.locator('#perfil-videos details a:visible').count(), 0);
    await p.getByText('Ver otros 3 enlaces').click();
    const rest = p.locator('#perfil-videos details a');
    assert.equal(await rest.count(), 3);
    assert.match(await rest.nth(0).innerText(), /Ver publicación en Instagram/);
    assert.match(await rest.nth(1).innerText(), /Abrir Instagram/);
    assert.equal(await rest.nth(2).getAttribute('href'), 'https://example.org/folio?coords=1,2');
    assert.deepEqual(await p.locator('#perfil-videos a').evaluateAll(links => links.map(l => l.rel)),
      Array(4).fill('noopener noreferrer'));
    assert.equal(await p.locator('#edit-samples').isVisible(), false);
    assert.match(await p.locator('#contact-profile-btn').getAttribute('href'), /login.*contact-card/);
    assert.equal(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  });
}

test('al ampliar la ventana el único enlace a Android recupera su lugar de escritorio', async t => {
  const {page} = await fixture(t, artist, {width:390});
  const link=page.locator('.hero-content a.ba-play-link');
  await page.locator('#contact-profile-btn').waitFor();
  await page.setViewportSize({width:1366,height:768});
  await page.waitForFunction(()=>document.querySelector('.hero-content .profile-main > .ba-play-link'));
  assert.equal(await link.count(),1);
  assert.equal(await link.getAttribute('href'),'https://play.google.com/store/apps/details?id=ar.com.buscarte.app');
  await page.setViewportSize({width:320,height:568});
  await page.locator('.hero-content > .ba-play-link').waitFor();
  assert.equal(await link.count(),1);
});

test('Los perfiles ajenos sin trabajos elegidos no convierten sus redes en muestras', async t => {
  const {page} = await fixture(t, {...artist, redes:JSON.stringify({Instagram:'artista'}), videos:'https://usuario:clave@example.org, data:text/html,foo'});
  await page.locator('body[data-profile-state="other"]').waitFor();
  assert.equal(await page.locator('#work-samples').isVisible(), false);
  assert.equal(await page.locator('#perfil-videos a').count(), 0);
});

test('Un perfil de visitante conserva su presentación sin publicar enlaces históricos de artista', async t => {
  const visitor = {...artist,tipo_cuenta:'visitante',videos:'https://example.org/privado'};
  const {page} = await fixture(t, visitor, {user:visitor});
  await page.locator('body[data-profile-state="own"]').waitFor();
  assert.equal(await page.locator('#work-samples').isVisible(), false);
  assert.equal(await page.locator('#perfil-videos a').count(), 0);
});

test('Un artista incorpora, valida y retira una muestra opcional desde su propio perfil', async t => {
  const {page:p, state, context} = await fixture(t, artist, {user:artist, width:320});
  await p.getByRole('link', {name:'Sumar una muestra de trabajo'}).click();
  await p.waitForURL(/perfil\.html#videos/);
  await p.locator('#work-url-1').waitFor();
  assert.equal(await p.locator('.video-link-input').count(), 1);
  assert.ok((await p.locator('#work-url-1').boundingBox()).height >= 44);
  const changes = [];
  await context.route('**/.netlify/functions/guardar-perfil', r => {
    const payload=r.request().postDataJSON();
    changes.push(payload.changes);
    Object.assign(state.profiles[0],prepareProfileChanges(state.profiles[0],payload.changes,payload.expectedRevision));
    return r.fulfill({contentType:'application/json', body:JSON.stringify(state.profiles)});
  });
  const input = p.locator('#work-url-1');
  await input.fill('javascript:alert(1)');
  const save = p.locator('#save-bar .btn-neon');
  await save.click();
  assert.match(await p.locator('#sample-error').innerText(), /enlace web/);
  assert.equal(await input.getAttribute('aria-invalid'), 'true');
  assert.equal(changes.length, 0);
  await input.fill('instagram.com/p/fixture');
  await p.getByRole('button',{name:'Agregar otro enlace'}).click();
  await p.locator('#work-url-2').fill('https://ejemplo.org/sesion');
  await save.click();
  await p.getByText('Perfil guardado correctamente.', {exact:true}).first().waitFor();
  assert.equal(changes.at(-1).videos, 'https://instagram.com/p/fixture, https://ejemplo.org/sesion');
  await p.reload();
  await p.locator('#work-url-2').waitFor();
  assert.equal(await input.inputValue(), 'https://instagram.com/p/fixture');
  await input.fill('');
  await p.locator('#work-url-2').fill('');
  await save.click();
  await p.getByText('Perfil guardado correctamente.', {exact:true}).first().waitFor();
  assert.equal(changes.at(-1).videos,'');
});

test('Editar la bio conserva el valor exacto de los enlaces históricos, incluso cuatro filas o texto inválido', async t => {
  const videos='youtube.com/watch?v=demo,https://ejemplo.org/2, material anterior, https://ejemplo.org/4';
  const profile = {...artist,rubro:'modelaje',videos};
  const {page:p,context} = await fixture(t,profile,{user:profile,route:'buscARTE_perfil.html#videos'});
  await p.locator('#work-url-4').waitFor();
  assert.equal(await p.locator('#add-work-sample').isVisible(),false);
  let change;
  await context.route('**/.netlify/functions/guardar-perfil',r=>{
    const body=r.request().postDataJSON();
    change=body.changes;
    const confirmed={...profile,...prepareProfileChanges(profile,change,body.expectedRevision)};
    return r.fulfill({contentType:'application/json',body:JSON.stringify([confirmed])});
  });
  await p.locator('#bio-text').fill('Nueva presentación');
  await p.locator('#save-bar .btn-neon').click();
  await p.getByText('Perfil guardado correctamente.',{exact:true}).first().waitFor();
  assert.equal(Object.hasOwn(change,'videos'),false);
  assert.equal(await p.locator('#work-url-3').inputValue(),'material anterior');
});

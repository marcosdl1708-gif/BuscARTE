const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require(process.env.BUSCARTE_PLAYWRIGHT_MODULE || 'playwright');
const { setupFixture, snapshot, origin } = require('./mobile-ux-fixture.cjs');

const sources = snapshot();
const artist = { id:501, nombre:'Pilar Montes', tipo_cuenta:'artista', rubro:'audiovisual', baneado:false };
let browser;
before(async () => { browser = await chromium.launch({channel:process.platform === 'win32' ? 'msedge' : undefined}); });
after(async () => browser?.close());

async function fixture(t, profile = artist, own = false) {
  const route = 'buscARTE_perfil_publico.html' + (own ? '' : '?id=' + profile.id + '&rubro=danza&utm_source=demo#contact-card');
  const f = await setupFixture({browser, sources, profiles:[profile], user:own ? profile : null, route,
    init:() => { localStorage.setItem('buscarte_meta_consent_v2_2026-10-15', 'denied'); }});
  t.after(f.close);
  await f.page.locator('body[data-profile-state="' + (profile.baneado ? 'unavailable' : own ? 'own' : 'other') + '"]').waitFor();
  return f.page;
}

async function channels(page, share, copy) {
  await page.evaluate(({share, copy}) => {
    window.sharedData = [];
    window.copiedURLs = [];
    Object.defineProperty(navigator, 'share', {configurable:true, value:share && (async data => {
      window.sharedData.push(data);
      if (share !== 'ok') throw new DOMException('Simulación local', share);
    })});
    Object.defineProperty(navigator, 'clipboard', {configurable:true, value:copy && {writeText:async url => {
      if (copy !== 'ok') throw new DOMException('Simulación local', 'NotAllowedError');
      window.copiedURLs.push(url);
    }}});
  }, {share, copy});
}

for (const [name, profile, own, path] of [
  ['artista', artist, false, '/p/501'],
  ['propio sin ID en la URL', artist, true, '/p/501'],
  ['artista histórico', {...artist, tipo_cuenta:null}, false, '/p/501'],
  ['negocio', {...artist, tipo_cuenta:'negocio'}, false, '/buscARTE_perfil_publico.html?id=501'],
  ['visitante', {...artist, tipo_cuenta:'visitante'}, false, '/buscARTE_perfil_publico.html?id=501'],
  ['ID histórico no numérico', {...artist, id:'fixture-id'}, false, '/buscARTE_perfil_publico.html?id=fixture-id'],
]) {
  test('el menú nativo comparte el nombre y enlace limpio del perfil ' + name, async t => {
    const page = await fixture(t, profile, own);
    await channels(page, 'ok', 'ok');
    await page.locator('#share-btn').click();
    assert.deepEqual(await page.evaluate(() => window.sharedData), [{title:'Pilar Montes en buscARTE', url:origin + path}]);
    assert.deepEqual(await page.evaluate(() => window.copiedURLs), []);
    assert.equal(await page.locator('#share-manual').isVisible(), false);
  });
}

test('cancelar el menú nativo conserva el portapapeles', async t => {
  const page = await fixture(t);
  await channels(page, 'AbortError', 'ok');
  await page.locator('#share-btn').click();
  assert.deepEqual(await page.evaluate(() => window.copiedURLs), []);
  assert.equal(await page.locator('#share-manual').isVisible(), false);
  assert.equal(await page.locator('#share-label').textContent(), '↗ Compartir perfil');
});

for (const mode of [null, 'NotAllowedError']) {
  test('copia el enlace cuando el menú nativo ' + (mode ? 'es rechazado' : 'no existe'), async t => {
    const page = await fixture(t);
    await channels(page, mode, 'ok');
    await page.locator('#share-btn').click();
    assert.deepEqual(await page.evaluate(() => window.copiedURLs), [origin + '/p/501']);
    assert.equal(await page.locator('#share-label').textContent(), '✓ Enlace copiado');
  });
}

test('con ambos permisos denegados se puede copiar el enlace manualmente', async t => {
  const page = await fixture(t);
  await channels(page, 'NotAllowedError', 'denied');
  await page.locator('#share-btn').click();
  const field = page.locator('#share-url');
  assert.equal(await field.inputValue(), origin + '/p/501');
  assert.equal(await field.evaluate(el => el.readOnly && el === document.activeElement && el.selectionEnd - el.selectionStart === el.value.length), true);
});

test('un perfil suspendido nunca genera un enlace para compartir', async t => {
  const page = await fixture(t, {...artist, baneado:true});
  await channels(page, 'ok', 'ok');
  assert.equal(await page.locator('#share-btn').isVisible(), false);
  await page.evaluate(() => compartirPerfil());
  assert.deepEqual(await page.evaluate(() => window.sharedData), []);
});

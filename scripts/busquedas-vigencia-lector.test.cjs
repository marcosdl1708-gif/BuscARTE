const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require(process.env.BUSCARTE_PLAYWRIGHT_MODULE || 'playwright');
const { setupFixture, snapshot, origin } = require('./mobile-ux-fixture.cjs');

const sources = snapshot();
const owner = { id: 14, nombre: 'Autora de prueba', tipo_cuenta: 'artista', rubro: 'musica' };
const visitor = { ...owner, id: 25, nombre: 'Artista de prueba' };
const published = '2026-05-06T13:20:00Z';
const confirmed = '2026-11-23T01:20:00Z'; // Domingo 22 por la noche en Argentina.
const base = { id: 71, user_id: owner.id, titulo: 'Busco bajista', tipo: 'busco', estado: 'activo',
  oculto: false, rubro_buscado: 'musica', created_at: published, confirmado_at: null, resuelto_at: null };
const detail = id => 'buscARTE_anuncio_detalle.html?id=' + id;
let browser;
before(async () => { browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : undefined }); });
after(async () => browser?.close());

async function open(t, { rows, route, width = 390, user = null, messageResponse }) {
  const fixture = await setupFixture({
    browser, sources, route, width, user, profiles: [owner, visitor],
    api({ call, url }) {
      if (call.path === '/rest/v1/anuncios') {
        if (call.method === 'GET') {
          const filter = url.searchParams.get('id');
          return { body: filter ? rows.filter(ad => filter === 'eq.' + ad.id) : rows };
        }
        if (call.method === 'PATCH' && Object.keys(call.body).join() === 'vistas') return { body: [] };
      }
      if (call.path === '/rest/v1/mensajes' && call.method === 'POST') return messageResponse;
    }
  });
  t.after(() => fixture.close());
  return fixture;
}

for (const width of [320, 1024]) {
  test(width + 'px: una fecha por búsqueda, sin confundir publicación con confirmación', async t => {
    const rows = [
      { ...base, confirmado_at: confirmed, instrumentos: 'Bajo', instrumento: 'Bajo', zona: 'Almagro' },
      { ...base, id: 72, tipo: 'musico', confirmado_at: 'bad date' },
      { ...base, id: 73, titulo: 'Cerrada', estado: 'resuelto', resuelto_at: confirmed },
      { ...base, id: 74, titulo: 'Oculta', oculto: true },
      { ...base, id: 75, titulo: 'Ofrezco clases', tipo: 'clases', confirmado_at: confirmed },
      { ...base, id: 76, created_at: null }, { ...base, id: 77, resuelto_at: confirmed }
    ];
    const { page } = await open(t, { rows, width, route: 'buscARTE_anuncios.html' });
    await page.locator('.anuncio[data-id="71"]').waitFor();
    const date = id => page.locator('.anuncio[data-id="' + id + '"] .anuncio-time');
    assert.match(await date(71).innerText(), /^Confirmada el 22.*nov.*2026$/iu);
    assert.match(await date(72).innerText(), /^Publicada el 6.*may.*2026$/iu);
    assert.match(await date(75).innerText(), /^(Hace|Ahora)/);
    assert.deepEqual(await page.locator('.anuncio[data-id="71"] .anuncio-tag').allTextContents(), ['Bajo']);
    assert.equal(await date(76).innerText(), '');
    for (const id of [73, 74, 77]) assert.equal(await page.locator('.anuncio[data-id="' + id + '"]').count(), 0);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    const cardDate = await date(71).innerText();
    await page.locator('.anuncio[data-id="71"] .anuncio-titulo a').click();
    await page.locator('#contact-card').waitFor();
    assert.ok((await page.locator('.hero-meta').innerText()).includes(cardDate));
    assert.equal(await page.locator('.hero-status-chip').count(), 0);
    assert.equal(await page.locator('.quick-info-grid').count(), 0);
    assert.equal(await page.locator('.tags-row').getByText('Bajo', { exact: true }).count(), 1);
    await page.goto(origin + '/' + detail(72));
    await page.locator('#contact-card').waitFor();
    assert.match(await page.locator('.hero-meta').innerText(), /Publicada el 6.*may.*2026/iu);
    assert.doesNotMatch(await page.locator('.hero-meta').innerText(), /Confirmada/);
  });
}

test('el enlace cerrado recibe una lápida mínima y no consulta autor, reacciones ni vistas', async t => {
  const { page, state } = await open(t, {
    route: detail(71),
    rows: [{ id: 71, tipo: 'busco', estado: 'resuelto', resuelto_at: confirmed },
      { ...base, id: 72, oculto: true, estado: 'resuelto', resuelto_at: confirmed },
      { ...base, id: 73, estado: 'pausado', resuelto_at: confirmed }]
  });
  await page.getByRole('heading', { name: 'Esta búsqueda ya se resolvió' }).waitFor();
  assert.equal(await page.getByRole('link', { name: 'Ver búsquedas abiertas' }).getAttribute('href'), 'buscARTE_anuncios.html?tipo=busco');
  assert.equal(await page.locator('#page-wrap #contact-card, #page-wrap textarea, #page-wrap .mobile-sticky-action').count(), 0);
  for (const id of [72, 73, 999]) {
    await page.goto(origin + '/' + detail(id));
    await page.locator('#page-wrap').getByText(id === 999 ? 'Anuncio no encontrado.' : 'Este anuncio ya no está disponible.').waitFor();
    assert.equal(await page.locator('.closed-search').count(), 0);
  }
  assert.equal(await page.locator('#page-wrap #contact-card, #page-wrap textarea, #page-wrap .mobile-sticky-action').count(), 0);
  assert.equal(state.calls.some(call => call.method === 'PATCH' || /\/(perfiles|reacciones)$/.test(call.path)), false);
});

test('una búsqueda cerrada mientras se responde conserva el texto para copiar y retira el envío', async t => {
  const { page, state } = await open(t, {
    route: detail(71), rows: [base], user: visitor,
    messageResponse: { status: 409, body: { code: 'BUSQUEDA_RESUELTA', error: 'Esta búsqueda ya se resolvió.' } }
  });
  const draft = 'Me interesa <mi muestra> y te paso más datos.';
  await page.locator('#contact-card textarea').fill(draft);
  await page.locator('#contact-card button.btn-send').click();
  await page.getByRole('heading', { name: 'Esta búsqueda ya se resolvió' }).waitFor();
  const saved = page.getByLabel('Tu mensaje no se envió. Podés copiar lo que escribiste.');
  assert.equal(await saved.inputValue(), draft);
  assert.equal(await saved.evaluate(node => node.readOnly), true);
  assert.equal(await page.locator('#page-wrap .btn-send, #page-wrap .mobile-sticky-action').count(), 0);
  assert.equal(state.calls.filter(call => call.path === '/rest/v1/mensajes' && call.method === 'POST').length, 1);
});

test('otros conflictos conservan el formulario y permiten reintentar', async t => {
  const { page } = await open(t, {
    route: detail(71), rows: [base], user: visitor,
    messageResponse: { status: 409, body: { code: 'OTRO_CONFLICTO' } }
  });
  const draft = 'Mi mensaje pendiente';
  await page.locator('#contact-card textarea').fill(draft);
  await page.locator('#contact-card button.btn-send').click();
  await page.waitForFunction(() => document.querySelector('#contact-card button.btn-send')?.textContent === 'Enviar mensaje →');
  assert.equal(await page.locator('#contact-card textarea').inputValue(), draft);
  assert.equal(await page.locator('.closed-search').count(), 0);
});

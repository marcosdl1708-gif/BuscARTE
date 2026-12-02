/* Focused regressions for mobile controls and layout. Application data
 * is synthetic, all unexpected traffic fails closed, screenshots stay private. */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { chromium } = require(process.env.BUSCARTE_PLAYWRIGHT_MODULE || 'playwright');
const { setupFixture, snapshot, root } = require('./mobile-ux-fixture.cjs');
const output = path.resolve(process.env.BUSCARTE_QA_OUTPUT || path.join(root, '..', 'BuscARTE-resguardos', 'mobile-controls-' + new Date().toISOString().replace(/[:.]/g, '-')));
assert.ok(!output.startsWith(root + path.sep), 'Evidence stays outside public sources');
fs.mkdirSync(output, { recursive: true });
let browser, sources;
const results = [];
const me = { id: 9001, nombre: 'Persona sintética', email: 'qa@example.invalid', tipo_cuenta: 'artista', rubro: 'musica',
  instrumento: 'Guitarra', generos: 'Rock', bio: 'Presentación sintética.', referentes: '', provincia: 'CABA', ciudad: 'CABA',
  barrio: 'Almagro', foto_url: null, campos_especificos: null, disciplinas: null, perfil_revision: 0, created_at: '2026-10-01T12:00:00Z' };
const other = { ...me, id: 9002, nombre: 'Otra persona sintética', email: undefined };
const conv = { id: 9201, user1_id: 9001, user2_id: 9002, anuncio_id: null, ultimo_mensaje: 'Hola', updated_at: '2026-10-01T12:00:00Z' };
before(async () => {
  sources = snapshot();
  if (process.env.BUSCARTE_MOBILE_BASELINE === '1') {
    for (const file of ['assets/css/escena.css', 'buscARTE_mensajes.html']) sources.set(file,
      execFileSync('git', ['show', '8d460ff:' + file], { cwd: root }));
  }
  browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
});
after(async () => {
  await browser?.close();
  const files = ['assets/css/escena.css', 'buscARTE_mensajes.html'];
  const baseline = process.env.BUSCARTE_MOBILE_BASELINE === '1';
  const sourceDrift = baseline ? [] : files.filter(file => !fs.readFileSync(path.join(root, file)).equals(sources.get(file)));
  fs.writeFileSync(path.join(output, 'mobile-controls.json'), JSON.stringify({ at: new Date().toISOString(), baseline,
    sourceDrift, sourceHashes: Object.fromEntries(files.map(file => [file, createHash('sha256').update(sources.get(file)).digest('hex')])), results }, null, 2));
  assert.deepEqual(sourceDrift, [], 'Do not certify source edits made after the tested snapshot');
  console.log('Mobile controls evidence: ' + output);
});
async function setup(t, route, width, height) {
  const f = await setupFixture({ browser, sources, route, width, height, user: me, profiles: [me, other],
    api: ({ call }) => {
      if (call.path === '/rest/v1/conversaciones' && call.method === 'GET') return { body: [conv] };
      if (call.path === '/rest/v1/rpc/expirar_anuncios_vencidos' && call.method === 'POST') return { body: null };
      if (call.path === '/rest/v1/perfiles' && call.method === 'PATCH' && Object.keys(call.body || {}).every(key => ['visitas', 'vistas'].includes(key))) return { body: [] };
    } });
  t.after(f.close);
  await f.page.waitForFunction(() => window.BuscARTESesion?.status === 'verified' && !!document.body.dataset.a2Page);
  if (route === 'buscARTE_perfil.html') await f.page.waitForFunction(() => typeof isLoadingProfile !== 'undefined' && !isLoadingProfile);
  return f;
}
for (const [width, height] of [[320, 568], [390, 844], [844, 390]]) {
  test(`${width}x${height}: chat opens with an empty composer and room to write`, async t => {
    const f = await setup(t, 'buscARTE_mensajes.html', width, height);
    await f.page.locator('.conv-item').first().click();
    const input = f.page.locator('#chat-input');
    await input.waitFor();
    assert.equal(await f.page.getByText('Respuestas rápidas', {exact:true}).count(), 0);
    assert.equal(await input.inputValue(), '');
    await input.fill('Ensayamos a las seis');
    await f.page.waitForFunction(() => !document.getElementById('chat-send-btn').disabled);
    assert.equal(await input.inputValue(), 'Ensayamos a las seis');
    assert.ok(!f.state.calls.some(call => call.method === 'POST' && call.path === '/rest/v1/mensajes'));
  });
}
const menuPages = ['buscARTE_busqueda.html', 'buscARTE_anuncios.html', 'buscARTE_anuncio_detalle.html?id=9104',
  'buscARTE_perfil.html', 'buscARTE_perfil_publico.html?id=9002', 'buscARTE_mensajes.html', 'buscARTE_guardados.html', 'buscARTE_mis_anuncios.html'];
async function assertHeaderAlignment(page, width, route) {
  const controls = await page.locator('nav #nav-guest a, nav .nav-search button, nav #nav-avatar-btn').evaluateAll(elements =>
    elements.filter(el => el.getClientRects().length).map(el => {
      const box = el.getBoundingClientRect();
      const content = document.createRange();
      content.selectNodeContents(el);
      const label = content.getBoundingClientRect();
      return { name:el.textContent.trim(), height:box.height, left:box.left, right:box.right,
        dx:label.left + label.width / 2 - box.left - box.width / 2,
        dy:label.top + label.height / 2 - box.top - box.height / 2 };
    }));
  assert.ok(controls.length > 0);
  for (const control of controls) {
    const detail = route + ' ' + width + 'px ' + JSON.stringify(control);
    assert.ok(control.height >= 44 && control.left >= 0 && control.right <= width + 1, detail);
    assert.ok(Math.abs(control.dx) <= 1.5 && Math.abs(control.dy) <= 1.5, detail);
  }
}

for (const width of [320, 390, 768, 1366]) {
  test(`Header labels stay centered in their touch targets at ${width}px`, async t => {
    for (const route of ['buscARTE_busqueda.html?rubro=audiovisual', 'buscARTE_anuncios.html',
      'buscARTE_perfil_publico.html?id=9002', 'index.html', 'buscARTE_privacidad.html']) {
      const f = await setupFixture({browser, sources, width, route, profiles:[other],
        init:() => localStorage.setItem('buscarte_meta_consent_v2_2026-10-15','denied')});
      t.after(f.close);
      const register = f.page.locator('#nav-guest .btn-neon');
      await register.waitFor();
      await assertHeaderAlignment(f.page, width, route);
      if (route.startsWith('buscARTE_busqueda')) {
        await register.hover();
        await assertHeaderAlignment(f.page, width, route);
        await f.page.keyboard.press('Tab');
        await register.focus();
        assert.ok(await register.evaluate(el => el.matches(':focus-visible') && getComputedStyle(el).outlineStyle !== 'none'));
        await assertHeaderAlignment(f.page, width, route);
      }
    }
    const { page } = await setup(t, 'buscARTE_busqueda.html', width, 844);
    assert.equal(await page.locator('#nav-guest').isVisible(), false);
    await assertHeaderAlignment(page, width, 'Directorio con sesión');
  });
}
for (const width of [320, 390, 1024]) {
  test(`Anuncio a ${width}px: el título y el enlace largo se leen sin desbordar los controles`, async t => {
    const announcement = {
      id: 9104, user_id: other.id, tipo: 'busco', estado: 'activo', oculto: false,
      titulo: 'FestivalIndependienteDeArtistasDeBuenosAires',
      descripcion: 'Más información en https://example.invalid/eventos/' + 'festivaldeartesescenicas'.repeat(5),
      created_at: '2026-11-26T12:00:00Z'
    };
    const f = await setupFixture({ browser, sources, width, route: 'buscARTE_anuncio_detalle.html?id=9104',
      profiles: [other], api: ({ call }) => {
        if (call.path === '/rest/v1/anuncios' && call.method === 'GET') return { body: [announcement] };
        if (call.path === '/rest/v1/anuncios' && call.method === 'PATCH') {
          assert.equal(call.query, '?id=eq.9104');
          assert.deepEqual(call.body, { vistas: 1 });
          return { body: null };
        }
      } });
    t.after(f.close);
    await f.page.locator('.hero-title').waitFor();
    assert.equal(await f.page.locator('.detail-desc').innerText(), announcement.descripcion);
    if (width <= 900) {
      const back = await f.page.locator('nav .nav-back').boundingBox();
      const logo = await f.page.locator('nav .nav-logo').boundingBox();
      assert.ok(back.height >= 44 && back.x > logo.x + logo.width, 'Volver al tablón tiene espacio propio para tocarlo');
    }
    for (const selector of ['.breadcrumb', '.hero-title', '.detail-desc p', '.detail-sidebar', '#contact-card .btn-send']) {
      const fits = await f.page.locator(selector).evaluate(el => {
        const box = el.getBoundingClientRect();
        return box.width > 0 && box.left >= 0 && box.right <= document.documentElement.clientWidth + 1
          && el.scrollWidth <= el.clientWidth + 1;
      });
      assert.ok(fits, `${selector} debe caber sin recortar texto ni controles`);
    }
  });
}
for (const [width, height] of [[320, 568], [390, 844], [844, 390]]) for (const route of menuPages) {
  test(`${width}x${height}: Mi cuenta remains reachable in ${route}`, async t => {
    const f = await setup(t, route, width, height);
    const toggle = f.page.locator('.mobile-bottom-nav .mbn-item[data-page="perfil"]');
    await toggle.click();
    const panel = f.page.locator('#mbn-panel.open');
    await panel.waitFor();
    const result = { test: t.name };
    results.push(result);
    result.panel = await panel.evaluate(el => {
      const r = el.getBoundingClientRect();
      return { top: r.top, bottom: r.bottom, height: r.height, scrollHeight: el.scrollHeight, clientHeight: el.clientHeight, overflow: getComputedStyle(el).overflowY };
    });
    assert.ok(result.panel.top >= -1 && result.panel.bottom <= height + 1, JSON.stringify(result.panel));
    if (result.panel.scrollHeight > result.panel.clientHeight) assert.equal(result.panel.overflow, 'auto');
    await panel.evaluate(el => { el.scrollTop = 0; });
    const title = await panel.locator('.mbn-panel-title').boundingBox();
    assert.ok(title.y >= -1, 'Top of menu can be reached');
    await panel.evaluate(el => { el.scrollTop = el.scrollHeight; });
    const last = panel.locator('.mbn-panel-item').last();
    const box = await last.boundingBox();
    const bar = await f.page.locator('.mobile-bottom-nav').boundingBox();
    assert.ok(box.y >= result.panel.top - 1 && box.y + box.height <= bar.y + 1, 'Last menu action is not covered by bottom navigation');
    if (route === 'buscARTE_busqueda.html' && width === 844) {
      await f.page.screenshot({ path: path.join(output, 'menu-844-390-bottom.png'), animations: 'disabled' });
      await panel.evaluate(el => { el.scrollTop = 0; });
      await f.page.screenshot({ path: path.join(output, 'menu-844-390-top.png'), animations: 'disabled' });
    }
    // Some pages intentionally place the menu above bottom navigation. The
    // visible backdrop remains a full-size touch target even in landscape.
    assert.ok(result.panel.top >= 44, 'Backdrop leaves a reachable close area');
    await f.page.locator('#mbn-overlay').click({ position: { x: width / 2, y: 4 } });
    assert.equal(await panel.count(), 0, 'Tapping outside still closes the panel');
  });
}

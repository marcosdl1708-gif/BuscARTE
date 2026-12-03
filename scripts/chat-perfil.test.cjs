const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { chromium } = require(process.env.BUSCARTE_PLAYWRIGHT_MODULE || 'playwright');

const root = path.resolve(__dirname, '..');
const origin = 'https://buscarte.test';
const file = 'buscARTE_mensajes.html';
const baseline = process.env.BUSCARTE_CHAT_BASELINE === '1';
const source = baseline ? execFileSync('git', ['show', '8cd3947:' + file], { cwd: root, encoding: 'utf8' }) : fs.readFileSync(path.join(root, file), 'utf8');
const me = '101';
const first = '202';
const second = '303';
const publicFiles = require('./mobile-ux-fixture.cjs').snapshot();
const timestamp = '2026-09-05T20:00:00.000Z';
const conversation = (id, user1_id, user2_id, extra = {}) => ({ id, user1_id, user2_id, ultimo_mensaje: 'Mensaje de prueba', updated_at: timestamp, anuncio_id: null, ...extra });
const profile = (id, nombre, extra = {}) => ({ id, nombre, instrumento: 'Sonido', ciudad: 'Córdoba', rubro: 'musica', ...extra });
const message = (sender, content) => ({ id: sender === second ? 702 : 701, de_user_id: sender, para_user_id: me, contenido: content, created_at: timestamp, leido:false });
let browser;
before(async () => { browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined }); });
after(async () => { await browser?.close(); });

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

async function setup(t, options = {}) {
  const width = options.width || 390;
  const context = await browser.newContext({ viewport: { width, height: 844 }, isMobile: width <= 900, hasTouch: width <= 900, serviceWorkers: 'block' });
  await context.addInitScript(({ me }) => {
    localStorage.setItem('ba_logged', '1');
    localStorage.setItem('ba_user_id', me);
    localStorage.setItem('ba_name', 'Persona Prueba');
    localStorage.setItem('buscarte_meta_consent_v2_2026-10-15', 'denied');
  }, { me });
  const conversations = options.conversations || [conversation('11', me, first, { anuncio_id: '51' }), conversation('12', second, me)];
  const profiles = options.profiles || [profile(first, 'Marina de la Comunidad'), profile(second, 'Tomás Escenario')];
  const calls = { api: [], unexpected: [], errors: [], consoleErrors: [], navigations: [], readIds:new Set() };
  if (typeof context.routeWebSocket === 'function') await context.routeWebSocket('**/*', socket => { calls.unexpected.push('WebSocket'); socket.close(); });
  await context.route('**/*', async route => {
    const request = route.request();
    let url = new URL(request.url());
    const method = request.method();
    const json = body => route.fulfill({contentType:'application/json',body:JSON.stringify(body)});
    if (url.origin === origin && url.pathname.startsWith('/.netlify/functions/')) {
      const service = url.pathname.split('/').at(-1);
      if (service === 'sesion' && method === 'GET') return json({user:{id:Number(me),nombre:'Persona Prueba',tipo_cuenta:'artista',rubro:'musica'}});
      if (service === 'moderacion' && method === 'GET') return json({restricted:false,blocked_by_me:false});
      if (service === 'avisos' && method === 'POST' && request.postDataJSON()?.action === 'status') return json({userId:me,available:{messages:false,activity:false},enabled:{},muted:false});
      if (service === 'datos' && url.searchParams.get('path')?.startsWith('/rest/v1/')) url = new URL(url.searchParams.get('path'),'https://fixture.invalid');
    }
    if (url.origin === origin && method === 'GET') {
      if (url.pathname === '/' + file) return route.fulfill({ contentType: 'text/html', body: options.demo ? source.replace('const PREVIEW_MODE = false;', 'const PREVIEW_MODE = true;') : source });
      if (url.pathname === '/buscARTE_perfil_publico.html') {
        calls.navigations.push(url.searchParams.get('id'));
        // The destination is a static fixture, not the real profile script.
        return route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Perfil simulado</title><h1>Perfil de prueba</h1>' });
      }
      if (['/favicon.ico', '/manifest.json'].includes(url.pathname)) return route.fulfill({ status: 204, body: '' });
      const asset = url.pathname.slice(1);
      if (publicFiles.has(asset) && !asset.endsWith('.html') && asset !== 'sw.js') {
        const contentType = {'.js':'application/javascript','.css':'text/css','.webp':'image/webp','.png':'image/png','.jpg':'image/jpeg'}[path.extname(asset)];
        if (contentType) return route.fulfill({contentType,body:publicFiles.get(asset)});
      }
    }
    if (url.hostname === 'fonts.googleapis.com' && method === 'GET') return route.fulfill({ contentType: 'text/css', body: '' });
    if (url.hostname === 'fixtures.invalid' && method === 'GET' && url.pathname === '/portrait.svg') return route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="44" height="44"><rect width="44" height="44" fill="#355940"/></svg>' });
    if (url.hostname === 'fixture.invalid' || (baseline && url.hostname === 'xiaanchoanxmampegoay.supabase.co')) {
      calls.api.push({ method, path: url.pathname, query: url.searchParams.toString(), body: request.postDataJSON() });
      if (method === 'GET') {
        let rows;
        if (url.pathname === '/rest/v1/conversaciones') rows = conversations;
        else if (url.pathname === '/rest/v1/perfiles') rows = profiles;
        else if (url.pathname === '/rest/v1/anuncios') rows = [{ id: '51', titulo: 'Sonido para una fecha', tipo: 'busco' }];
        else if (url.pathname === '/rest/v1/mensajes') {
          if (url.searchParams.has('para_user_id') || !url.searchParams.has('or')) rows = calls.readIds.has(701) ? [] : [message(first, 'Mensaje recibido')];
          else {
            const other = profiles.find(p => url.searchParams.get('or').includes('para_user_id.eq.' + encodeURIComponent(p.id)))?.id;
            const response = options.responses?.[other];
            if (response?.gate) await response.gate.promise;
            if (response?.status) return route.fulfill({ status: response.status, body: 'Synthetic unavailable' });
            rows = (response?.rows || [message(other || first, other === second ? 'Mensaje de Tomás' : 'Mensaje de Marina')]).map(row=>({...row,leido:calls.readIds.has(row.id)}));
          }
        }
        if (rows) return route.fulfill({ contentType: 'application/json', body: JSON.stringify(rows) });
      }
      if (url.pathname === '/rest/v1/mensajes' && method === 'PATCH' && request.postDataJSON()?.leido === true) {
        const ids = url.searchParams.get('id').match(/^in\.\(([\d,]+)\)$/)[1].split(',').map(Number);
        ids.forEach(id=>calls.readIds.add(id));
        return json(ids.map(id=>({id,leido:true})));
      }
      if (options.allowWrites && method === 'POST' && url.pathname === '/rest/v1/mensajes') {
        if (options.postGate) await options.postGate.promise;
        return json([{id:801}]);
      }
    }
    // There is deliberately no continue(), fallback(), or route.fetch().
    // Unknown requests, emails, tracking, uploads and writes fail closed.
    calls.unexpected.push(method + ' ' + url.origin + url.pathname);
    return route.abort('blockedbyclient');
  });
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  page.on('pageerror', error => calls.errors.push(error.message));
  page.on('console', msg => { if (msg.type() === 'error') calls.consoleErrors.push(msg.text()); });
  t.after(async () => {
    try {
      assert.deepEqual(calls.unexpected, [], 'All network traffic is synthetic; unspecified requests are rejected');
      assert.deepEqual(calls.errors, [], 'No uncaught chat errors');
      assert.deepEqual(calls.consoleErrors, options.expectedConsoleErrors || [], 'Only explicitly simulated HTTP errors are expected');
      if (!options.allowWrites) assert.deepEqual(calls.api.filter(c => c.method !== 'GET' && !(c.method === 'PATCH' && c.path === '/rest/v1/mensajes' && c.body.leido === true)), [], 'Viewing a conversation can only mark received messages as read');
    } finally { await context.close(); }
  });
  await page.goto(origin + '/' + file + (options.query || ''), { waitUntil: 'load' });
  // A mobile deep link opens the thread and intentionally hides the loaded list.
  await page.locator('.conv-item').first().waitFor({ state: 'attached' });
  return { page, calls, context };
}

async function open(f, id = '11') {
  await f.page.evaluate(id => abrirConv(decorateConv(conversaciones.find(c => String(c.id) === String(id)))), id);
  await f.page.waitForURL('**?conv=' + id);
}

async function capture(page, name) {
  if (!process.env.BUSCARTE_QA_OUTPUT) return;
  const output = path.resolve(process.env.BUSCARTE_QA_OUTPUT);
  const dist = path.join(root, 'dist');
  assert.ok(output !== dist && !output.startsWith(dist + path.sep), 'Screenshots stay outside dist');
  fs.mkdirSync(output, { recursive: true });
  await page.screenshot({ path: path.join(output, name), animations: 'disabled' });
}

if (baseline) {
  test('historical baseline: mobile CSS hides the profile action and name/avatar are not links', async t => {
    const f = await setup(t);
    await open(f);
    assert.equal(await f.page.locator('#chat-ver-perfil').isVisible(), false);
    assert.equal(await f.page.locator('#chat-ver-perfil').getAttribute('href'), 'buscARTE_perfil_publico.html?id=' + first);
    assert.equal(await f.page.locator('#chat-header-avatar').evaluate(el => !!el.closest('a[href]')), false);
    assert.equal(await f.page.locator('#chat-header-name').evaluate(el => !!el.closest('a[href]')), false);
    await capture(f.page, 'chat-before-390.png');
  });
} else {
  for (const width of [320, 390, 900, 901, 1280]) {
    test(`chat at ${width}px: profile action/name/avatar visible, accessible and inside the viewport`, async t => {
      const f = await setup(t, { width });
      await open(f);
      for (const id of ['chat-persona', 'chat-ver-perfil']) {
        const link = f.page.locator('#' + id);
        assert.equal(await link.isVisible(), true);
        assert.equal(await link.getAttribute('href'), 'buscARTE_perfil_publico.html?id=' + first);
        assert.equal(await link.getAttribute('aria-label'), 'Ver perfil de Marina de la Comunidad');
        const box = await link.boundingBox();
        assert.ok(box.height >= 44 && box.width >= 44, 'Touch target >=44px');
        assert.ok(box.x >= 0 && box.x + box.width <= width + 1, 'Profile navigation fits the viewport');
      }
      assert.equal(await f.page.locator('#chat-header-avatar').evaluate(el => el.closest('a').id), 'chat-persona');
      assert.equal(await f.page.locator('#chat-header-name').evaluate(el => el.closest('a').id), 'chat-persona');
      await f.page.locator('#chat-persona').focus();
      assert.equal(await f.page.locator('#chat-persona').evaluate(el => getComputedStyle(el).outlineStyle), 'solid');
      assert.ok(await f.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'No horizontal page overflow');
      await capture(f.page, `chat-after-${width}.png`);
    });
  }

  test('no active conversation exposes no placeholder profile destination', async t => {
    const f = await setup(t);
    assert.equal(await f.page.locator('#chat-ver-perfil').getAttribute('href'), null);
    assert.equal(await f.page.locator('#chat-persona').getAttribute('href'), null);
    assert.equal(await f.page.locator('#chat-ver-perfil').isVisible(), false);
  });

  test('both conversation participant positions point to the other person, never the signed-in owner', async t => {
    const f = await setup(t);
    await open(f);
    assert.equal(await f.page.locator('#chat-persona').getAttribute('href'), 'buscARTE_perfil_publico.html?id=' + first);
    await open(f, '12');
    assert.equal(await f.page.locator('#chat-persona').getAttribute('href'), 'buscARTE_perfil_publico.html?id=' + second);
    assert.equal(await f.page.locator('#chat-ver-perfil').getAttribute('href'), 'buscARTE_perfil_publico.html?id=' + second);
    assert.match(await f.page.locator('#chat-messages').innerText(), /Mensaje de Tomás/);
  });

  for (const target of ['#chat-ver-perfil', '#chat-header-avatar', '#chat-header-name']) {
    test(`${target} opens a normal same-tab profile link without POST or email`, async t => {
      const f = await setup(t);
      await open(f);
      await f.page.locator(target).click();
      await f.page.waitForURL('**/buscARTE_perfil_publico.html?id=' + first);
      assert.deepEqual(f.calls.navigations, [first]);
      assert.deepEqual(f.calls.api.filter(c => c.method === 'POST'), []);
    });
  }

  test('keyboard Enter follows the profile link and preserves the conversation URL in history', async t => {
    const f = await setup(t);
    await open(f, '12');
    await f.page.locator('#chat-persona').focus();
    await f.page.keyboard.press('Enter');
    await f.page.waitForURL('**/buscARTE_perfil_publico.html?id=' + second);
    await f.page.goBack();
    await f.page.waitForURL('**?conv=12');
    await f.page.waitForFunction(second => document.getElementById('chat-persona').getAttribute('href')?.endsWith(second), second);
    assert.equal(await f.page.locator('#chat-header-name').textContent(), 'Tomás Escenario');
  });

  test('URL-selected conversation preserves the announcement context and confirms reading on the server', async t => {
    const f = await setup(t, { query: '?conv=11' });
    await f.page.waitForFunction(() => document.getElementById('chat-persona').hasAttribute('href'));
    assert.equal(await f.page.locator('#chat-context-link').getAttribute('href'), 'buscARTE_anuncio_detalle.html?id=51');
    assert.equal(await f.page.locator('#chat-context-text').textContent(), 'Sonido para una fecha');
    if (!f.calls.readIds.has(701)) {
      await f.page.waitForResponse(r => r.request().method() === 'PATCH' && r.url().includes('functions/datos'));
    }
    assert.ok(f.calls.readIds.has(701));
    await open(f, '12');
    assert.equal(await f.page.locator('#chat-context-bar').isVisible(), false);
    assert.equal(await f.page.locator('#chat-context-link').isVisible(), false);
  });

  test('opening a profile while messages are still loading retains the selected conversation for Back', async t => {
    const gate = deferred();
    t.after(() => gate.resolve());
    const f = await setup(t, { responses: { [first]: { gate } } });
    await f.page.evaluate(() => { abrirConvPorId('11'); });
    await f.page.waitForURL('**?conv=11');
    await f.page.locator('#chat-ver-perfil').click();
    await f.page.waitForURL('**/buscARTE_perfil_publico.html?id=' + first);
    gate.resolve();
    await f.page.goBack();
    await f.page.waitForURL('**?conv=11');
    await f.page.waitForFunction(first => document.getElementById('chat-persona').getAttribute('href')?.endsWith(first), first);
    assert.equal(await f.page.locator('#chat-header-name').textContent(), 'Marina de la Comunidad');
  });

  test('missing/deleted profile clears previous links and shows a non-interactive explanation', async t => {
    const f = await setup(t, { profiles: [profile(first, 'Marina')] });
    await open(f);
    await open(f, '12');
    assert.equal(await f.page.locator('#chat-header-name').textContent(), 'Perfil no disponible');
    assert.equal(await f.page.locator('#chat-header-meta').textContent(), 'Conversación existente');
    assert.equal(await f.page.locator('#chat-persona').getAttribute('href'), null);
    assert.equal(await f.page.locator('#chat-persona').getAttribute('aria-disabled'), 'true');
    assert.equal(await f.page.locator('#chat-ver-perfil').getAttribute('href'), null);
    assert.equal(await f.page.locator('#chat-ver-perfil').isVisible(), false);
    await capture(f.page, 'chat-profile-unavailable-390.png');
  });

  test('blank name and absent image retain usable links, initials fallback and nonempty accessible name', async t => {
    const f = await setup(t, { profiles: [profile(first, '')] });
    await open(f);
    assert.equal(await f.page.locator('#chat-header-name').textContent(), 'Usuario');
    assert.equal(await f.page.locator('#chat-header-avatar').textContent(), 'U');
    assert.equal(await f.page.locator('#chat-persona').getAttribute('aria-label'), 'Ver perfil de Usuario');
  });

  test('names are text and profile IDs cannot inject query parameters or fragments', async t => {
    const id = 'fixture?id=other&x=1#fragment';
    const name = '<img src=x onerror=window.__injected=1> Persona';
    const f = await setup(t, { conversations: [conversation('11', me, id)], profiles: [profile(id, name, { foto_url: 'https://fixtures.invalid/portrait.svg' })] });
    await open(f);
    assert.equal(await f.page.locator('#chat-header-name').textContent(), name);
    assert.equal(await f.page.locator('#chat-header-name img').count(), 0);
    assert.equal(await f.page.evaluate(() => window.__injected), undefined);
    const href = await f.page.locator('#chat-persona').getAttribute('href');
    assert.equal(href, 'buscARTE_perfil_publico.html?id=' + encodeURIComponent(id));
    assert.equal(new URL(href, origin).searchParams.get('id'), id);
    assert.equal(new URL(href, origin).hash, '');
  });

  test('self-conversation or missing participant ID never becomes a profile shortcut', async t => {
    for (const id of [me, null, '', 'undefined']) {
      const f = await setup(t, { conversations: [conversation('11', me, id)], profiles: [profile(id, 'Datos incompletos')] });
      await open(f);
      assert.equal(await f.page.locator('#chat-persona').getAttribute('href'), null);
      assert.equal(await f.page.locator('#chat-ver-perfil').isVisible(), false);
    }
  });

  test('demo conversation IDs cannot link to unrelated real profiles', async t => {
    const f = await setup(t, { demo: true });
    await open(f, '1');
    assert.equal(await f.page.locator('#chat-persona').getAttribute('href'), null);
    assert.equal(await f.page.locator('#chat-ver-perfil').isVisible(), false);
    assert.equal(await f.page.locator('#chat-header-meta').textContent(), 'Conversación de demostración');
    // The signed-in global navigation may refresh the owner's unread badge.
    // Demo participants must never trigger history, profile lookups or writes.
    for (const request of f.calls.api) {
      assert.equal(request.method, 'GET');
      assert.equal(request.path, '/rest/v1/mensajes');
      const query = new URLSearchParams(request.query);
      assert.equal(query.get('para_user_id'), 'eq.' + me);
      assert.equal(query.get('or'), '(leido.eq.false,leido.is.null)');
      assert.equal(query.get('select'), 'id,de_user_id,para_user_id,created_at,leido');
    }
  });

  for (const status of [null, 500]) {
    test(`rapid conversation switch ignores the earlier ${status ? 'failed' : 'successful'} response`, async t => {
      const gate = deferred();
      t.after(() => gate.resolve());
      const f = await setup(t, {
        responses: { [first]: { gate, status, rows: [message(first, 'Respuesta vieja')] } },
        expectedConsoleErrors: status ? ['Failed to load resource: the server responded with a status of 500 (Internal Server Error)'] : []
      });
      await f.page.evaluate(() => { window.__firstOpen = abrirConv(decorateConv(conversaciones.find(c => c.id === '11'))); });
      await f.page.waitForFunction(() => document.getElementById('chat-header-name').textContent.includes('Marina'));
      await open(f, '12');
      gate.resolve();
      await f.page.evaluate(() => window.__firstOpen);
      assert.match(f.page.url(), /\?conv=12$/);
      assert.match(await f.page.locator('#chat-persona').getAttribute('href'), new RegExp(second + '$'));
      assert.match(await f.page.locator('#chat-messages').innerText(), /Mensaje de Tomás/);
      assert.doesNotMatch(await f.page.locator('#chat-messages').innerText(), /Respuesta vieja|No se pudieron/);
    });
  }

  test('sending uses one idempotent server request addressed to the selected participant and conversation', async t => {
    const f = await setup(t, { allowWrites: true, profiles: [profile(first, 'Marina', { email: 'fixture@example.invalid' }), profile(second, 'Tomás')] });
    await open(f);
    await f.page.locator('#chat-input').fill('Mensaje sintético de prueba');
    await f.page.locator('#chat-send-btn').click();
    await f.page.waitForFunction(() => !document.getElementById('chat-input').value);
    const sends = f.calls.api.filter(c => c.method === 'POST' && c.path === '/rest/v1/mensajes');
    assert.equal(sends.length,1);
    const {request_id,...payload} = sends[0].body;
    assert.match(request_id,/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i);
    assert.deepEqual(payload,{de_user_id:Number(me),para_user_id:Number(first),conversacion_id:11,contenido:'Mensaje sintético de prueba'});
  });

  test('a pending send rejects repeated Enter/click calls and keeps a new draft', async t => {
    const gate = deferred(); t.after(() => gate.resolve());
    const f = await setup(t, { allowWrites:true, postGate:gate });
    await open(f);
    await f.page.locator('#chat-input').fill('Primer mensaje');
    await f.page.evaluate(() => { window.__send = sendMessage(); sendMessage(); });
    await f.page.waitForFunction(() => enviandoMensaje);
    await f.page.locator('#chat-input').fill('Nuevo borrador');
    await f.page.keyboard.press('Enter');
    assert.equal(await f.page.locator('#chat-send-btn').isDisabled(), true);
    gate.resolve(); await f.page.evaluate(() => window.__send);
    assert.equal(f.calls.api.filter(c => c.method === 'POST' && c.path === '/rest/v1/mensajes').length, 1);
    assert.equal(await f.page.locator('#chat-input').inputValue(), 'Nuevo borrador');
    assert.equal(await f.page.locator('#chat-send-btn').isDisabled(), false);
  });

  test('switching conversations during a send keeps its original recipient and thread and the new draft', async t => {
    const gate = deferred(); t.after(() => gate.resolve());
    const f = await setup(t, { allowWrites:true, postGate:gate, profiles:[
      profile(first, 'Marina', { email:'first@example.invalid' }), profile(second, 'Tomás', { email:'second@example.invalid' })
    ] });
    await open(f);
    await f.page.locator('#chat-input').fill('Para Marina');
    await Promise.all([
      f.page.waitForRequest(r => r.method() === 'POST' && new URL(r.url()).searchParams.get('path') === '/rest/v1/mensajes'),
      f.page.evaluate(() => { window.__send = sendMessage(); })
    ]);
    await open(f, '12');
    await f.page.locator('#chat-input').fill('Borrador para Tomás');
    gate.resolve(); await f.page.evaluate(() => window.__send);
    const sends = f.calls.api.filter(c => c.method==='POST' && c.path==='/rest/v1/mensajes');
    assert.equal(sends.length,1);
    assert.equal(String(sends[0].body.para_user_id),first);
    assert.equal(String(sends[0].body.conversacion_id),'11');
    assert.equal(await f.page.locator('#chat-input').inputValue(), 'Borrador para Tomás');
    assert.match(f.page.url(), /conv=12$/);
  });
}

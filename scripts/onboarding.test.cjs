const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.env.BUSCARTE_PLAYWRIGHT_MODULE || 'playwright');

const root = path.resolve(__dirname, '..');
const origin = 'https://buscarte.test';
const source = fs.readFileSync(path.join(root, 'buscARTE_registro.html'), 'utf8');
const controller = fs.readFileSync(path.join(root, 'assets/js/registro-captcha.js'), 'utf8');
const staticFiles = new Set(JSON.parse(fs.readFileSync(path.join(root,'site-files.json'),'utf8')));
const roles = {
  artista: { step: 'perfil', box: 'hcaptcha-box-perfil', create: 'crearPerfil' },
  negocio: { step: 'negocio-contacto', box: 'hcaptcha-box', create: 'crearNegocio' },
  visitante: { step: 'visitante', box: 'hcaptcha-box-visitante', create: 'crearVisitante' }
};
const rpcKeys = ['captcha_token', 'email_marketing_opt_in', 'terms_version', 'terms_accepted',
  'p_email', 'p_password', 'p_nombre', 'p_provincia', 'p_ciudad', 'p_barrio', 'p_instrumento',
  'p_generos', 'p_disponibilidad', 'p_referentes', 'p_bio', 'p_tipo_cuenta', 'p_rubro', 'p_campos_especificos'].sort();
// Independent expectations: presentation can broaden a label without renaming
// the established rubro values, section IDs or serialized profile keys.
const artistRubros = {
  musica: { title:'Tu música 🎸', success:'🎵 músicos', objective:'Banda estable', sections:[] },
  actuacion: { title:'Actuación & escena 🎭', success:'🎭 artistas de escena', objective:'Busco obra/proyecto', sections:[['chips-rol-actuacion','rol','Actor/Actriz'],['chips-tipo-escena','tipo_escena','Drama']] },
  audiovisual: { title:'Audiovisual & fotografía 🎬', success:'🎬 artistas audiovisuales y fotógrafos', objective:'Busco proyectos', sections:[['chips-rol-av','rol','Videomaker'],['chips-esp-av','especialidad','Publicidad']] },
  modelaje: { title:'Modelaje 👗', success:'👗 modelos', objective:'Proyecto estable', sections:[['chips-tipo-modelo','tipo_trabajo','Editorial'],['chips-genero-modelo','genero','Hombre']] },
  diseno: { title:'Diseño & artes visuales ✏️', success:'✏️ artistas visuales', objective:'Proyecto estable', sections:[['chips-rol-diseno','rol','Ilustrador / Dibujante'],['chips-estilo-diseno','estilo','Realismo'],['chips-soporte-diseno','soporte','Digital']] },
  tatuaje: { title:'Tatuaje & arte corporal 🖋️', success:'🖋️ artistas de tatuaje y arte corporal', objective:'Proyecto estable', sections:[['chips-rol-tatu','rol','Tatuador'],['chips-estilo-tatu','estilo','Realismo'],['chips-color-tatu','color','Blanco y negro']] },
  danza: { title:'Danza 💃', success:'💃 artistas de danza', objective:'Proyecto estable', sections:[['chips-rol-danza','rol','Bailarín/a'],['chips-disciplina-danza','disciplina','Contemporáneo'],['chips-nivel-danza','nivel','Amateur']] },
  maquillaje: { title:'Maquillaje, vestuario & FX 💄', success:'💄 artistas de maquillaje, vestuario y FX', objective:'Proyecto estable', sections:[['chips-rol-maq','rol','Maquillador artístico'],['chips-esp-maq','especialidad','Artístico']] },
  circo: { title:'Circo & artes escénicas 🎪', success:'🎪 artistas de circo y artes escénicas', objective:'Proyecto estable', sections:[['chips-rol-circo','especialidad','Acróbata'],['chips-modalidad-circo','modalidad','Calle']] },
  escritura: { title:'Escritura & guión ✍️', success:'✍️ escritores, guionistas y letristas', objective:'Proyecto estable', sections:[['chips-rol-escritura','rol','Guionista'],['chips-formato-escritura','formato','Guion cine / TV']] }
};
let browser;
before(async () => { browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined }); });
after(async () => { await browser?.close(); });

// Every service is synthetic. In particular, the registration RPC, welcome email,
// optional photos and reference suggestions can never reach real accounts.
function fakeCaptcha() {
  return `(() => {
    const state = window.__onboardingCaptcha = { widgets: {}, seq: 0, resets: [] };
    window.hcaptcha = {
      render(boxId, options) {
        const id = 'fixture-' + (++state.seq);
        const frame = document.createElement('iframe');
        frame.title = 'Captcha simulado, sin altas reales'; frame.width = '164'; frame.height = '144'; frame.style.border = '0';
        frame.srcdoc = '<body style="background:#222;color:#fff;font:14px sans-serif">☐ Soy humano<br>SIMULACIÓN LOCAL</body>';
        document.getElementById(boxId).appendChild(frame);
        state.widgets[id] = { boxId, options, response: '' }; return id;
      },
      getResponse(id) { return state.widgets[id]?.response || ''; },
      reset(id) { state.resets.push(id); state.widgets[id].response = ''; },
      remove(id) { document.getElementById(state.widgets[id].boxId).replaceChildren(); delete state.widgets[id]; }
    };
    state.widget = boxId => Object.values(state.widgets).find(w => w.boxId === boxId);
    state.solve = boxId => { const w = state.widget(boxId); w.response = 'onboarding-fixture-token'; w.options.callback(w.response); };
    state.expire = boxId => state.widget(boxId).options['expired-callback']();
    window.buscarteCaptchaLoaded();
  })();`;
}

async function setup(t, options = {}) {
  const width = options.width || 390;
  const context = await browser.newContext({ viewport: { width, height: 844 }, isMobile: width < 768, hasTouch: width < 768, serviceWorkers: 'block' });
  const calls = { rpc: [], emails: [], optional: [], secure:[], events:[], unexpected: [], errors: [], alerts: [] };
  let sessionUser = null;
  let releaseRpc;
  const rpcGate = new Promise(resolve => { releaseRpc = resolve; });
  if (!options.pending) releaseRpc();
  t.after(async () => {
    releaseRpc();
    await context.close();
    assert.deepEqual(calls.unexpected, [], 'All external requests must remain mocked or blocked');
    assert.deepEqual(calls.errors, [], 'No uncaught JavaScript errors');
  });
  if (typeof context.routeWebSocket === 'function') await context.routeWebSocket('**/*', socket => { calls.unexpected.push('WebSocket'); socket.close(); });
  await context.addInitScript(() => { localStorage.setItem('buscarte_meta_consent_v1', 'denied'); });
  await context.route('**/*', async route => {
    const request = route.request();
    let url = new URL(request.url());
    const method = request.method();
    if (url.origin === origin && method === 'GET') {
      if (url.pathname === '/buscARTE_registro.html') return route.fulfill({ contentType: 'text/html', body: source });
      if (url.pathname === '/assets/js/registro-captcha.js') return route.fulfill({ contentType: 'application/javascript', body: controller });
      if (url.pathname === '/assets/js/meta-pixel.js') return route.fulfill({ contentType: 'application/javascript', body: '// Tracking is disabled in this isolated fixture.' });
      if (['/buscARTE_login.html', '/buscARTE_perfil.html', '/buscARTE_busqueda.html', '/buscARTE_anuncios.html', '/index.html'].includes(url.pathname)) {
        return route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Destino sintético</title><p>Sin servicios reales</p>' });
      }
      if (['/manifest.json', '/favicon.ico'].includes(url.pathname)) return route.fulfill({ body: '{}' });
      const relative=url.pathname.slice(1);
      if (staticFiles.has(relative) && relative.startsWith('assets/')) return route.fulfill({ contentType:({'.js':'application/javascript','.css':'text/css','.webp':'image/webp','.png':'image/png'})[path.extname(relative)]||'application/octet-stream',body:fs.readFileSync(path.join(root,relative)) });
    }
    if (url.hostname === 'js.hcaptcha.com' && url.pathname === '/1/api.js' && method === 'GET') {
      return route.fulfill({ contentType: 'application/javascript', body: fakeCaptcha() });
    }
    if (url.hostname === 'fonts.googleapis.com' && method === 'GET') return route.fulfill({ contentType: 'text/css', body: '' });
    if (url.origin === origin && url.pathname === '/.netlify/functions/sesion' && method === 'GET') {
      return route.fulfill({status:sessionUser ? 200 : 401,contentType:'application/json',body:JSON.stringify(sessionUser ? {user:sessionUser} : {code:'SESSION_REQUIRED'})});
    }
    if (url.origin === origin && url.pathname === '/.netlify/functions/datos') {
      url = new URL(url.searchParams.get('path'), 'https://fixture.invalid');
      assert.equal(url.origin, 'https://fixture.invalid');
      assert.equal(request.headers().authorization, undefined);
      assert.equal(request.headers().apikey, undefined);
      if (url.pathname === '/rest/v1/rpc/registrar_usuario' && method === 'POST') {
        const registration = request.postDataJSON();
        calls.rpc.push(registration);
        assert.equal(registration.captcha_token, 'onboarding-fixture-token');
        assert.equal(registration.terms_accepted, true);
        assert.equal(registration.terms_version, '2026-10-15');
        assert.equal(registration.email_marketing_opt_in, false);
        await rpcGate;
        if (options.abortRpc) return route.abort('connectionfailed');
        const body = Object.hasOwn(options, 'rpcResult') ? options.rpcResult : { id: 210 };
        const id = (Array.isArray(body) ? body[0] : body)?.id;
        if ((!options.rpcStatus || options.rpcStatus === 200) && id) {
          sessionUser = {id,nombre:registration.p_nombre,email:registration.p_email,tipo_cuenta:registration.p_tipo_cuenta,
            rubro:registration.p_rubro,referentes:registration.p_referentes,generos:registration.p_generos};
        }
        return route.fulfill({ status: options.rpcStatus || 200, contentType: 'application/json', body: JSON.stringify(body) });
      }
      if (url.pathname === '/rest/v1/artistas_sugeridos' && ['GET', 'POST', 'PATCH'].includes(method)) {
        calls.optional.push({ path: url.pathname, method, body: method === 'GET' ? null : request.postDataJSON() });
        return route.fulfill({ contentType: 'application/json', body: method === 'GET' ? '[]' : '{}' });
      }
      if (url.pathname.startsWith('/storage/v1/object/fotos-perfil/') && method === 'POST') {
        calls.events.push('upload');
        calls.optional.push({ path: url.pathname, method });
        return route.fulfill({ status:options.uploadStatus||200, contentType: 'application/json', body: '{}' });
      }
    }
    if (url.origin===origin && url.pathname==='/.netlify/functions/guardar-perfil' && method==='POST') {
      const body=request.postDataJSON(); calls.secure.push(body); calls.events.push(body.operation==='verify'?'verify':Object.hasOwn(body.changes,'foto_url')?'photo':'age');
      const status=body.operation==='verify'?(options.verifyStatus||200):options.secureStatus||200;
      if (status === 401) {
        sessionUser = null;
        return route.fulfill({status,contentType:'application/json',body:JSON.stringify({code:'SESSION_REQUIRED'})});
      }
      const rows=Object.hasOwn(options,'secureRows')?options.secureRows:[{id:body.profileId,...body.changes}];
      return route.fulfill({status,contentType:'application/json',body:JSON.stringify(rows)});
    }
    if (url.origin === origin && url.pathname === '/.netlify/functions/send-email' && method === 'POST') {
      calls.emails.push(request.postDataJSON());
      return route.fulfill({ contentType: 'application/json', body: '{}' });
    }
    calls.unexpected.push(method + ' ' + url.origin + url.pathname);
    return route.abort();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(7000);
  page.on('pageerror', error => calls.errors.push(error.message));
  page.on('dialog', async dialog => { calls.alerts.push(dialog.message()); await dialog.dismiss(); });
  await page.goto(origin + '/buscARTE_registro.html');
  const active = async step => { await page.waitForSelector('#step-' + step + '.active'); };
  const next = async step => { await page.locator('#step-' + step + ' .btn-next:not(#registro-detalles-artisticos)').first().click(); };
  const back = async step => { await page.locator('#step-' + step + ' .btn-back').first().click(); };
  async function start(role = 'artista', fields = {}) {
    await page.locator('#tipo-' + role).click();
    await next('tipo');
    await active('cuenta');
    await page.locator('#reg-nombre').fill(fields.name ?? 'Persona sintética');
    await page.locator('#reg-email').fill(fields.email ?? 'persona@example.invalid');
    await page.locator('#reg-password').fill(fields.password ?? 'Fixture-only-123!');
    await page.locator('#reg-terms-accepted').check();
    if (fields.province !== '') await page.locator('#sel-provincia').selectOption(fields.province ?? 'Buenos Aires');
  }
  async function final(role = 'artista', rubro = 'danza') {
    await start(role);
    await next('cuenta');
    if (role === 'artista') {
      await active('rubro');
      await page.locator(`#rubro-grid button[onclick*="seleccionarRubro('${rubro}'"]`).click();
      await next('rubro');
    } else if (role === 'negocio') {
      await active('negocio');
      assert.equal(await page.locator('#neg-nombre').inputValue(), 'Persona sintética', 'Business name is carried forward from account details');
      await page.locator('#neg-tipo').selectOption('Sala de ensayo');
      await next('negocio');
    }
    await active(roles[role].step);
    await captcha('ready', role);
  }
  async function captcha(state, role = 'artista') {
    await page.waitForFunction(({ id, state }) => document.getElementById(id).closest('.captcha-panel').dataset.state === state, { id: roles[role].box, state });
  }
  async function solve(role = 'artista') {
    await page.evaluate(id => __onboardingCaptcha.solve(id), roles[role].box);
    await captcha('verified', role);
  }
  async function submit(role = 'artista') { await next(roles[role].step); }
  async function noSession() {
    assert.equal(await page.evaluate(() => localStorage.getItem('ba_logged')), null);
    assert.equal(await page.evaluate(() => localStorage.getItem('ba_user_id')), null);
    assert.equal(calls.emails.length, 0);
  }
  return { page, calls, start, final, active, next, back, captcha, solve, submit, noSession, releaseRpc };
}

async function assertFits(page, width, selectors) {
  assert.equal(await page.evaluate(() => innerWidth), width, 'Physical viewport must not auto-shrink');
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'No horizontal overflow');
  for (const selector of selectors) {
    for (const item of await page.locator(selector).all()) {
      const box = await item.boundingBox();
      assert.ok(box && box.x >= -1 && box.x + box.width <= width + 1, `${selector} fits ${width}px: ${JSON.stringify(box)}`);
    }
  }
}

async function captureRubro(page, name) {
  if (!process.env.BUSCARTE_QA_OUTPUT) return;
  const output = path.resolve(process.env.BUSCARTE_QA_OUTPUT);
  const relative = path.relative(root, output);
  assert.ok(relative.startsWith('..' + path.sep) || path.isAbsolute(relative), 'Rubro captures stay outside the repository');
  fs.mkdirSync(output, { recursive:true });
  await page.screenshot({ path:path.join(output, name), animations:'disabled' });
}

for (const [rubro, expected] of Object.entries(artistRubros)) for (const width of [320, 390, 1280]) {
  test(`${rubro}: four-screen quick signup accepts only account details and chosen category at ${width}px`, async t => {
    const f = await setup(t, { width });
    await f.final('artista', rubro);
    assert.equal(await f.page.locator('#registro-perfil-opcional').getAttribute('open'), null);
    assert.equal(await f.page.locator('#step-musica').isVisible(), false);
    assert.equal(await f.page.locator('#step-referentes').isVisible(), false);
    assert.equal(await f.page.locator('#step-campos').isVisible(), false, 'The quick route does not force artistic detail screens');
    assert.match(await f.page.locator('#registro-progreso').innerText(), /Paso 4 de 4/);
    assert.doesNotMatch(await f.page.locator('#step-rubro .form-subtitle').textContent(), /instrument|música|principal/i, 'Shared rubro instructions apply to every artist');
    await assertFits(f.page, width, ['#step-perfil .form-title','#step-perfil .captcha-panel','#step-perfil .btn-next','#registro-perfil-opcional']);
    await f.submit();
    assert.equal(f.calls.rpc.length, 0, 'Skipping optional fields cannot bypass captcha');
    await f.solve();
    await f.submit();
    await f.active('exito');
    assert.equal(f.calls.rpc.length, 1);
    const body = f.calls.rpc[0];
    assert.deepEqual(Object.keys(body).sort(), rpcKeys);
    assert.equal(body.p_tipo_cuenta, 'artista');
    assert.equal(body.p_rubro, rubro);
    assert.equal(body.p_nombre, 'Persona sintética');
    assert.equal(body.p_provincia, 'Buenos Aires');
    for (const key of ['p_ciudad', 'p_barrio', 'p_instrumento', 'p_generos', 'p_disponibilidad', 'p_referentes', 'p_bio']) assert.equal(body[key], '', key + ' stays genuinely optional');
    assert.deepEqual(body.p_campos_especificos, {});
    assert.deepEqual(f.calls.optional, []);
    assert.equal(f.calls.emails.length, 0);
    assert.equal(await f.page.evaluate(() => localStorage.getItem('ba_user_id')), '210');
    assert.equal(await f.page.evaluate(() => localStorage.getItem('ba_rubro')), rubro);
    assert.equal(await f.page.locator('#exito-btn').getAttribute('href'), 'buscARTE_busqueda.html?rubro=' + rubro);
    assert.equal(await f.page.locator('#exito-completar').isVisible(), true);
    assert.equal(await f.page.locator('#exito-completar').getAttribute('href'), 'buscARTE_perfil.html#completar');
    assert.equal(await f.page.locator('#exito-sub').innerText(), `Tu cuenta y tu perfil inicial ya están creados. Empezá a buscar ${expected.success} o completá tu presentación a tu ritmo.`);
    await assertFits(f.page, width, ['#exito-sub','#exito-btn','#exito-completar']);
    await captureRubro(f.page, `registro-${rubro}-rapido-exito-${width}.png`);
    await f.page.locator('#exito-btn').click();
    await f.page.waitForURL(origin + '/buscARTE_busqueda.html?rubro=' + rubro);
  });
}

for (const [rubro, expected] of Object.entries(artistRubros)) {
  test(`${rubro}: optional mobile details show only their own fields and preserve existing payload keys`, async t => {
    const f = await setup(t, { width:320 });
    await f.start(); await f.next('cuenta'); await f.active('rubro');
    await f.page.locator(`#rubro-grid button[onclick*="seleccionarRubro('${rubro}'"]`).click();
    await f.page.locator('#registro-detalles-artisticos').click();
    const optionalStep = rubro === 'musica' ? 'musica' : 'campos';
    await f.active(optionalStep);
    assert.match(await f.page.locator('#registro-progreso').innerText(), /Detalles opcionales/);
    assert.equal(await f.page.locator('#step-' + optionalStep + ' .form-title').innerText(), expected.title);
    const campos = {};
    if (rubro === 'musica') {
      assert.equal(await f.page.locator('#step-campos').isVisible(), false);
      await f.page.locator('#chips-instrumentos').getByRole('button', { name:'Guitarra', exact:true }).click();
      await f.page.locator('#chips-generos').getByRole('button', { name:'Rock', exact:true }).click();
      await assertFits(f.page, 320, ['#step-musica .chip','#step-musica .btn-next']);
      await captureRubro(f.page, 'registro-musica-detalles-320.png');
      await f.next('musica'); await f.active('referentes');
      await f.next('referentes');
    } else {
      assert.equal(await f.page.locator('#step-musica').isVisible(), false);
      assert.equal(await f.page.locator('#step-referentes').isVisible(), false);
      assert.equal(await f.page.locator('#chips-instrumentos').isVisible(), false);
      assert.deepEqual(await f.page.locator('#campos-contenido .chips').evaluateAll(groups => groups.map(group => group.id)), expected.sections.map(section => section[0]));
      for (const [id, key, value] of expected.sections) {
        assert.equal(await f.page.locator('#' + id).isVisible(), true);
        await f.page.locator('#' + id).getByRole('button', { name:value, exact:true }).click();
        campos[key] = [value];
      }
      await assertFits(f.page, 320, ['#step-campos .form-title','#campos-contenido .chip','#step-campos .btn-next']);
      await captureRubro(f.page, `registro-${rubro}-detalles-320.png`);
      await f.next('campos');
    }
    await f.active('perfil'); await f.captcha('ready');
    await f.page.locator('#registro-perfil-opcional > summary').click();
    assert.equal(await f.page.locator('#objetivo-grid .objetivo-title').first().innerText(), expected.objective);
    if (rubro !== 'musica') assert.doesNotMatch(await f.page.locator('#objetivo-grid').innerText(), /banda estable|busco músicos|zapada|solo tocar/i);
    await f.page.locator('#objetivo-grid .objetivo-card').first().click();
    await f.solve(); await f.submit(); await f.active('exito');
    assert.equal(f.calls.rpc.length, 1);
    const body = f.calls.rpc[0];
    assert.deepEqual(Object.keys(body).sort(), rpcKeys);
    assert.equal(body.p_rubro, rubro);
    assert.equal(body.p_tipo_cuenta, 'artista');
    assert.deepEqual(body.p_campos_especificos, campos);
    assert.equal(body.p_disponibilidad, expected.objective);
    assert.equal(body.p_instrumento, rubro === 'musica' ? 'Guitarra' : '');
    assert.equal(body.p_generos, rubro === 'musica' ? 'Rock' : '');
    assert.equal(body.p_referentes, '');
    assert.deepEqual(f.calls.optional, [], 'No unrelated references, photo or profile writes');
    assert.equal(f.calls.emails.length, 0, 'Welcome email is delivered by the server only');
    assert.ok((await f.page.locator('#exito-sub').innerText()).includes(expected.success));
    assert.equal(await f.page.locator('#exito-btn').getAttribute('href'), 'buscARTE_busqueda.html?rubro=' + rubro);
  });
}

for (const role of ['negocio', 'visitante']) {
  test(`${role}: existing account type keeps its minimal contract without artist completion prompts`, async t => {
    const f = await setup(t);
    await f.final(role);
    await f.solve(role);
    await f.submit(role);
    await f.active('exito');
    assert.equal(f.calls.rpc.length, 1);
    assert.deepEqual(Object.keys(f.calls.rpc[0]).sort(), rpcKeys);
    assert.equal(f.calls.rpc[0].p_tipo_cuenta, role);
    assert.equal(f.calls.rpc[0].p_rubro, role === 'negocio' ? 'Sala de ensayo' : '');
    assert.equal(f.calls.rpc[0].p_nombre, 'Persona sintética');
    assert.deepEqual(f.calls.rpc[0].p_campos_especificos, {});
    assert.equal(await f.page.locator('#exito-completar').isVisible(), false);
    assert.equal(f.calls.emails.length, 0);
    assert.deepEqual(f.calls.optional, []);
    if (role === 'visitante') assert.equal(await f.page.locator('#exito-btn').getAttribute('href'), 'buscARTE_anuncios.html?tipo=vende');
  });
}

for (const [field, value] of [['name', ''], ['email', 'no-email'], ['password', 'short'], ['province', '']]) {
  test(`minimal signup still rejects missing/invalid ${field}`, async t => {
    const f = await setup(t);
    await f.start('artista', { [field]: value });
    await f.next('cuenta');
    await f.active('cuenta');
    assert.equal(f.calls.rpc.length, 0);
    await f.noSession();
  });
}

test('quick path cannot proceed without a chosen artistic category', async t => {
  const f = await setup(t);
  await f.start(); await f.next('cuenta'); await f.active('rubro');
  await f.next('rubro'); await f.active('rubro');
  assert.equal(f.calls.rpc.length, 0);
});

test('quick path returns to category selection and preserves account fields', async t => {
  const f = await setup(t);
  await f.final(); await f.back('perfil'); await f.active('rubro');
  await f.back('rubro'); await f.active('cuenta');
  assert.equal(await f.page.locator('#reg-nombre').inputValue(), 'Persona sintética');
  assert.equal(await f.page.locator('#reg-email').inputValue(), 'persona@example.invalid');
  assert.equal(await f.page.locator('#reg-password').inputValue(), 'Fixture-only-123!');
  assert.equal(await f.page.locator('#registro-cuenta-opcional').getAttribute('open'), null);
});

test('expired verification on the shortened path requires a new captcha response', async t => {
  const f = await setup(t);
  await f.final(); await f.solve();
  await f.page.evaluate(() => __onboardingCaptcha.expire('hcaptcha-box-perfil'));
  await f.captcha('expired'); await f.submit();
  assert.equal(f.calls.rpc.length, 0);
  await f.page.locator('#step-perfil .captcha-retry').click();
  await f.captcha('ready'); await f.solve(); await f.submit(); await f.active('exito');
  assert.equal(f.calls.rpc.length, 1);
});

for (const role of Object.keys(roles)) {
  test(`${role}: pending registration is single-flight, including repeated handler invocation`, async t => {
    const f = await setup(t, { pending: true });
    await f.final(role); await f.solve(role); await f.submit(role);
    await f.page.waitForFunction(() => document.querySelector('.form-step.active .btn-next').disabled);
    await f.page.evaluate(({ create, step }) => {
      const button = document.querySelector('#step-' + step + ' .btn-next');
      void window[create](button); void window[create](button);
    }, roles[role]);
    assert.equal(f.calls.rpc.length, 1);
    f.releaseRpc(); await f.active('exito');
    assert.equal(f.calls.rpc.length, 1);
    assert.equal(f.calls.emails.length, 0);
    await f.page.evaluate(({ create, step }) => {
      void window[create](document.querySelector('#step-' + step + ' .btn-next'));
    }, roles[role]);
    assert.equal(f.calls.rpc.length, 1, 'A successful registration cannot be submitted again from a retained handler');
  });
  for (const [label, rpcResult] of [['empty object', {}], ['empty array', []]]) {
    test(`${role}: HTTP 200 with ${label} cannot fabricate successful signup`, async t => {
      const f = await setup(t, { rpcResult });
      await f.final(role); await f.solve(role); await f.submit(role);
      await f.captcha('ready', role);
      await f.active(roles[role].step);
      assert.equal(f.calls.rpc.length, 1);
      await f.noSession();
    });
  }
  test(`${role}: backend error preserves fields and requires renewed verification`, async t => {
    const f = await setup(t, { rpcStatus: 500, rpcResult: { error: 'synthetic backend failure' } });
    await f.final(role); await f.solve(role); await f.submit(role); await f.captcha('ready', role);
    assert.equal(f.calls.rpc.length, 1);
    assert.equal(await f.page.locator('#reg-password').inputValue(), 'Fixture-only-123!');
    await f.submit(role); assert.equal(f.calls.rpc.length, 1);
    await f.noSession();
  });
  test(`${role}: duplicate email leads to login without a second signup`, async t => {
    const f = await setup(t, { rpcStatus: 409, rpcResult: { error: 'duplicate key value violates unique constraint' } });
    await f.final(role); await f.solve(role); await f.submit(role);
    await f.page.waitForURL(origin + '/buscARTE_login.html');
    assert.equal(f.calls.rpc.length, 1);
    await f.noSession();
  });
}

test('network failure on quick signup cannot create a local logged-in state', async t => {
  const f = await setup(t, { abortRpc: true });
  await f.final(); await f.solve(); await f.submit(); await f.active('exito');
  assert.match(await f.page.locator('#exito-sub').innerText(), /No pudimos confirmar si se creó tu cuenta/);
  assert.equal(await f.page.locator('#exito-btn').getAttribute('href'), 'buscARTE_login.html');
  await f.page.evaluate(() => crearPerfil(document.querySelector('#step-perfil .btn-next')));
  assert.equal(f.calls.rpc.length, 1); await f.noSession();
});

test('RPC array response remains compatible with shortened signup', async t => {
  const f = await setup(t, { rpcResult: [{ id: 211 }] });
  await f.final(); await f.solve(); await f.submit(); await f.active('exito');
  assert.equal(await f.page.evaluate(() => localStorage.getItem('ba_user_id')), '211');
});

for (const [role, method] of [['artista', 'setItem'], ['negocio', 'setItem'], ['visitante', 'setItem'], ['negocio', 'removeItem'], ['visitante', 'removeItem']]) {
  test(`${role}: storage ${method} failure after confirmed creation offers login without another signup`, async t => {
    const f = await setup(t);
    await f.final(role); await f.solve(role);
    await f.page.evaluate(method => {
      window.__storageFailureCalls = 0;
      const previous = Storage.prototype[method];
      Storage.prototype[method] = function (key, ...args) {
        if (String(key).startsWith('ba_')) { window.__storageFailureCalls++; throw new Error('Synthetic storage failure'); }
        return previous.call(this, key, ...args);
      };
    }, method);
    await f.submit(role); await f.active('exito');
    assert.ok(await f.page.evaluate(() => __storageFailureCalls > 0), 'The injected storage failure was actually reached');
    assert.equal(await f.page.locator('#exito-btn').getAttribute('href'), 'buscARTE_login.html');
    assert.equal(await f.page.locator('#exito-completar').isVisible(), false);
    assert.equal(f.calls.rpc.length, 1);
    await f.page.evaluate(({ create, step }) => { void window[create](document.querySelector('#step-' + step + ' .btn-next')); }, roles[role]);
    assert.equal(f.calls.rpc.length, 1, 'A confirmed account must never be recreated because browser storage failed');
  });
}

for (const role of Object.keys(roles)) {
  test(`${role}: optional analytics failure cannot interrupt confirmed signup`, async t => {
    const f = await setup(t);
    await f.final(role); await f.solve(role);
    await f.page.evaluate(() => { window.MetaAds = { trackOnce() { throw new Error('Synthetic analytics failure'); } }; });
    await f.submit(role); await f.active('exito');
    assert.equal(await f.page.evaluate(() => localStorage.getItem('ba_user_id')), '210');
    assert.equal(f.calls.rpc.length, 1);
    assert.notEqual(await f.page.locator('#exito-btn').getAttribute('href'), 'buscARTE_login.html', 'Successful session stays usable despite optional analytics failing');
  });
}

test('optional dance details survive going back to the same category', async t => {
  const f = await setup(t);
  await f.start(); await f.next('cuenta'); await f.active('rubro');
  await f.page.locator('#rubro-grid button[onclick*="seleccionarRubro(\'danza\'"]').click();
  await f.page.locator('#registro-detalles-artisticos').click(); await f.active('campos');
  await f.page.locator('#chips-disciplina-danza .chip').filter({ hasText: /^Tango$/ }).click();
  await f.back('campos'); await f.active('rubro');
  await f.page.locator('#registro-detalles-artisticos').click(); await f.active('campos');
  assert.equal(await f.page.locator('#chips-disciplina-danza .chip.selected').textContent(), 'Tango');
  await f.next('campos'); await f.active('perfil');
  await f.page.locator('#registro-perfil-opcional > summary').click();
  await f.page.locator('#bio-text').fill('Bio sintética que decidí completar ahora.');
  await f.captcha('ready'); await f.solve(); await f.submit(); await f.active('exito');
  assert.deepEqual(f.calls.rpc[0].p_campos_especificos, { disciplina: ['Tango'] });
  assert.equal(f.calls.rpc[0].p_bio, 'Bio sintética que decidí completar ahora.');
});

test('optional music route preserves instruments, genres and references in the unchanged contract', async t => {
  const f = await setup(t);
  await f.start(); await f.next('cuenta'); await f.active('rubro');
  await f.page.locator('#rubro-grid button[onclick*="seleccionarRubro(\'musica\'"]').click();
  await f.page.locator('#registro-detalles-artisticos').click(); await f.active('musica');
  await f.page.locator('#chips-instrumentos .chip').filter({ hasText: /^Guitarra$/ }).click();
  await f.page.locator('#chips-generos .chip').filter({ hasText: /^Rock$/ }).click();
  await f.next('musica'); await f.active('referentes');
  await f.page.locator('#chips-sugerencias .chip').filter({ hasText: /^Soda Stereo$/ }).click();
  await f.next('referentes'); await f.active('perfil');
  await f.captcha('ready'); await f.solve(); await f.submit(); await f.active('exito');
  assert.equal(f.calls.rpc[0].p_instrumento, 'Guitarra');
  assert.equal(f.calls.rpc[0].p_generos, 'Rock');
  assert.equal(f.calls.rpc[0].p_referentes, 'Soda Stereo');
  assert.deepEqual(f.calls.rpc[0].p_campos_especificos, {});
});

test('switching from music to dance does not write stale musical references', async t => {
  const f = await setup(t);
  await f.start(); await f.next('cuenta'); await f.active('rubro');
  await f.page.locator('#rubro-grid button[onclick*="seleccionarRubro(\'musica\'"]').click();
  await f.page.locator('#registro-detalles-artisticos').click(); await f.active('musica');
  await f.page.locator('#chips-instrumentos .chip').filter({ hasText: /^Guitarra$/ }).click();
  await f.next('musica'); await f.active('referentes');
  await f.page.locator('#chips-sugerencias .chip').filter({ hasText: /^Soda Stereo$/ }).click();
  await f.back('referentes'); await f.active('musica'); await f.back('musica'); await f.active('rubro');
  await f.page.locator('#rubro-grid button[onclick*="seleccionarRubro(\'danza\'"]').click();
  await f.next('rubro'); await f.active('perfil'); await f.captcha('ready');
  await f.solve(); await f.submit(); await f.active('exito');
  assert.equal(f.calls.rpc[0].p_rubro, 'danza');
  assert.equal(f.calls.rpc[0].p_instrumento, '');
  assert.equal(f.calls.rpc[0].p_generos, '');
  assert.equal(f.calls.rpc[0].p_referentes, '');
  assert.deepEqual(f.calls.optional, []);
  assert.equal(await f.page.evaluate(() => localStorage.getItem('ba_referentes') || ''), '', 'Musical cache is empty or removed for non-musical signup');
});

for (const fromRole of ['artista', 'negocio']) {
  test(`${fromRole}: changing account type does not upload the previous role's photo`, async t => {
    const f = await setup(t);
    await f.final(fromRole);
    if (fromRole === 'artista') await f.page.locator('#registro-perfil-opcional > summary').click();
    const input = fromRole === 'artista' ? '#reg-foto-input' : '#neg-foto-input';
    await f.page.locator(input).setInputFiles({
      name: 'synthetic-avatar.png', mimeType: 'image/png',
      buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jit0AAAAASUVORK5CYII=', 'base64')
    });
    await f.page.locator(fromRole === 'artista' ? '#reg-foto-preview' : '#neg-foto-preview').waitFor({ state: 'visible' });
    await f.back(roles[fromRole].step);
    await f.active(fromRole === 'artista' ? 'rubro' : 'negocio');
    await f.back(fromRole === 'artista' ? 'rubro' : 'negocio');
    await f.active('cuenta'); await f.back('cuenta'); await f.active('tipo');
    const targetRole = fromRole === 'artista' ? 'negocio' : 'artista';
    await f.final(targetRole);
    await f.solve(targetRole); await f.submit(targetRole); await f.active('exito');
    assert.equal(f.calls.rpc.length, 1);
    assert.equal(f.calls.rpc[0].p_tipo_cuenta, targetRole);
    assert.deepEqual(f.calls.optional, [], 'No upload/PATCH can leak the photo supplied for another account type');
  });
}

for (const width of [320, 390, 1280]) {
  test(`shortened signup keeps visible actions and captcha inside ${width}px`, async t => {
    const f = await setup(t, { width });
    await f.final();
    for (const selector of ['#step-perfil .captcha-panel', '#step-perfil .captcha-retry', '#step-perfil .h-captcha iframe', '#step-perfil .btn-next', '#registro-perfil-opcional']) {
      const box = await f.page.locator(selector).boundingBox();
      assert.ok(box && box.x >= -1 && box.x + box.width <= width + 1, selector + ' fits viewport');
    }
    assert.equal(await f.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
    await f.page.locator('#step-perfil .btn-next').scrollIntoViewIfNeeded();
    const button = await f.page.locator('#step-perfil .btn-next').boundingBox();
    assert.ok(button.height >= 44, 'Creation action retains its mobile touch target');
    assert.ok(button.y >= -1 && button.y + button.height <= 845, 'Creation action can be scrolled fully into view (1px subpixel tolerance): ' + JSON.stringify(button));
    if (process.env.BUSCARTE_QA_OUTPUT) {
      const output = path.resolve(process.env.BUSCARTE_QA_OUTPUT);
      assert.ok(output !== path.join(root, 'dist') && !output.startsWith(path.join(root, 'dist') + path.sep));
      fs.mkdirSync(output, { recursive: true });
      await f.page.screenshot({ path: path.join(output, 'onboarding-final-' + width + '.png'), animations: 'disabled' });
      await f.solve(); await f.submit(); await f.active('exito');
      await f.page.screenshot({ path: path.join(output, 'onboarding-success-' + width + '.png'), animations: 'disabled' });
    }
  });
}

const portrait=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jit0AAAAASUVORK5CYII=', 'base64');
async function optionalPhoto(f, role='artista', age=false) {
  await f.final(role);
  if (role==='artista') {
    await f.page.locator('#registro-perfil-opcional > summary').click();
    if (age) await f.page.locator('#edad-registro').fill('26');
  }
  await f.page.locator(role==='artista'?'#reg-foto-input':'#neg-foto-input').setInputFiles({name:'synthetic-only.png',mimeType:'image/png',buffer:portrait});
  await f.page.locator(role==='artista'?'#reg-foto-preview':'#neg-foto-preview').waitFor({state:'visible'});
  await f.solve(role); await f.submit(role); await f.active('exito');
  await f.page.waitForFunction(()=>registroCreado && !registroEnCurso);
}
for (const role of ['artista','negocio']) {
  test(`${role}: optional photo uses verified owner, timestamp path and secure endpoint without direct profile PATCH`,async t=>{
    const f=await setup(t); await optionalPhoto(f,role,role==='artista');
    assert.deepEqual(f.calls.events,role==='artista'?['age','verify','upload','photo']:['verify','upload','photo']);
    const upload=f.calls.optional.find(c=>c.method==='POST' && c.path.startsWith('/storage/'));
    assert.match(upload.path,/\/fotos-perfil\/210-\d{10,16}\.png$/);
    for (const body of f.calls.secure) {
      assert.equal(body.profileId,210);
      assert.deepEqual(Object.keys(body).sort(), ['changes', 'operation', 'profileId']);
    }
    const photo=f.calls.secure.find(c=>Object.hasOwn(c.changes,'foto_url'));
    assert.deepEqual(Object.keys(photo.changes),['foto_url']);
    assert.match(photo.changes.foto_url,/\/210-\d{10,16}\.png$/);
    assert.equal(await f.page.locator('#reg-password').inputValue(),'');
    assert.match(await f.page.locator('#exito-opcionales').textContent(),/qued.*guardad/);
    assert.equal(await f.page.locator('#exito-opcionales-link').isVisible(),false);
    assert.equal(await f.page.evaluate(()=>[...Object.values(localStorage),...Object.values(sessionStorage)].some(v=>v.includes('Fixture-only-123!'))),false);
  });
}
for (const [label,options,events] of [
  ['rejected verify',{verifyStatus:401},['verify']],
  ['empty verification result',{secureRows:[]},['verify']],
  ['wrong represented owner',{secureRows:[{id:'different-owner'}]},['verify']],
  ['upload failure',{uploadStatus:500},['verify','upload']],
  ['photo link save failure',{secureStatus:502},['verify','upload','photo']]
]) {
  test(`optional ${label} keeps created account and clearly explains pending photo without repeating signup`,async t=>{
    const f=await setup(t,options); await optionalPhoto(f);
    assert.deepEqual(f.calls.events,events);
    assert.equal(f.calls.rpc.length,1);
    const expired = options.verifyStatus === 401;
    assert.equal(await f.page.evaluate(()=>localStorage.getItem('ba_logged')), expired ? null : '1');
    assert.equal(await f.page.evaluate(()=>BuscARTESesion.status), expired ? 'anonymous' : 'verified');
    if (expired) assert.match(await f.page.locator('#ba-session-notice').innerText(), /sesión venció/i);
    assert.match(await f.page.locator('#exito-opcionales').textContent(),/No pudimos confirmar.*foto/);
    assert.equal(await f.page.locator('#exito-opcionales-link').isVisible(),true);
    assert.equal(await f.page.locator('#exito-opcionales-link').getAttribute('href'),'buscARTE_perfil.html#completar');
    assert.equal(await f.page.locator('#reg-password').inputValue(),'');
    await f.page.evaluate(()=>crearPerfil(document.querySelector('#step-perfil .btn-next')));
    assert.equal(f.calls.rpc.length,1);
  });
}
test('optional age failure is explicit and never retries signup or claims that age was saved',async t=>{
  const f=await setup(t,{secureStatus:502}); await f.final();
  await f.page.locator('#registro-perfil-opcional > summary').click();
  await f.page.locator('#edad-registro').fill('26');
  await f.solve();await f.submit();await f.active('exito');
  await f.page.waitForFunction(()=>registroCreado && !registroEnCurso);
  assert.deepEqual(f.calls.events,['age']);
  assert.match(await f.page.locator('#exito-opcionales').textContent(),/No pudimos confirmar.*edad/);
  assert.equal(f.calls.rpc.length,1);
});
for (const rows of [[{id:210}],[{id:210,edad:25}]]) {
  test('optional age requires its represented value, not just the expected profile ID',async t=>{
    const f=await setup(t,{secureRows:rows});await f.final();
    await f.page.locator('#registro-perfil-opcional > summary').click();
    await f.page.locator('#edad-registro').fill('26');
    await f.solve();await f.submit();await f.active('exito');
    await f.page.waitForFunction(()=>registroCreado && !registroEnCurso);
    assert.match(await f.page.locator('#exito-opcionales').textContent(),/No pudimos confirmar.*edad/);
    assert.equal(f.calls.rpc.length,1);
  });
}
for (const role of Object.keys(roles)) for (const width of [320,390]) {
  test(`integrated A2 ${role} final step and success fit ${width}px`,async t=>{
    const f=await setup(t,{width});await f.final(role);
    assert.equal(await f.page.evaluate(()=>document.documentElement.dataset.baDesign),'a2');
    const prefix='#step-'+roles[role].step;
    await assertFits(f.page,width,[prefix+' .captcha-panel',prefix+' .h-captcha iframe',prefix+' .btn-next']);
    await f.page.locator(prefix+' .btn-next').scrollIntoViewIfNeeded();
    const button=await f.page.locator(prefix+' .btn-next').boundingBox();
    assert.ok(button.height>=44 && button.y>=-1 && button.y+button.height<=845);
    await f.solve(role);await f.submit(role);await f.active('exito');
    await assertFits(f.page,width,['#exito-btn']);
    assert.equal(await f.page.locator('#reg-password').inputValue(),'');
    assert.equal(await f.page.locator('#exito-opcionales').isVisible(),false);
  });
}

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require(process.env.BUSCARTE_PLAYWRIGHT_MODULE || 'playwright');
const { setupFixture, snapshot, origin } = require('./mobile-ux-fixture.cjs');

const sources = snapshot();
const project = 'buscARTE_anuncios.html?publicar=busco';
const visitor = { id: 921, nombre: 'Cuenta de prueba', tipo_cuenta: 'visitante', rubro: '', baneado: false };
let browser;
before(async () => { browser = await chromium.launch({channel: process.platform === 'win32' ? 'msedge' : undefined}); });
after(async () => browser?.close());

async function setup(t, route, user = null, width = 390) {
  const f = await setupFixture({ browser, sources, route, user, width, profiles: [user || visitor],
    init: () => localStorage.setItem('buscarte_meta_consent_v2_2026-10-15', 'denied'),
    api({state, call}) {
      if (call.method !== 'POST') return;
      if (['/rest/v1/rpc/registrar_usuario', '/rest/v1/rpc/login_usuario'].includes(call.path)) {
        state.user = visitor;
        return { body: visitor };
      }
      if (call.path === '/rest/v1/anuncios') return { body: [{ ...call.body, id: 345 }], status: 201 };
    }
  });
  t.after(f.close);
  return f;
}

for (const width of [320, 390, 1280]) {
  test(`the guest project entry at ${width}px offers one signup, one login and a route to the board`, async t => {
    const {page} = await setup(t, project + '&rubro=danza', null, width);
    const entry = page.locator('#proyecto-acceso');
    await entry.waitFor();
    assert.equal(await entry.getByRole('heading').count(), 1);
    for (const [id, route] of [['proyecto-registro', 'buscARTE_registro.html'], ['proyecto-login', 'buscARTE_login.html']]) {
      const links = page.locator(`a[href*="${route}"]:visible`);
      assert.deepEqual(await links.evaluateAll(list => list.map(a => a.id)), [id]);
    }
    const distractions = ['#publish-main-btn', '#publish-sidebar-btn', '#anuncios-lista', '#anuncios-intro-title',
      '#mobile-filter-btn-an', '#anuncios-filters-panel', '.tipo-tabs', '#mobile-bottom-nav'];
    for (const selector of distractions) assert.equal(await page.locator(selector).isVisible(), false, selector);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);

    const boardLink = page.locator('a[href*="buscARTE_anuncios.html"]:visible').filter({hasText:/anuncios|tablón/i});
    assert.equal(await boardLink.count(), 1);
    const target = new URL(await boardLink.getAttribute('href'), origin);
    assert.equal(target.pathname, '/buscARTE_anuncios.html');
    assert.equal(target.searchParams.get('publicar'), null);
    assert.equal(target.searchParams.get('rubro'), 'danza');
    await boardLink.click();
    await page.locator('#publish-main-btn').waitFor();
    assert.equal(await entry.isVisible(), false);
    assert.equal(await page.locator('#anuncios-lista').isVisible(), true);
    assert.equal(await page.locator('.tipo-tabs').isVisible(), true);
    await page.goBack();
    await entry.waitFor();
    await page.reload();
    await entry.waitFor();
    assert.equal(await page.locator('#publish-main-btn').isVisible(), false);
    await page.goForward();
    await page.locator('#publish-main-btn').waitFor();
    assert.equal(await entry.isVisible(), false);
  });
}

test('a session outage offers retry or browsing and never prompts an unknown user to register', async t => {
  const {page, context} = await setup(t, project + '&rubro=danza');
  await page.locator('#proyecto-acceso').waitFor();
  const endpoint = '**/.netlify/functions/sesion';
  await context.route(endpoint, route => route.fulfill({status:503, contentType:'application/json', body:'{}'}));
  await page.reload();
  const retry = page.getByRole('button', {name:'Reintentar'});
  await retry.waitFor();
  assert.equal(await page.locator('#proyecto-acceso').isVisible(), false);
  assert.equal(await page.locator('#anuncios-lista').isVisible(), false);
  assert.equal(await page.getByRole('link', {name:'Ver anuncios', exact:true}).isVisible(), true);
  await context.unroute(endpoint);
  await retry.click();
  await page.locator('#proyecto-acceso').waitFor();
});

test('a new project owner signs up and publishes a paid brief with the selected discipline', async t => {
  const destination = project + '&rubro=audiovisual';
  const {page, state} = await setup(t, destination);
  await page.locator('#proyecto-acceso').waitFor();
  for (const id of ['proyecto-registro', 'proyecto-login']) {
    assert.equal(new URL(await page.locator('#' + id).getAttribute('href'), origin).searchParams.get('next'), destination);
  }
  await page.locator('#proyecto-registro').click();
  await page.locator('#tipo-proyecto[aria-pressed="true"]').waitFor();
  await page.evaluate(() => { window.RegistroCaptcha = {requireResponse: () => 'fixture-captcha', show(){}, reset(){}}; });
  await page.locator('#step-tipo .btn-next').click();
  await page.locator('#reg-nombre').fill(visitor.nombre);
  await page.locator('#reg-email').fill('proyecto@example.invalid');
  await page.locator('#reg-password').fill('ClaveSoloPrueba16');
  await page.locator('#sel-provincia').selectOption('Córdoba');
  await page.locator('#reg-terms-accepted').check();
  await page.locator('#btn-desde-cuenta').click();
  await page.locator('#step-visitante .btn-next').click();
  await page.locator('#exito-btn').waitFor();
  assert.equal(new URL(await page.locator('#exito-btn').getAttribute('href'), origin).href, origin + '/' + destination);
  assert.equal(state.calls.find(c => c.path.endsWith('/registrar_usuario')).body.p_tipo_cuenta, 'visitante');
  await page.locator('#exito-btn').click();
  await page.locator('#modal.open #form-busco.active').waitFor();
  assert.equal(await page.locator('#modal .modal-tipo-selector').isVisible(), false);
  assert.match(await page.locator('#busco-rubro-chips .on').getAttribute('onclick'), /audiovisual/);
  await page.locator('#busco-titulo').fill('Fotógrafa para una campaña');
  await page.locator('#busco-zona').fill('Córdoba capital');
  await page.locator('#busco-cuando').fill('Dos jornadas de marzo');
  await page.locator('#busco-condiciones').selectOption({label:'Trabajo pago'});
  await page.locator('#busco-presupuesto').fill('ARS 100.000 por jornada');
  await page.locator('#busco-descripcion').fill('Sesión en estudio con dos modelos.');
  await page.locator('#modal .btn-submit').click();
  await page.locator('#publish-status[data-state="success"]').waitFor();
  const writes = state.calls.filter(c => c.method === 'POST' && c.path === '/rest/v1/anuncios');
  assert.equal(writes.length, 1);
  const ad = writes[0].body;
  assert.equal(ad.tipo, 'busco');
  assert.equal(ad.rubro, 'audiovisual');
  assert.equal(ad.rubro_buscado, 'audiovisual');
  assert.equal(ad.zona, 'Córdoba capital');
  assert.equal(ad.descripcion, 'Sesión en estudio con dos modelos.\n\nPara cuándo: Dos jornadas de marzo\nPropuesta: Trabajo pago\nPresupuesto: ARS 100.000 por jornada');
  assert.match(await page.locator('#publish-view-link').getAttribute('href'), /id=345/);
});

test('a signed musician gets the target directory discipline on the project form', async t => {
  const musician = {...visitor, tipo_cuenta:'artista', rubro:'musica'};
  const {page, state} = await setup(t, project + '&rubro=audiovisual', musician);
  await page.locator('#modal.open #form-busco.active').waitFor();
  assert.match(await page.locator('#busco-rubro-chips .on').getAttribute('onclick'), /audiovisual/);
  await page.locator('#busco-titulo').fill('Fotografía para portada');
  await page.locator('#modal .btn-submit').click();
  await page.locator('#publish-status[data-state="success"]').waitFor();
  const ad = state.calls.find(c => c.method === 'POST' && c.path === '/rest/v1/anuncios').body;
  assert.equal(ad.rubro, 'musica');
  assert.equal(ad.rubro_buscado, 'audiovisual');
  assert.equal(ad.descripcion, 'Propuesta: A convenir');
});

test('a returning visitor signs in, resumes the project and may leave without submitting it', async t => {
  const destination = project + '&rubro=danza';
  const {page, state} = await setup(t, destination);
  await page.locator('#proyecto-login').click();
  await page.locator('#email').fill('visitante@example.invalid');
  await page.locator('#password').fill('ClaveSoloPrueba18');
  await page.locator('#btn-submit').click();
  await page.locator('#modal.open #form-busco.active').waitFor();
  assert.match(await page.locator('#busco-rubro-chips .on').getAttribute('onclick'), /danza/);
  await page.keyboard.press('Escape');
  assert.equal(new URL(page.url()).searchParams.get('publicar'), null);
  assert.equal(new URL(page.url()).searchParams.get('rubro'), 'danza');
  await page.locator('#publish-main-btn').waitFor();
  assert.equal(await page.locator('#anuncios-lista').isVisible(), true);
  await page.reload();
  await page.locator('#publish-main-btn').waitFor();
  assert.equal(await page.locator('#modal.open').count(), 0);
  assert.equal(await page.locator('#proyecto-acceso').isVisible(), false);
  assert.equal(state.calls.some(c => c.method === 'POST' && c.path === '/rest/v1/anuncios'), false);
});

test('project signup from ordinary registration returns to the project unless another contact was already requested', async t => {
  const {page} = await setup(t, 'buscARTE_registro.html');
  const contact = 'buscARTE_perfil_publico.html?id=42#contact-card';
  for (const destination of [project, contact]) {
    if (destination === contact) await page.goto(origin + '/buscARTE_registro.html?next=' + encodeURIComponent(contact));
    await page.locator('#tipo-proyecto').click();
    assert.equal(await page.evaluate(() => destinoTrasRegistro()), destination);
    const login = page.locator('a[data-auth-return="carry"]').first();
    assert.equal(new URL(await login.getAttribute('href'), origin).searchParams.get('next'), destination);
  }
});

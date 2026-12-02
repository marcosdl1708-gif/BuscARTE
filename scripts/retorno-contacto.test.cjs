const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require(process.env.BUSCARTE_PLAYWRIGHT_MODULE || 'playwright');
const { setupFixture, snapshot, origin } = require('./mobile-ux-fixture.cjs');

const sources = snapshot();
const artist = { id: 101, nombre: 'Artista de prueba', tipo_cuenta: 'artista', rubro: 'musica', baneado: false };
const member = { ...artist, id: 202, nombre: 'Visitante de prueba', email: 'test@example.invalid' };
let browser;
before(async () => { browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : undefined }); });
after(async () => browser?.close());

for (const [pageName, id, loginSelector] of [
  ['buscARTE_anuncio_detalle', 71, '#contact-card a.btn-send'],
  ['buscARTE_perfil_publico', 101, '#contact-card .login-note a:first-child']
]) {
  test(pageName + ' preserves the contact form through signup/login and never sends on return', async t => {
    const routeName = pageName.toLowerCase();
    const fixtureSources = new Map(sources);
    fixtureSources.set(routeName + '.html', sources.get(pageName + '.html'));
    const f = await setupFixture({
      browser, sources: fixtureSources, route: routeName + '?id=' + id, profiles: [artist, member],
      api({ state, call }) {
        if (call.path === '/rest/v1/rpc/login_usuario' && call.method === 'POST') {
          state.user = member;
          return { body: member };
        }
        if (call.path === '/rest/v1/anuncios') {
          if (call.method === 'GET') return { body: [{ id:71, tipo:'busco', estado:'activo', titulo:'Busco bajista', user_id:101, vistas:0 }] };
          if (call.method === 'PATCH' && Object.keys(call.body).join() === 'vistas') return {body:[]};
        }
      }
    });
    t.after(() => f.close());
    const p = f.page;
    if (pageName.endsWith('perfil_publico')) {
      await p.locator('#contact-profile-btn').click();
      assert.equal(await p.locator('.contact-form textarea').isVisible(), false);
    }
    const login = p.locator(loginSelector);
    await login.waitFor();
    const signup = p.locator('#contact-card a[href*="registro"]');
    const next = pageName + '.html?id=' + id + '#contact-card';
    for (const link of [login, signup]) {
      assert.equal(new URL(await link.getAttribute('href'), origin).searchParams.get('next'), next);
    }
    await signup.click();
    await p.waitForURL(/buscARTE_registro\.html/, {waitUntil:'domcontentloaded'});
    const enter = p.locator('a[data-auth-return="carry"]').first();
    assert.equal(new URL(await enter.getAttribute('href'), origin).searchParams.get('next'), next);
    await p.goto(new URL(await enter.getAttribute('href'), origin).href);
    assert.equal(await p.evaluate(() => getRedirectUrl()), next);
    await p.locator('#email').fill(member.email);
    await p.locator('#password').fill('only-synthetic-account');
    await p.locator('#btn-submit').click();
    await p.waitForURL(origin + '/' + next);
    await p.waitForFunction(() => document.querySelector('#contact-card textarea') === document.activeElement);
    assert.equal(await p.locator('#contact-card textarea').inputValue(), '');
    assert.equal(f.state.calls.filter(c => c.method === 'POST' && c.path !== '/rest/v1/rpc/login_usuario').length, 0);
  });
}

test('authentication only returns to valid local pages, preserving accepted deep links', async t => {
  const f = await setupFixture({ browser, sources, route:'buscARTE_login.html' });
  t.after(() => f.close());
  const values = [
    ['https://example.invalid/buscarte_perfil', ''], ['//example.invalid/buscarte_perfil', ''],
    ['javascript:alert(1)', ''], ['data:text/html,test', ''], ['/.netlify/functions/sesion',''],
    ['http://user:pass@127.0.0.1:4194/buscarte_perfil', ''], ['/unknown',''],
    ['/buscarte_login?next=foo', ''], ['/buscarte_registro', ''],
    ['/buscarte_perfil/', 'buscARTE_perfil.html'],
    ['/buscARTE_perfil.html#completar', 'buscARTE_perfil.html#completar'],
    ['/buscarte_anuncio_detalle?id=7#contact-card', 'buscARTE_anuncio_detalle.html?id=7#contact-card']
  ];
  for (const [raw, expected] of values) {
    const result = await f.page.evaluate(raw => {
      history.replaceState(null, '', '?next=' + encodeURIComponent(raw));
      return { directly:BuscARTESesion.safeReturn(raw), login:getRedirectUrl() };
    }, raw);
    assert.equal(result.directly, expected, raw);
    assert.equal(result.login, expected || 'buscARTE_busqueda.html', raw);
  }
});

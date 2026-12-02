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
    const login = p.locator(loginSelector);
    await login.waitFor();
    const signup = p.locator('#contact-card a[href*="registro"]');
    const next = pageName + '.html?id=' + id + '#contact-card';
    for (const link of [login, signup]) {
      assert.equal(new URL(await link.getAttribute('href'), origin).searchParams.get('next'), next);
    }
    if (pageName.endsWith('perfil_publico')) {
      const hero = p.getByRole('link', {name:'Ingresá para escribirle →', exact:true});
      assert.equal(new URL(await hero.getAttribute('href'), origin).searchParams.get('next'), next);
      assert.equal(await p.locator('.contact-form textarea').isVisible(), false);
      assert.equal(await p.locator('.mbn-item[aria-current]').getAttribute('data-page'), 'busqueda');
      for (const link of [hero, login, signup]) assert.ok((await link.boundingBox()).height >= 44);
      await hero.click();
      await p.waitForURL(/buscARTE_login\.html/);
      await p.getByRole('link', {name:'Registrate gratis', exact:true}).click();
    } else {
      await signup.click();
    }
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

test('own profile marks Mi perfil and never offers self-contact', async t => {
  const f = await setupFixture({browser, sources, route:'buscARTE_perfil_publico.html', user:member, profiles:[member]});
  t.after(() => f.close());
  await f.page.locator('body[data-profile-state="own"]').waitFor();
  assert.equal(await f.page.locator('.mbn-item[aria-current="page"]').getAttribute('data-page'), 'perfil');
  assert.equal(await f.page.locator('#contact-profile-btn').isVisible(), false);
});

test('member contacts an artist and opens their thread after explicit send, even if another thread is first', async t => {
  const unrelated = {...artist, id:303, nombre:'Otro artista'};
  let includeTarget = false;
  const f = await setupFixture({browser, sources, user:member, width:320,
    route:'buscARTE_perfil_publico.html?id=101', profiles:[member,artist,unrelated],
    api({call}){
      if (call.path === '/rest/v1/mensajes' && call.method === 'POST') return {body:[{id:31}], status:201};
      if (call.path === '/rest/v1/conversaciones') {
        const rows = [{id:40,user1_id:202,user2_id:303,ultimo_mensaje:'Otro contacto'}];
        if (includeTarget) rows.push({id:32,user1_id:101,user2_id:202,ultimo_mensaje:'Mensaje de prueba'});
        return {body:rows};
      }
    }
  });
  t.after(() => f.close());
  const p = f.page;
  await p.getByRole('link', {name:'Contactar →', exact:true}).click();
  assert.equal(await p.locator('.contact-form textarea').evaluate(el => document.activeElement === el), true);
  await p.locator('.contact-form textarea').fill('Mensaje de prueba');
  await p.getByRole('button', {name:'Enviar →', exact:true}).click();
  await p.getByRole('button', {name:'Ver conversación →', exact:true}).click();
  await p.waitForURL(/buscARTE_mensajes\.html\?con=101$/);
  await p.locator('.conv-item[data-conv-id="40"]').waitFor();
  assert.equal(await p.locator('#chat-panel.mobile-visible').count(),0);
  assert.equal(await p.locator('.conv-item.active').count(),0);
  includeTarget = true;
  await p.evaluate(() => window.dispatchEvent(new Event('online')));
  await p.locator('#chat-panel.mobile-visible').waitFor();
  assert.equal(await p.locator('#chat-header-name').innerText(), artist.nombre);
  const writes = f.state.calls.filter(c => c.method === 'POST' && c.path === '/rest/v1/mensajes');
  assert.equal(writes.length,1);
  assert.equal(writes[0].body.para_user_id,artist.id);
});

test('an explicit choice of thread takes precedence over a pending contact link', async t => {
  const unrelated = {...artist, id:303, nombre:'Otro artista'};
  const rows = [{id:40,user1_id:303,user2_id:202}];
  const f = await setupFixture({browser, sources, user:member, route:'buscARTE_mensajes.html?con=101',
    profiles:[member,artist,unrelated], api({call}){
      if (call.path === '/rest/v1/conversaciones') return {body:rows};
    }
  });
  t.after(() => f.close());
  const p = f.page;
  await p.locator('.conv-item[data-conv-id="40"]').click();
  await p.locator('#chat-panel.mobile-visible').waitFor();
  rows.push({id:32,user1_id:202,user2_id:101});
  await p.evaluate(() => window.dispatchEvent(new Event('online')));
  await p.waitForFunction(() => document.querySelector('.conv-item[data-conv-id="32"]'));
  assert.equal(await p.locator('#chat-header-name').innerText(), unrelated.nombre);
});

test('return focus waits until the browser has finished resolving the profile fragment', async t => {
  const f = await setupFixture({browser, sources, user:member, profiles:[member,artist], route:'buscARTE_perfil_publico.html?id=202'});
  let releaseImage;
  const pending = new Promise(resolve => { releaseImage = resolve; });
  t.after(async () => { releaseImage(); await f.close(); });
  const p = f.page;
  await p.route('**/__late_profile_image',async route => { await pending; await route.fulfill({status:204,body:''}); });
  await f.context.addInitScript(() => {
    document.addEventListener('DOMContentLoaded', () => {
      const img = new Image();
      img.hidden = true;
      img.src = '/__late_profile_image';
      document.body.append(img);
    });
  });
  await p.goto(origin + '/buscARTE_perfil_publico.html?id=101#contact-card',{waitUntil:'domcontentloaded'});
  await p.locator('#profile-moderation[data-status="allowed"]').waitFor();
  await p.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await p.evaluate(() => document.readyState),'interactive');
  assert.equal(await p.locator('#contact-card textarea').evaluate(el => el === document.activeElement),false);
  releaseImage();
  await p.waitForFunction(() => document.readyState === 'complete' && document.querySelector('#contact-card textarea') === document.activeElement);
});

test('a gesture while contact permissions are loading cancels automatic focus', async t => {
  const f = await setupFixture({browser, sources, user:member, profiles:[member,artist], route:'buscARTE_perfil_publico.html?id=202'});
  const p = f.page;
  let releaseCheck;
  const pending = new Promise(resolve => { releaseCheck = resolve; });
  t.after(async () => { releaseCheck(); await f.close(); });
  await p.route('**/.netlify/functions/moderacion?*', async route => {
    await pending;
    await route.fulfill({json:{blocked_by_me:false,restricted:false}});
  });
  await p.goto(origin + '/buscARTE_perfil_publico.html?id=101#contact-card');
  await p.locator('#profile-moderation[data-status="checking"]').waitFor();
  await p.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await p.locator('#contact-card textarea').evaluate(el => el === document.activeElement),false);
  await p.mouse.wheel(0,-300);
  releaseCheck();
  await p.locator('#profile-moderation[data-status="allowed"]').waitFor();
  await p.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await p.locator('#contact-card textarea').evaluate(el => el === document.activeElement),false);
});

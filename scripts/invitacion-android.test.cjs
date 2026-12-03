const { after, before, test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require(process.env.BUSCARTE_PLAYWRIGHT_MODULE || 'playwright');
const { setupFixture, snapshot, origin } = require('./mobile-ux-fixture.cjs');

const sources = snapshot();
const invitation = '#ba-android-invite';
const key = 'ba_android_invite_until';
const store = 'https://play.google.com/store/apps/details?id=ar.com.buscarte.app';
let browser;
before(async () => { browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : undefined }); });
after(async () => { await browser?.close(); });

async function visit(t, options = {}) {
  const { route = 'buscARTE_busqueda.html?rubro=musica', width=390, height=844, ...device } = options;
  const init = { content: `(() => {
    const options = ${JSON.stringify(device)};
    Object.defineProperty(navigator, 'userAgentData', {value: {platform:options.platform ?? 'Android'}});
    Object.defineProperty(navigator, 'userAgent', {value:options.ua ?? 'Android'});
    if (options.ipad) {
      Object.defineProperty(navigator, 'platform', {value:'MacIntel'});
      Object.defineProperty(navigator, 'maxTouchPoints', {value:5});
    }
    if (options.referrer) Object.defineProperty(document, 'referrer', {value: options.referrer});
    if (options.remember) localStorage.setItem('${key}', String(Date.now() + options.remember));
    if (options.unknownConsent) {
      localStorage.removeItem('buscarte_meta_consent_v1');
      localStorage.removeItem('buscarte_meta_consent_v2_2026-10-15');
    }
    if (options.noLocalWrites) {
      const save = Storage.prototype.setItem;
      Storage.prototype.setItem = function(k,v) {
        if (this === localStorage && k === '${key}') throw Error('storage full');
        return save.call(this,k,v);
      };
    }
    if (options.installed) sessionStorage.setItem('ba_installed_context', '1');
  })();` };
  const f = await setupFixture({ browser, sources, route, width, height, init });
  t.after(f.close);
  return f;
}

test('only public entry points load the Android invitation and do so before the optional consent UI', () => {
  const expected = ['index.html','buscARTE_index.html','buscARTE_anuncio_detalle.html','buscARTE_anuncios.html','buscARTE_busqueda.html','buscARTE_perfil_publico.html'].sort();
  const actual = [];
  for (const [file, bytes] of sources) {
    if (!file.endsWith('.html')) continue;
    const html = bytes.toString(), script = html.indexOf('/assets/js/invitacion-android.js');
    if (script === -1) continue;
    actual.push(file);
    assert.ok(html.includes('/assets/css/invitacion-android.css') && script < html.indexOf('/assets/js/meta-pixel.js'));
  }
  assert.deepEqual(actual.sort(), expected);
});

test('a shared Android search presents the choice first and keeps consent, filters and URL intact', async t => {
  const f = await visit(t, { unknownConsent:true, referrer:'android-app://com.whatsapp/' });
  const modal = f.page.getByRole('dialog', { name:'BuscARTE tiene app para Android' });
  await modal.waitFor();
  assert.equal(await f.page.locator(invitation).evaluate(d => d.matches(':modal')), true);
  assert.equal(await f.page.locator('#ba-meta-consent').isVisible(), false);
  assert.equal(await f.page.evaluate(() => MetaAds.getConsent()), 'unknown');
  assert.equal(await f.page.evaluate(() => document.activeElement.id), 'ba-android-title');
  await modal.getByRole('button', { name:'Seguir en la web' }).click();
  await f.page.locator('#ba-meta-consent').waitFor();
  assert.equal(await f.page.locator(invitation).isVisible(), false);
  assert.equal(f.page.url(), origin + '/buscARTE_busqueda.html?rubro=musica');
  assert.equal(await f.page.evaluate(() => MetaAds.getConsent()), 'unknown');
  const remaining = await f.page.evaluate(k => Number(localStorage.getItem(k)) - Date.now(), key);
  assert.ok(remaining > 29.99 * 86400000 && remaining <= 30 * 86400000);
  await f.page.reload();
  assert.equal(await f.page.locator(invitation).isVisible(), false);
});

test('Play opens the official listing without disclosing the shared URL or changing the current page', async t => {
  const f = await visit(t, { route:'buscARTE_anuncio_detalle.html?id=42' });
  const opens = [];
  await f.context.route(store, async route => {
    opens.push(route.request().headers().referer);
    await route.fulfill({ contentType:'text/html',body:'<title>Play de prueba</title>' });
  });
  const [popup] = await Promise.all([f.page.waitForEvent('popup'),f.page.locator(invitation).getByRole('link').click()]);
  await popup.waitForLoadState();
  assert.deepEqual(opens,[undefined]);
  assert.equal(await popup.evaluate(() => window.opener),null);
  assert.equal(f.page.url(),origin + '/buscARTE_anuncio_detalle.html?id=42');
  assert.equal(await f.page.locator(invitation).isVisible(),false);
  assert.ok(await f.page.evaluate(k => Number(localStorage.getItem(k)) > Date.now(), key));
});

test('Escape dismisses, small landscape buttons fit and a tab can remember when persistent writes fail', async t => {
  const f = await visit(t,{width:568,height:320,remember:-1000,noLocalWrites:true});
  const modal = f.page.locator(invitation);
  await modal.waitFor();
  for (const control of await modal.locator('a, button').all()) {
    const box = await control.boundingBox();
    assert.ok(box.height>=44 && box.y>=0 && box.y+box.height<=320 && box.x>=0 && box.x+box.width<=568);
  }
  await f.page.keyboard.press('Escape');
  await modal.waitFor({state:'hidden'});
  assert.ok(await f.page.evaluate(k=>Number(sessionStorage.getItem(k))>Date.now(),key));
});

test('both actions are reachable by keyboard at 320px with text at 200%', async t => {
  const f=await visit(t,{width:320,height:480});
  const modal=f.page.locator(invitation);
  await modal.waitFor();
  await f.page.evaluate(()=>{document.documentElement.style.fontSize='200%';});
  assert.ok(await modal.evaluate(d=>d.scrollWidth<=d.clientWidth));
  await f.page.keyboard.press('Tab');
  assert.equal(await modal.locator('a').evaluate(el=>document.activeElement===el),true);
  await f.page.keyboard.press('Tab');
  assert.equal(await modal.locator('button').evaluate(el=>document.activeElement===el),true);
  await f.page.keyboard.press('Enter');
  await modal.waitFor({state:'hidden'});
  assert.equal(f.page.url(),origin+'/buscARTE_busqueda.html?rubro=musica');
});

for (const [name,options] of Object.entries({
  desktop:{ platform:'Windows', ua:'Windows NT' },
  iphone:{ platform:'', ua:'iPhone' },
  ipad:{ platform:'', ua:'Macintosh', ipad:true },
  installed:{ installed:true },
  twa:{ referrer:'android-app://ar.com.buscarte.app/' },
  internal:{ referrer:origin + '/buscARTE_mensajes.html' },
  contact:{ route:'buscARTE_busqueda.html#contact-card' },
  project:{ route:'buscARTE_anuncios.html?publicar=busco' },
  callback:{ route:'buscARTE_busqueda.html?access_token=ficticio' },
  remembered:{ remember:100000 }
})) {
  test('respects ' + name, async t => {
    const f = await visit(t,options);
    assert.equal(await f.page.locator(invitation).count(),0);
    if (name==='iphone' || name==='ipad') {
      assert.equal(await f.page.locator('html').getAttribute('data-ba-platform'),'ios');
      assert.equal(await f.page.locator('.ba-play-link').isVisible(),false);
    }
  });
}

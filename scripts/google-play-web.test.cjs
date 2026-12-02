const { after, before, test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require(process.env.BUSCARTE_PLAYWRIGHT_MODULE || 'playwright');
const { setupFixture, snapshot, origin } = require('./mobile-ux-fixture.cjs');

const storeUrl = 'https://play.google.com/store/apps/details?id=ar.com.buscarte.app';
const sources = snapshot();
let browser;
before(async () => {
  browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : undefined });
});
after(async () => { await browser?.close(); });

test('every published HTML has a direct store link even before JavaScript runs', () => {
  for (const [file, bytes] of sources) {
    if (!file.endsWith('.html')) continue;
    const tags = bytes.toString().match(/<a\b[^>]*class="ba-play-link"[^>]*>/g) || [];
    assert.equal(tags.length, 1, file);
    assert.ok(tags[0].includes('href="' + storeUrl + '"'), file);
    assert.ok(tags[0].includes('rel="noopener noreferrer"'), file);
  }
});

test('both home pages move the store link below the hero and show the QR on desktop', async t => {
  for (const route of ['index.html', 'buscARTE_index.html']) {
    const view = await setupFixture({browser, sources, route, width:1280, height:840,
      init:() => localStorage.setItem('buscarte_meta_consent_v2_2026-10-15','denied')});
    t.after(view.close);
    const panel = view.page.locator('#comunidad.ba-app-download');
    assert.equal(await panel.getByRole('heading', {name:'BuscARTE en Android.'}).count(),1);
    assert.equal(await view.page.locator('.hero-content .ba-play-link').count(),0);
    assert.equal(await panel.getByRole('link',{name:'Ir a Google Play'}).getAttribute('href'), storeUrl);
    await panel.scrollIntoViewIfNeeded();
    for (const image of await panel.locator('img').all()) {
      await image.evaluate(img => img.decode());
      assert.equal(await image.isVisible(),true);
    }
    assert.equal(await panel.locator('.ba-download-qr').isVisible(),true);
    await view.page.setViewportSize({width:320,height:640});
    assert.equal(await panel.locator('.ba-download-qr').isVisible(),false);
    const box = await panel.getByRole('link').boundingBox();
    assert.ok(box && box.height >= 44 && box.x >= 0 && box.x + box.width <= 320);
  }
});

test('a shared Android link opens Google Play and keeps the original page available', async t => {
  const view = await setupFixture({ browser, sources, route:'buscARTE_contacto.html', width:320,
    init: () => Object.defineProperty(document, 'referrer', { value:'android-app://com.whatsapp/' }) });
  t.after(view.close);
  const link = view.page.getByRole('link', { name:/App para Android.*Google Play/ });
  const requests = [];
  await view.context.route(storeUrl, route => {
    requests.push({ url:route.request().url(), referer:route.request().headers().referer });
    return route.fulfill({ contentType:'text/html', body:'<title>Google Play de prueba</title>' });
  });
  const [store] = await Promise.all([view.page.waitForEvent('popup'), link.click()]);
  await store.waitForLoadState();
  assert.deepEqual(requests, [{ url:storeUrl, referer:undefined }]);
  assert.equal(await store.evaluate(() => window.opener), null);
  assert.equal(view.page.url(), origin + '/buscARTE_contacto.html');
});

test('entering from the BuscARTE Android app hides the link across page loads in that tab', async t => {
  const view = await setupFixture({ browser, sources, route:'buscARTE_contacto.html', init: () => {
    if (location.pathname === '/buscARTE_contacto.html') {
      Object.defineProperty(document, 'referrer', { value:'android-app://ar.com.buscarte.app/' });
    }
  } });
  t.after(view.close);
  assert.equal(await view.page.locator('.ba-play-link').isVisible(), false);
  await view.page.goto(origin + '/buscARTE_terminos.html');
  assert.equal(await view.page.locator('.ba-play-link').isVisible(), false);
  const independentTab = await view.context.newPage();
  await independentTab.goto(origin + '/buscARTE_terminos.html');
  assert.equal(await independentTab.locator('.ba-play-link').isVisible(), true);
});

test('an installed web app can suppress the link without a referrer or writable storage', async t => {
  const view = await setupFixture({ browser, sources, route:'buscARTE_contacto.html', storageUnavailable:true,
    init: () => Object.defineProperty(navigator, 'standalone', { value:true }) });
  t.after(view.close);
  assert.equal(await view.page.locator('.ba-play-link').isVisible(), false);
});

test('installed display modes apply the hiding rule independently of JavaScript', async t => {
  const view = await setupFixture({ browser, sources, route:'buscARTE_contacto.html' });
  t.after(view.close);
  // Edge headless cannot emulate the OS app window's display-mode with CDP.
  // Check the parsed media queries and exercise their CSS cascade in this page.
  const result = await view.page.evaluate(() => {
    const sheet = [...document.styleSheets].find(sheet => sheet.href?.endsWith('/assets/css/escena.css'));
    const rule = [...sheet.cssRules].find(rule => rule.media?.mediaText.includes('display-mode: standalone'));
    const queries = [...rule.media];
    rule.media.mediaText = 'all';
    return { queries, display:getComputedStyle(document.querySelector('.ba-play-link')).display };
  });
  assert.deepEqual(result.queries, ['(display-mode: standalone)', '(display-mode: minimal-ui)', '(display-mode: window-controls-overlay)']);
  assert.equal(result.display, 'none');
});

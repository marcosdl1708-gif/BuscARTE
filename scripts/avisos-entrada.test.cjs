const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require(process.env.BUSCARTE_PLAYWRIGHT_MODULE || 'playwright');
const { setupFixture, snapshot } = require('./mobile-ux-fixture.cjs');

let browser;
const sources = snapshot();
before(async () => {
  browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : undefined });
});
after(() => browser?.close());

// Android's installed context and permission are simulated. Any attempt to ask
// for OS permission during navigation fails the test.
function installedAndroid() {
  localStorage.setItem('buscarte_meta_consent_v2_2026-10-15', 'denied');
  sessionStorage.setItem('ba_installed_context', '1');
  Object.defineProperty(navigator, 'userAgentData', { value: { platform:'Android' } });
  Object.defineProperty(navigator, 'serviceWorker', { value: {
    register: async () => ({}), getRegistration: async () => null, addEventListener() {}
  } });
  Object.defineProperty(window, 'PushManager', { value: class {} });
  Object.defineProperty(window, 'Notification', { value: {
    permission:'default', requestPermission() { throw new Error('Permiso sin toque'); }
  } });
}

for (const [route, tipo] of [['buscARTE_busqueda.html?rubro=musica','artista'],
    ['buscARTE_anuncios.html?tipo=vende','visitante']]) {
  test('la bienvenida aparece en la llegada real desde registro de ' + tipo, async t => {
    const user = {id:701,nombre:'Cuenta de prueba',tipo_cuenta:tipo,rubro:'musica',baneado:false};
    const f = await setupFixture({ browser, sources, route, init:installedAndroid, user,
      profiles:[user], availablePush:{messages:true, activity:true} });
    t.after(f.close);
    const panel = f.page.locator('[data-ba-avisos="welcome"]');
    await panel.getByRole('button', { name:'Activar avisos' }).waitFor();
    assert.match(await panel.innerText(), /15 días/);
    await panel.getByRole('button', { name:'Ahora no' }).click();
    await f.page.reload();
    await f.page.waitForFunction(() => window.BuscARTESesion?.status === 'verified');
    assert.equal(await f.page.locator('[data-ba-avisos="welcome"]:visible').count(), 0);
    assert.ok(f.page.url().endsWith(route), 'El registro conserva el destino que eligió la persona');
  });
}

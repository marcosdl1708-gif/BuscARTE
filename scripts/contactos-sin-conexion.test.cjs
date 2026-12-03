const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { chromium } = require(process.env.BUSCARTE_PLAYWRIGHT_MODULE || 'playwright');

test('los enlaces de contacto conservan el destino al abrir sin red y al reintentar', async (t) => {
  const worker = fs.readFileSync(path.join(__dirname, '..', 'sw.js'));
  let connected = true;
  const server = http.createServer((request, response) => {
    if (!connected) return request.socket.destroy();
    if (request.url === '/sw.js') {
      response.setHeader('Content-Type', 'text/javascript');
      return response.end(worker);
    }
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    response.end('<!doctype html><html lang="es"><title>Página en línea</title><h1>En línea</h1></html>');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const origin = 'http://127.0.0.1:' + server.address().port;
  const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  await page.goto(origin);
  await page.evaluate(async () => {
    const legacy = await caches.open('buscarte-v39-avisos');
    await legacy.put('/p/43', new Response('Perfil anterior'));
    await caches.open('cache-otra-aplicacion');
    await navigator.serviceWorker.register('/sw.js');
    const {active} = await navigator.serviceWorker.ready;
    if (active.state !== 'activated') {
      await new Promise(resolve => active.addEventListener('statechange', () => {
        if (active.state === 'activated') resolve();
      }));
    }
  });
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  const cacheNames = await page.evaluate(() => caches.keys());
  assert.ok(!cacheNames.includes('buscarte-v39-avisos'));
  assert.ok(cacheNames.includes('cache-otra-aplicacion'));
  const cacheName = cacheNames.find(key => key.startsWith('buscarte-v'));
  assert.ok(cacheName);
  const routes = [
    ['/buscarte_mensajes?conv=12', 'abrir tus mensajes'],
    ['/buscARTE_perfil_publico.html?id=42', 'ver este perfil'],
    ['/p/42', 'ver este perfil'],
    ['/buscarte_anuncio_detalle/?id=19', 'ver este anuncio'],
    ['/buscarte_busqueda?rubro=musica', 'ver los resultados de tu búsqueda']
  ];
  for (const [route, action] of routes) {
    const target = origin + route;
    connected = false;
    const offline = await page.goto(target);
    assert.equal(offline.status(), 503);
    assert.equal(await page.locator('h1').innerText(), 'Sin conexión');
    assert.ok((await page.locator('p').innerText()).includes(action));
    connected = true;
    await Promise.all([
      page.waitForNavigation(),
      page.getByRole('link', { name: 'Reintentar' }).click()
    ]);
    assert.equal(page.url(), target);
    assert.equal(await page.locator('h1').innerText(), 'En línea');
  }
  const cached = await page.evaluate(async name => {
    await fetch('/p/43');
    await fetch('/.netlify/images?url=foto-de-prueba');
    const cache = await caches.open(name);
    return (await cache.keys()).map(request => request.url);
  }, cacheName);
  assert.ok(cached.some(href => new URL(href).pathname === '/assets/js/muestras.js'));
  assert.ok(cached.every(href => !new URL(href).search && !new URL(href).pathname.startsWith('/p/')),
    'Los enlaces personales no quedan como claves de caché');
});

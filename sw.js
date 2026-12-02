// ⚠️ IMPORTANTE: subí este número en CADA deploy (v3 → v4 → v5...).
// Si no lo cambiás, el navegador puede seguir sirviendo los archivos viejos cacheados.
const CACHE_VERSION = 'buscarte-v38-contactos';
const OFFLINE_URL = '/index.html';

const SHELL = [
  '/',
  '/index.html',
  '/buscARTE_busqueda.html',
  '/buscARTE_anuncios.html',
  '/buscARTE_anuncio_detalle.html',
  '/buscARTE_perfil.html',
  '/buscARTE_perfil_publico.html',
  '/buscARTE_mensajes.html',
  '/buscARTE_login.html',
  '/buscARTE_mis_anuncios.html',
  '/buscARTE_registro.html',
  '/buscARTE_generador.html',
  '/assets/vendor/supabase-2.112.3.min.js',
  '/assets/js/buscarte-config.js',
  '/assets/js/buscarte-auth.js',
  '/assets/js/buscarte-api.js',
  '/assets/js/registro-captcha.js',
  '/assets/js/inicio-sesion.js',
  '/assets/css/inicio-sesion.css',
  '/assets/css/escena.css',
  '/assets/css/cursor.css',
  '/assets/js/cursor.js',
  '/assets/js/escena.js',
  '/assets/js/escena-fondos.js',
  '/assets/js/menu-cuenta.js',
  '/assets/js/sesion-segura.js',
  '/assets/js/email-preferencias.js',
  '/assets/js/disciplinas.js',
  '/manifest.json',
  '/icons/icon-192.png',
  '/icons/icon-512.png'
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_VERSION).then(async cache => {
      await Promise.allSettled(SHELL.map(url => cache.add(url)));
    })
  );
  self.skipWaiting();
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys =>
      Promise.all(keys.filter(key => key !== CACHE_VERSION).map(key => caches.delete(key)))
    )
  );
  self.clients.claim();
});

function shouldBypass(request) {
  if (request.method !== 'GET') return true;

  const url = new URL(request.url);

  // No cachear APIs, funciones, extensiones ni recursos de otros orígenes.
  if (url.origin !== self.location.origin) return true;
  if (url.pathname.startsWith('/.netlify/functions/')) return true;
  if (url.hostname.includes('supabase.co')) return true;

  // Los callbacks Auth nunca deben persistirse ni reutilizarse desde Cache API.
  if (request.mode === 'navigate') {
    const sensitiveParams = new Set(['code', 'token', 'type', 'error']);
    for (const key of url.searchParams.keys()) {
      const normalizedKey = key.toLowerCase();
      if (sensitiveParams.has(normalizedKey) ||
          normalizedKey.includes('token') ||
          normalizedKey.startsWith('error_')) return true;
    }
  }

  return false;
}

// These pages need a live session or fresh results, even when their HTML is cached.
const OFFLINE_DESTINATIONS = new Map([
  ['/buscarte_mensajes', 'abrir tus mensajes'],
  ['/buscarte_perfil_publico', 'ver este perfil'],
  ['/buscarte_anuncio_detalle', 'ver este anuncio'],
  ['/buscarte_busqueda', 'ver los resultados de tu búsqueda']
]);

function offlineNotice(action) {
  return new Response(`<!doctype html>
<html lang="es-AR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Sin conexión · BuscARTE</title>
<style>body{margin:0;background:#111;color:#faf7ee;font:1rem/1.5 system-ui,sans-serif}main{max-width:32rem;margin:12vh auto;padding:1.5rem}h1{line-height:1.15}a{display:inline-block;background:#d4f238;color:#111;padding:.75rem 1.25rem;font-weight:700}</style></head>
<body><main><h1>Sin conexión</h1><p>Volvé a conectarte para ${action}.</p><a href="">Reintentar</a></main></body></html>`,
    { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
}

async function networkFirst(request) {
  const cache = await caches.open(CACHE_VERSION);
  const destination = request.mode === 'navigate' && OFFLINE_DESTINATIONS.get(
    new URL(request.url).pathname.toLowerCase().replace(/\/$/, '').replace(/\.html$/, '')
  );

  try {
    const response = await fetch(request);

    // Cachear solo respuestas válidas del propio sitio.
    if (!destination && response && response.ok && response.type === 'basic') {
      cache.put(request, response.clone()).catch(() => {});
    }

    return response;
  } catch (error) {
    if (destination) return offlineNotice(destination);
    const cached = await cache.match(request);
    if (cached) return cached;

    if (request.mode === 'navigate') {
      const offline = await cache.match(OFFLINE_URL);
      if (offline) return offline;
    }

    throw error;
  }
}

self.addEventListener('fetch', event => {
  if (shouldBypass(event.request)) return;
  event.respondWith(networkFirst(event.request));
});

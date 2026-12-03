// ⚠️ IMPORTANTE: subí este número en CADA deploy (v3 → v4 → v5...).
// Si no lo cambiás, el navegador puede seguir sirviendo los archivos viejos cacheados.
const CACHE_VERSION = 'buscarte-v40-directorio';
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
  '/assets/js/muestras.js',
  '/manifest.json',
  '/icons/icon-192.png',
  '/icons/icon-512.png'
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_VERSION).then(async cache => {
      await Promise.allSettled(SHELL.map(url => cache.add(new Request(url, { cache:'reload' }))));
    })
  );
  self.skipWaiting();
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys =>
      Promise.all(keys.filter(key => key.startsWith('buscarte-v') && key !== CACHE_VERSION).map(key => caches.delete(key)))
    ).then(() => self.clients.claim())
  );
});

function shouldBypass(request) {
  if (request.method !== 'GET') return true;

  const url = new URL(request.url);

  // No cachear APIs, funciones, extensiones ni recursos de otros orígenes.
  if (url.origin !== self.location.origin) return true;
  if (url.pathname.startsWith('/.netlify/functions/') || url.pathname === '/.netlify/images') return true;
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
  const pathname = new URL(request.url).pathname;
  // La tarjeta contiene datos públicos que el artista puede cambiar o retirar.
  if (pathname.startsWith('/p/')) {
    return fetch(request).catch(() => offlineNotice('ver este perfil'));
  }
  const cache = await caches.open(CACHE_VERSION);
  const destination = request.mode === 'navigate' && OFFLINE_DESTINATIONS.get(
    pathname.toLowerCase().replace(/\/$/, '').replace(/\.html$/, '')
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

// The payload conveys a destination, never message text or a URL to navigate to.
const ACTIVITY = new Map([
  ['news', {path:'/buscARTE_anuncios.html',body:'Hay novedades en el tablón de anuncios de BuscARTE.'}],
  ['profile', {path:'/buscARTE_perfil.html',body:'¿En qué estás trabajando? Podés actualizar tu perfil en BuscARTE.'}],
  ['explore', {path:'/buscARTE_busqueda.html',body:'Date una vuelta por BuscARTE y explorá artistas de tu zona.'}]
]);
function notificationTarget(data) {
  const validId = id => typeof id === 'string' && /^[1-9]\d{0,14}$/.test(id);
  if (data?.kind === 'activity_public') {
    return data.variant === 'explore' && Object.keys(data).length === 2 ? ACTIVITY.get('explore').path : null;
  }
  if (!data || !validId(data.accountId)) return null;
  if (data.kind === 'digest') return '/buscARTE_guardados.html#busquedas';
  if (data.kind === 'activity') return ACTIVITY.get(data.variant)?.path || null;
  if (data.kind === 'messages' && validId(data.conversationId)) {
    return '/buscARTE_mensajes.html?conv=' + data.conversationId;
  }
  return null;
}

async function allowedNotice(data) {
  const subscription = await self.registration.pushManager.getSubscription();
  if (!subscription) return false;
  // Public activity has a separate revocable, HttpOnly installation proof. Never downgrade a denied private push.
  const isPublic = data.kind === 'activity_public';
  const response = await fetch('/.netlify/functions/avisos', {
    method:'POST', credentials:'same-origin', cache:'no-store', redirect:'error',
    headers:isPublic ? {'Content-Type':'application/json'} : {'Content-Type':'application/json','X-BuscARTE-Account':data.accountId},
    body:JSON.stringify({action:isPublic ? 'public_activity_status' : 'status', endpoint:subscription.endpoint,
      ...(data.kind === 'messages' ? {conversation:data.conversationId} : {})})
  });
  if (!response.ok) return false;
  const state = await response.json();
  if (isPublic) return state.allowed === true;
  return String(state.userId) === data.accountId && state.available?.[data.kind] === true &&
    state.enabled?.[data.kind] === true && (data.kind !== 'messages' || state.muted === false);
}

async function viewingThread(client, data) {
  if (!client.focused || client.visibilityState !== 'visible' ||
      !/^\/buscarte_mensajes(?:\.html)?\/?$/i.test(new URL(client.url).pathname)) return false;
  // A single chat document can switch from one thread to another without a navigation.
  return queryClient(client,{type:'ba-thread-visible',accountId:data.accountId,conversationId:data.conversationId});
}
function queryClient(client, inquiry) {
  return new Promise(resolve => {
    const channel = new MessageChannel();
    function finish(visible) {
      clearTimeout(timer);
      channel.port1.close();
      resolve(visible);
    }
    const timer = setTimeout(() => finish(false), 350);
    channel.port1.onmessage = event => finish(event.data === true);
    try { client.postMessage(inquiry,[channel.port2]); }
    catch { finish(false); }
  });
}

self.addEventListener('push', event => {
  let data;
  try { data = event.data?.json(); } catch { return; }
  if (!notificationTarget(data)) return;
  event.waitUntil((async () => {
    if (!await allowedNotice(data)) return;
    if (data.kind === 'activity_public') {
      await self.registration.showNotification('BuscARTE',{
        body:ACTIVITY.get('explore').body, icon:'/icons/icon-192.png',tag:'ba-aviso:publico:actividad',
        renotify:false,data:{kind:'activity_public',variant:'explore'}
      });
      return;
    }
    const message = data.kind === 'messages';
    if (message) {
      const windows = await self.clients.matchAll({type:'window'});
      const open = await Promise.all(windows.map(client => viewingThread(client, data)));
      if (open.some(Boolean)) return;
    }
    await self.registration.showNotification('BuscARTE', {
      body:message ? 'Tenés un mensaje en BuscARTE.' : data.kind === 'activity' ? ACTIVITY.get(data.variant).body : 'Hay nuevas coincidencias para tus búsquedas guardadas.',
      icon:'/icons/icon-192.png', tag:['ba-aviso', data.accountId, data.kind, message ? data.conversationId : 'resumen'].join(':'),
      renotify:false, data:{accountId:data.accountId,kind:data.kind,...(message ? {conversationId:data.conversationId} : {}),
        ...(data.kind === 'activity' ? {variant:data.variant} : {})}
    });
  })().catch(() => {}));
});

self.addEventListener('notificationclick', event => {
  const data = event.notification.data;
  const target = notificationTarget(data);
  if (!target) return;
  event.notification.close();
  event.waitUntil((async () => {
    if (!await allowedNotice(data)) return;
    const address = new URL(target, self.location.origin);
    // An expired session can land only in the public directory, with a fresh navigation.
    if (data.kind === 'activity_public') { await self.clients.openWindow(address.href); return; }
    const windows = await self.clients.matchAll({type:'window'});
    const matching = windows.find(client => {
      const url = new URL(client.url);
      return url.origin === address.origin &&
        url.pathname.toLowerCase().replace(/\.html$|\/$/g, '') === address.pathname.toLowerCase().replace(/\.html$|\/$/g, '') &&
        url.search === address.search && url.hash === address.hash;
    });
    // A previously opened profile can belong to an earlier login, even with the same URL.
    if (matching) {
      const current = data.kind === 'messages' ? await viewingThread(matching,data) :
        await queryClient(matching,{type:'ba-current-account',accountId:data.accountId});
      if (current) { await matching.focus(); return; }
    }
    await self.clients.openWindow(address.href);
  })().catch(() => {}));
});

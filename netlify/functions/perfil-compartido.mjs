import { createHash } from 'node:crypto';
import { backendJson, id } from '../lib/session.mjs';

export const config = { path: '/p/:id' };
const site = 'https://buscarte.com.ar';
const photos = 'https://xiaanchoanxmampegoay.supabase.co/storage/v1/object/public/fotos-perfil/';
const fields = 'id,nombre,tipo_cuenta,baneado,rubro,barrio,ciudad,provincia,foto_url';
const labels = {
  musica:'Música', actuacion:'Actuación & escena', audiovisual:'Audiovisual & fotografía',
  modelaje:'Modelaje', diseno:'Diseño & artes visuales', tatuaje:'Tatuaje & arte corporal',
  danza:'Danza', maquillaje:'Maquillaje, vestuario & FX', circo:'Circo & artes escénicas', escritura:'Escritura & guión'
};
const openProfile = "location.replace(document.getElementById('abrir-perfil').href)";
const scriptHash = createHash('sha256').update(openProfile).digest('base64');

function escape(value) {
  const entities = { '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' };
  return value.replace(/[&<>"']/g, char => entities[char]);
}
function shortText(value, max) {
  return typeof value === 'string' ? Array.from(value.replace(/\s+/g,' ').trim()).slice(0,max).join('') : '';
}
function response(method, status, head, body, extra = {}) {
  const headers = {
    'Content-Type':'text/html; charset=utf-8', 'Cache-Control':'no-store', 'X-Content-Type-Options':'nosniff',
    'Referrer-Policy':'no-referrer',
    'Content-Security-Policy':`default-src 'none'; style-src 'unsafe-inline'; script-src 'sha256-${scriptHash}'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'`,
    ...extra
  };
  return new Response(method === 'HEAD' ? null : `<!doctype html><html lang="es-AR"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
${head}
<style>body{margin:0;background:#1b1d19;color:#f1eee6;font:1rem/1.5 system-ui,sans-serif}main{max-width:32rem;margin:12vh auto;padding:0 1.5rem}h1{line-height:1.15;overflow-wrap:anywhere}a{display:inline-block;padding:.65rem 0;color:#d4f53c}</style>
</head><body><main>${body}</main></body></html>`, { status, headers });
}

export default async function perfilCompartido(request) {
  const method = request.method;
  if (!['GET','HEAD'].includes(method)) return new Response(null, { status:405, headers:{ Allow:'GET, HEAD', 'Cache-Control':'no-store' } });
  const profileId = id(new URL(request.url).pathname.match(/^\/p\/([^/]+)\/?$/)?.[1]);
  const unavailable = () => response(method, 404, '<title>Perfil no disponible | BuscARTE</title><meta name="robots" content="noindex">',
    '<h1>Este perfil no está disponible.</h1><a href="/buscARTE_busqueda.html">Explorar artistas</a>');
  if (!profileId) return unavailable();
  const destination = '/buscARTE_perfil_publico.html?id=' + profileId;
  let profile;
  try {
    const params = new URLSearchParams({ id:'eq.' + profileId, or:'(baneado.is.null,baneado.eq.false)', select:fields, limit:'1' });
    const rows = await backendJson('/rest/v1/perfiles?' + params, { signal:AbortSignal.timeout(4000) });
    if (!Array.isArray(rows) || rows.length > 1) throw new Error('Respuesta inesperada');
    profile = rows[0];
  } catch {
    return response(method, 503, '<title>Perfil temporalmente no disponible | BuscARTE</title><meta name="robots" content="noindex">',
      `<h1>No pudimos cargar la vista previa.</h1><a href="${destination}">Abrir el perfil en BuscARTE</a>`, { 'Retry-After':'30' });
  }
  if (!profile || id(profile.id) !== profileId || ![null,false].includes(profile.baneado)
    || ![null,'','artista'].includes(profile.tipo_cuenta)) return unavailable();

  const name = shortText(profile.nombre, 100) || 'Perfil de artista';
  const zone = [...new Set([shortText(profile.barrio, 60), shortText(profile.ciudad, 80)].filter(Boolean))].join(', ')
    || shortText(profile.provincia, 80);
  const discipline = Object.hasOwn(labels, profile.rubro) ? labels[profile.rubro] : '';
  const title = escape(name);
  const description = escape([discipline, zone].filter(Boolean).join(' · ') || 'Perfil de artista en BuscARTE.');
  const prefix = photos + profileId + '-';
  const ownPhoto = typeof profile.foto_url === 'string' && profile.foto_url.startsWith(prefix)
    && /^\d{10,16}\.(jpg|jpeg|png|webp)$/i.test(profile.foto_url.slice(prefix.length)) && !/\s/.test(profile.foto_url);
  const image = ownPhoto ? escape(site + '/.netlify/images?url=' + encodeURIComponent(profile.foto_url) + '&w=512&h=512&fit=cover&fm=jpg&q=75')
    : site + '/og-image.jpg';
  const imageAlt = ownPhoto ? escape('Foto de perfil de ' + name) : 'BuscARTE';
  return response(method, 200, `<title>${title} | BuscARTE</title>
<meta name="description" content="${description}">
<link rel="canonical" href="${site}/buscARTE_perfil_publico?id=${profileId}">
<meta property="og:type" content="profile"><meta property="og:locale" content="es_AR">
<meta property="og:site_name" content="BuscARTE"><meta property="og:url" content="${site}/p/${profileId}">
<meta property="og:title" content="${title}"><meta property="og:description" content="${description}">
<meta property="og:image" content="${image}"><meta property="og:image:alt" content="${imageAlt}">
<meta property="og:image:type" content="image/jpeg"><meta property="og:image:width" content="${ownPhoto ? 512 : 1200}"><meta property="og:image:height" content="${ownPhoto ? 512 : 630}">
<meta name="twitter:card" content="summary"><meta name="twitter:title" content="${title}">
<meta name="twitter:description" content="${description}"><meta name="twitter:image" content="${image}">
<meta name="twitter:image:alt" content="${imageAlt}">`,
    `<h1>${escape(name)}</h1><p>${description}</p><a id="abrir-perfil" href="${destination}">Ver perfil en BuscARTE</a>
<script>${openProfile}</script>`);
}

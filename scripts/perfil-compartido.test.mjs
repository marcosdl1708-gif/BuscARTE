import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import perfilCompartido, { config } from '../netlify/functions/perfil-compartido.mjs';

const backendOrigin = 'https://xiaanchoanxmampegoay.supabase.co';
const ownPhoto = backendOrigin + '/storage/v1/object/public/fotos-perfil/931-1796250000000.jpg';
const key = 'sb_secret_synthetic_local_fixture';
const artist = { id:931, tipo_cuenta:'artista', baneado:false, nombre:'Pilar Montes', rubro:'audiovisual',
  barrio:'Palermo', ciudad:'Buenos Aires (CABA)', provincia:'CABA', foto_url:ownPhoto };

function fixture(t, row = artist) {
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    requests.push(new URL(url));
    assert.equal(new URL(url).origin, backendOrigin);
    assert.equal(init.headers.apikey, key);
    assert.equal(init.headers.cookie, undefined);
    assert.equal(init.method || 'GET', 'GET');
    assert.equal(init.redirect, 'error');
    assert.ok(init.signal instanceof AbortSignal);
    return row instanceof Error ? new Response(null, { status:503 }) : Response.json(row ? [row] : []);
  });
  const before = globalThis.Netlify;
  globalThis.Netlify = { env:{get:name => ({SUPABASE_URL:backendOrigin, SUPABASE_SERVICE_ROLE_KEY:key})[name]} };
  t.after(() => { if (before) globalThis.Netlify = before; else delete globalThis.Netlify; });
  return requests;
}
const request = (path = '/p/931', options) => perfilCompartido(new Request('https://demo.example' + path, options));

test('bots receive public metadata in the first response; people get the same HTML and a local profile link', async t => {
  const reads = fixture(t);
  assert.equal(config.path, '/p/:id');
  const result = await request('/p/931?next=https://example.invalid/private', {headers:{'user-agent':'WhatsApp/2', Cookie:'user=fixture'}});
  const html = await result.text();
  assert.equal(result.status, 200);
  assert.equal(result.headers.get('location'), null);
  assert.equal(result.headers.get('cache-control'), 'no-store');
  assert.match(html, /property="og:url" content="https:\/\/buscarte\.com\.ar\/p\/931"/);
  assert.match(html, /property="og:title" content="Pilar Montes"/);
  assert.match(html, /property="og:description" content="Audiovisual &amp; fotografía · Palermo, Buenos Aires \(CABA\)"/);
  const image = new URL(html.match(/property="og:image" content="([^"]+)"/)[1].replaceAll('&amp;', '&'));
  assert.equal(image.origin, 'https://buscarte.com.ar');
  assert.equal(image.pathname, '/.netlify/images');
  assert.deepEqual(Object.fromEntries(image.searchParams), {url:ownPhoto,w:'512',h:'512',fit:'cover',fm:'jpg',q:'75'});
  assert.ok(html.includes('name="twitter:image" content="' + image.href.replaceAll('&','&amp;') + '"'));
  assert.ok(html.includes('property="og:image:width" content="512"'));
  assert.ok(html.includes('id="abrir-perfil" href="/buscARTE_perfil_publico.html?id=931"'));
  assert.doesNotMatch(html, /http-equiv="refresh"|demo\.example|example\.invalid|user=fixture|sb_secret/i);
  const script = html.match(/<script>([^<]*)<\/script>/)[1];
  assert.ok(script.includes("location.replace(document.getElementById('abrir-perfil').href)"));
  assert.ok(result.headers.get('content-security-policy').includes('sha256-' + createHash('sha256').update(script).digest('base64')));
  assert.equal(reads.length, 1);
  const params = reads[0].searchParams;
  assert.equal(reads[0].pathname, '/rest/v1/perfiles');
  assert.equal(params.get('select'), 'id,nombre,tipo_cuenta,baneado,rubro,barrio,ciudad,provincia,foto_url');
  assert.equal(params.get('id'), 'eq.931');
  assert.equal(params.get('or'), '(baneado.is.null,baneado.eq.false)');
  assert.equal(params.get('limit'), '1');
  assert.equal(await (await request()).text(), html);
  const head = await request('/p/931', {method:'HEAD'});
  assert.equal(head.status, 200); assert.equal(await head.text(),'');
});

test('unavailable and non-artist accounts produce the same anonymous error, even with unexpected upstream rows', async t => {
  let first;
  for (const [index, row] of [null,{...artist,baneado:true},{...artist,tipo_cuenta:'visitante'},
    {...artist,tipo_cuenta:'negocio'},{...artist,id:932},{...artist,baneado:undefined},
    {...artist,tipo_cuenta:undefined}].entries()) {
    await t.test(String(index), async nested => {
      fixture(nested,row);
      const result = await request();
      assert.equal(result.status,404);
      const html = await result.text();
      first ??= html;
      assert.equal(html,first);
      assert.doesNotMatch(html,/og:|Pilar|fotos-perfil|id=931|location.replace/);
      assert.match(html,/Explorar artistas/);
    });
  }
});

test('legacy uppercase photo names retain their exact path and match the image CDN rule', async t => {
  const original = ownPhoto.replace('.jpg', '.JPG');
  fixture(t, {...artist, foto_url:original});
  const html = await (await request()).text();
  const image = new URL(html.match(/property="og:image" content="([^"]+)"/)[1].replaceAll('&amp;', '&'));
  assert.equal(image.searchParams.get('url'), original);
  const toml = readFileSync(new URL('../netlify.toml', import.meta.url), 'utf8');
  const allowed = new RegExp(toml.match(/remote_images\s*=\s*\[\s*'([^']+)'/)[1]);
  assert.ok(allowed.test(original) && allowed.test(ownPhoto));
  assert.ok(!allowed.test(original + '?token=test') && !allowed.test(original.replace('/fotos-perfil/', '/otra-carpeta/')));
});

test('escapes artist text and falls back for legacy fields and unsupported images', async t => {
  for (const [index, photo] of [null,ownPhoto.replace('931-','99-'),ownPhoto.replace('supabase.co','example.invalid'),
    ownPhoto + '?token=private', ownPhoto + '#fragment', ownPhoto.replace('.jpg','.svg')].entries()) {
    await t.test(String(index), async nested => {
      fixture(nested, {...artist, nombre:'<Pilar & "M">', barrio:'', ciudad:'', provincia:'Córdoba', rubro:'__proto__',
        tipo_cuenta: index % 2 ? null : '', baneado:null, foto_url:photo, email:'private@example.invalid', bio:'never expose this'});
      const result = await request();
      const html = await result.text();
      assert.equal(result.status,200);
      assert.match(html,/og:title" content="&lt;Pilar &amp; &quot;M&quot;&gt;"/);
      assert.match(html,/og:description" content="Córdoba"/);
      assert.ok(html.includes('property="og:image" content="https://buscarte.com.ar/og-image.jpg"'));
      assert.doesNotMatch(html,/<Pilar|private@|never expose this|token=|#fragment|fotos-perfil/);
    });
  }
});

test('invalid ids and write methods never query profiles; network failure offers the original route', async t => {
  const reads = fixture(t,new Error('offline'));
  for (const path of ['/p/', '/p/0', '/p/0931', '/p/931/other', '/p/1234567890123456', '/p/3%2F2','/p/abc']) {
    const response = await request(path,{method:'HEAD'});
    assert.equal(response.status,404);
    assert.equal(await response.text(),'');
  }
  const denied = await request('/p/931', {method:'POST'});
  assert.equal(denied.status,405);
  assert.equal(denied.headers.get('allow'),'GET, HEAD');
  assert.equal(reads.length,0);
  const unavailable = await request('/p/931/');
  assert.equal(unavailable.status,503);
  const html = await unavailable.text();
  assert.match(html,/href="\/buscARTE_perfil_publico.html\?id=931"/);
  assert.doesNotMatch(html,/og:|Pilar|fotos-perfil/);
  assert.equal(reads.length,1);
});

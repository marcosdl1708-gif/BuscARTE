const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium, webkit } = require(process.env.BUSCARTE_PLAYWRIGHT_MODULE || 'playwright');
const { setupFixture, snapshot, origin: fixtureOrigin, root } = require('./mobile-ux-fixture.cjs');

// Real pages in two isolated browser sessions and the real SQL for sending,
// closing and reporting. Only session verification and HTTP transport are fixtures.
const sources = snapshot();
async function prettyDocumentServer(t) {
  const documents = new Map();
  for (const [file,bytes] of sources) {
    if (/^buscARTE_[a-z_]+\.html$/.test(file)) documents.set('/' + file.toLowerCase().slice(0,-5),bytes);
  }
  const server = http.createServer((request,response) => {
    const url = new URL(request.url,'http://127.0.0.1');
    const clean = url.pathname.toLowerCase().replace(/\.html$/,'');
    if (request.method !== 'GET' || !documents.has(clean)) return response.writeHead(404).end();
    if (url.pathname !== clean) return response.writeHead(301,{Location:clean + url.search}).end();
    response.writeHead(200,{'Content-Type':'text/html; charset=utf-8'}).end(documents.get(clean));
  });
  await new Promise((resolve,reject) => server.once('error',reject).listen(0,'127.0.0.1',resolve));
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  return 'http://127.0.0.1:' + server.address().port;
}
const artist = { id:101, nombre:'Pilar QA', tipo_cuenta:'artista', rubro:'audiovisual', baneado:false,
  created_at:'2026-10-12T00:00:00Z', barrio:'Palermo', ciudad:'Buenos Aires (CABA)',
  campos_especificos:{rol:['Fotógrafo'], especialidad:['Moda']} };
const client = { id:202, nombre:'Proyecto QA', email:'proyecto@example.invalid',
  tipo_cuenta:'visitante', rubro:'', baneado:false };
const secondArtist = {...artist,id:303,nombre:'Retratos QA',barrio:'Almagro',
  campos_especificos:{rol:['Fotógrafo'],especialidad:['Retrato']}};
const sqlFile = filename => fs.readFileSync(path.join(root,'supabase','migrations',filename),'utf8');
let browser, PGlite;
before(async () => {
  const modulePath = process.env.BUSCARTE_PGLITE_MODULE;
  ({ PGlite } = await import(modulePath ? pathToFileURL(modulePath).href : '@electric-sql/pglite'));
  browser = process.env.BUSCARTE_QA_BROWSER === 'webkit'
    ? await webkit.launch()
    : await chromium.launch({channel:process.platform === 'win32' ? 'msedge' : undefined});
});
after(async () => browser?.close());

async function database() {
  const db = new PGlite();
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    create table anuncios(id bigint generated always as identity primary key,user_id bigint,tipo text,rubro text,rubro_buscado text,
      titulo text,descripcion text,zona text,estado text default 'activo',oculto boolean default false,
      oculto_at timestamptz,vencido_at timestamptz,fecha_evento timestamptz,created_at timestamptz default now());
    create table mensajes(id bigint generated always as identity primary key,de_user_id bigint,para_user_id bigint,
      contenido text,anuncio_id bigint,leido boolean default false,created_at timestamptz default now());
    create table conversaciones(id bigint generated always as identity primary key,user1_id bigint,user2_id bigint,
      anuncio_id bigint,ultimo_mensaje text,updated_at timestamptz);
    grant select,insert,update on all tables in schema public to service_role;
    grant usage on all sequences in schema public to service_role;`);
  await db.exec(sqlFile('20261015125839_user_blocks_reports.sql').match(/create function public\.moderacion_lock_par\([\s\S]*?\n\$\$;/)[0]);
  for (const sql of ['20261202154436_envio_mensajes_idempotente.sql','20261203015532_vigencia_busquedas_artistas.sql',
    '20261203111350_resultado_privado_busquedas.sql']) await db.exec(sqlFile(sql));
  await db.exec('set role service_role');
  return db;
}

function transport(db) {
  async function rows(sql, args = []) { return (await db.query(sql, args)).rows; }
  return async ({state,call,url}) => {
    const id = state.user?.id, body = call.body, params = url.searchParams;
    const table = call.path.split('/').at(-1);
    if (call.method === 'POST' && table === 'login_usuario') {
      assert.equal(body.p_email,client.email);
      state.user = client;
      return {body:client};
    }
    if (table === 'conversaciones' && call.method === 'GET')
      return {body:await rows('select * from conversaciones where user1_id=$1 or user2_id=$1 order by updated_at desc',[id])};
    if (table === 'mensajes' && call.method === 'GET') {
      if (params.has('para_user_id')) return {body:await rows('select * from mensajes where para_user_id=$1 and not leido',[id])};
      return {body:await rows('select * from mensajes where de_user_id=$1 or para_user_id=$1 order by id desc',[id])};
    }
    if (table === 'mensajes' && call.method === 'PATCH') {
      const ids = params.get('id').match(/^in\.\(([\d,]+)\)$/)[1].split(',').map(Number);
      return {body:await rows('update mensajes set leido=true where para_user_id=$1 and id=any($2) returning id,leido',[id,ids])};
    }
    if (table === 'mensajes' && call.method === 'POST') {
      assert.equal(Number(body.de_user_id),id);
      const [row] = await rows('select enviar_mensaje_web($1,$2,$3,$4,$5,$6) as result',
        [id,body.para_user_id,body.contenido,body.anuncio_id ?? null,body.conversacion_id ?? null,body.request_id]);
      return {body:[{id:row.result.id}],status:201};
    }
    if (table === 'anuncios' && call.method === 'POST') {
      assert.equal(Number(body.user_id),id);
      return {body:await rows('insert into anuncios(user_id,tipo,rubro,rubro_buscado,titulo,descripcion,zona) values($1,$2,$3,$4,$5,$6,$7) returning *',
        [id,body.tipo,body.rubro,body.rubro_buscado,body.titulo,body.descripcion,body.zona]),status:201};
    }
    if (table === 'anuncios' && call.method === 'GET') {
      const filter = params.get('id');
      if (filter?.startsWith('eq.')) {
        const [row] = await rows('select * from anuncios where id=$1',[Number(filter.slice(3))]);
        if (row?.estado === 'resuelto') return {body:[{id:row.id,tipo:row.tipo,estado:row.estado,resuelto_at:row.resuelto_at}]};
        return {body:row ? [row] : []};
      }
      if (id && params.get('user_id') === 'eq.' + id) return {body:await rows('select * from anuncios where user_id=$1',[id])};
      return {body:await rows("select * from anuncios where estado='activo' and not oculto")};
    }
    if (table === 'anuncios' && call.method === 'PATCH' && Object.keys(body).join() === 'vistas') return {body:[]};
    if (table === 'gestionar_anuncio' && call.method === 'POST') {
      assert.equal(Number(body.p_user_id),id);
      return {body:await rows('select * from gestionar_vigencia_busqueda($1,$2,$3,$4)',
        [body.p_anuncio_id,id,body.p_accion,body.p_resultado])};
    }
  };
}

for (const width of [390,1366]) {
  test(width+'px: encontrar, escribir, recibir respuesta, publicar, cerrar y continuar el chat', async t => {
    const db = await database();
    const localDocumentServer = width===390 ? await prettyDocumentServer(t) : undefined;
    const origin = localDocumentServer || fixtureOrigin;
    const fixtures = [];
    t.after(async () => {
      try { for (const fixture of fixtures) await fixture.close(); } finally { await db.close(); }
    });
    async function open(route,user=null) {
      const f = await setupFixture({browser,sources,localDocumentServer,route,width,user,profiles:[artist,secondArtist,client],api:transport(db),
        init:() => localStorage.setItem('buscarte_meta_consent_v2_2026-10-15','denied')});
      fixtures.push(f);
      return f.page;
    }
    async function sendChat(page, message) {
      await page.locator('#chat-input').fill(message);
      await page.locator('#chat-send-btn').click();
      await page.locator('#chat-messages').getByText(message,{exact:true}).waitFor();
    }
    const p = await open('buscARTE_busqueda.html?rubro=audiovisual');
    await p.locator('.musician-card').first().waitFor();
    await p.locator('#main-search').fill('fotógrafo de moda en Palermo');
    await p.locator('#main-search').press('Enter');
    await p.waitForFunction(() => document.querySelectorAll('.musician-card').length === 1);
    await p.locator('.musician-card').filter({hasText:artist.nombre}).locator('.card-cta').click();
    await p.locator('#contact-profile-btn').click();
    await p.locator('#email').fill(client.email);
    await p.locator('#password').fill('Solo-prueba-2026');
    await p.locator('#btn-submit').click();
    await p.locator('#contact-card textarea').waitFor();
    await p.waitForFunction(() => document.activeElement?.matches('#contact-card textarea'));
    if (width===390) {
      const returned = new URL(p.url());
      assert.equal(returned.pathname,'/buscarte_perfil_publico');
      assert.equal(returned.searchParams.get('id'),String(artist.id));
      assert.equal(returned.hash,'#contact-card');
    }
    const hello = '¿Te interesa una sesión de fotos en Palermo?';
    await p.locator('#contact-card textarea').fill(hello);
    await p.getByRole('button',{name:'Enviar →',exact:true}).click();
    await p.getByRole('button',{name:'Ver conversación →',exact:true}).click();
    await p.locator('#chat-messages').getByText(hello,{exact:true}).waitFor();
    assert.equal(await p.locator('#chat-header-name').innerText(),artist.nombre);

    const a = await open('buscARTE_mensajes.html',artist);
    await a.locator('.conv-item').filter({hasText:client.nombre}).click();
    await a.locator('#chat-messages').getByText(hello,{exact:true}).waitFor();
    const reply = 'Sí, puedo hacer las fotos.';
    await sendChat(a,reply);
    await p.locator('#chat-messages').getByText(reply,{exact:true}).waitFor({timeout:16000});
    assert.equal(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth),true);

    await p.goto(origin+'/buscARTE_busqueda.html?rubro=audiovisual');
    await p.locator('.ad-bridge-card a').click();
    await p.locator('#modal.open #busco-titulo').fill('Fotografía para el ensayo de la obra');
    await p.locator('#busco-zona').fill('Palermo');
    await p.locator('#busco-descripcion').fill('Buscamos fotos de ensayo.');
    await p.locator('#modal .btn-submit').click();
    await p.locator('#publish-status[data-state="success"]').waitFor();
    const detail = new URL(await p.locator('#publish-view-link').getAttribute('href'),origin).href;
    await a.goto(origin+'/buscARTE_anuncios.html?tipo=busco');
    await a.getByRole('link',{name:'Fotografía para el ensayo de la obra',exact:true}).click();
    await a.locator('#contact-card textarea').waitFor();
    assert.equal(a.url(),width===390 ? detail.replace('buscARTE_anuncio_detalle.html','buscarte_anuncio_detalle') : detail);
    await p.goto(origin+'/buscARTE_mis_anuncios.html');
    await p.getByRole('button',{name:'Ya lo resolví'}).click();
    const dialog = p.getByRole('dialog',{name:'¿Cerrar esta búsqueda?'});
    await dialog.getByRole('radio',{name:'Sí',exact:true}).check();
    await dialog.getByRole('button',{name:'Cerrar búsqueda'}).click();
    await p.locator('.mi-anuncio').getByText(/Resuelta el/).waitFor();
    await a.reload();
    await a.getByRole('heading',{name:'Esta búsqueda ya se resolvió'}).waitFor();
    await a.getByRole('link',{name:'Ver búsquedas abiertas'}).click();
    await a.locator('#anuncios-empty').waitFor();
    assert.equal(await a.getByText('Fotografía para el ensayo de la obra',{exact:true}).count(),0);
    for (const page of [a,p]) {
      await page.goto(origin+'/buscARTE_mensajes.html');
      await page.locator('.conv-item').click();
      await page.locator('#chat-messages').getByText(reply,{exact:true}).waitFor();
    }
    const coordination = 'Ya cerré la búsqueda. Coordinemos por acá.';
    await sendChat(p,coordination);
    await a.locator('#chat-messages').getByText(coordination,{exact:true}).waitFor({timeout:16000});
    const final = 'Perfecto, nos vemos en el ensayo.';
    await sendChat(a,final);
    await p.locator('#chat-messages').getByText(final,{exact:true}).waitFor({timeout:16000});
    assert.deepEqual((await db.query('select contenido from mensajes order by id')).rows.map(row => row.contenido),
      [hello,reply,coordination,final]);
    assert.deepEqual((await db.query('select resultado from resultados_busquedas')).rows,[{resultado:'si'}]);
  });
}

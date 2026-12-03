const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require(process.env.BUSCARTE_PLAYWRIGHT_MODULE || 'playwright');
const { setupFixture } = require('./mobile-ux-fixture.cjs');

let browser;
before(async () => { browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : undefined }); });
after(async () => browser?.close());

const user = { id:921, nombre:'Artista de prueba', rubro:'musica', tipo_cuenta:'artista' };
const created = '2026-08-12T15:00:00Z';
const confirmed = '2026-11-30T00:30:00Z'; // Todavía es 29 de noviembre en Argentina.
const resolved = '2026-12-02T15:00:00Z';
function ad(id, extra) {
  return { id, user_id:user.id, tipo:'busco', titulo:'Se busca baterista', descripcion:'Para un show',
    estado:'activo', oculto:false, created_at:created, confirmado_at:null, resuelto_at:null, ...extra };
}
async function ownerFixture(t, rows, onWrite, width = 390) {
  const writes = [];
  const f = await setupFixture({ browser, user, profiles:[user], width, route:'buscARTE_mis_anuncios.html',
    api:async ({ call, url }) => {
      if (call.path === '/rest/v1/anuncios' && call.method === 'GET') {
        assert.equal(url.searchParams.get('user_id'), 'eq.' + user.id);
        return { body:rows };
      }
      if (call.path === '/rest/v1/rpc/gestionar_anuncio' && call.method === 'POST') {
        writes.push(call.body);
        return onWrite(call.body);
      }
    } });
  t.after(() => f.close());
  await f.page.locator('.mi-anuncio').first().waitFor();
  return { ...f, writes };
}

test('active search can be confirmed, then closed with explicit approval; it stays in the owner history', async t => {
  const row = ad(82);
  const { page, writes } = await ownerFixture(t, [row], body => {
    if (body.p_accion === 'confirmar_busqueda') row.confirmado_at = confirmed;
    if (body.p_accion === 'resolver_busqueda') Object.assign(row, { estado:'resuelto', resuelto_at:resolved });
    return { body:[row] };
  }, 320);
  const card = page.locator('.mi-anuncio');
  const still = card.getByRole('button', { name:'Sigo buscando' });
  const done = card.getByRole('button', { name:'Ya lo resolví' });
  for (const button of [still, done]) {
    const box = await button.boundingBox();
    assert.ok(box.x >= 0 && box.x + box.width <= 320 && box.height >= 44);
  }
  assert.match(await card.locator('.anuncio-date').textContent(), /^Publicada /);
  await still.click();
  await card.getByText(/Última confirmación el 29/).waitFor();
  assert.equal(row.created_at, created);
  await done.click();
  const dialog = page.getByRole('dialog', { name:'¿Cerrar esta búsqueda?' });
  const yes = dialog.getByRole('radio', { name:'Sí', exact:true });
  const no = dialog.getByRole('radio', { name:'No', exact:true });
  assert.equal(await yes.isChecked(), false);
  assert.equal(await no.isChecked(), false);
  await yes.check();
  await dialog.getByRole('button', { name:'Cancelar' }).click();
  await dialog.waitFor({ state:'hidden' });
  await done.click();
  assert.equal(await yes.isChecked(), false);
  await no.check();
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state:'hidden' });
  assert.equal(writes.length, 1);
  await done.click();
  assert.equal(await no.isChecked(), false);
  await dialog.getByRole('button', { name:'Cerrar búsqueda' }).click();
  await card.locator('.estado-resuelto').waitFor();
  assert.equal(await card.getByRole('button', { name:/Sigo buscando|Reactivar|Republicar|Ya lo resolví/ }).count(), 0);
  assert.equal(await card.getByRole('link', { name:/Ver anuncio/ }).count(), 0);
  assert.ok(await card.getByText(row.descripcion).isVisible());
  assert.match(await card.locator('.anuncio-date').textContent(), /Publicada .*Resuelta el 2/);
  assert.equal(await page.locator('#overview-activos').textContent(), '0');
  assert.deepEqual(writes, ['confirmar_busqueda','resolver_busqueda'].map(p_accion => ({
    p_anuncio_id:row.id, p_user_id:user.id, p_accion
  })));
});

for (const [width, answer, value] of [[320,'Sí','si'],[1280,'No','no']]) {
  test(width + 'px: only the explicitly selected outcome accompanies the close', async t => {
    const row = ad(22);
    const { page, writes } = await ownerFixture(t, [row], body => {
      assert.equal(body.p_resultado, value);
      Object.assign(row, { estado:'resuelto', resuelto_at:resolved });
      return { body:[row] };
    }, width);
    await page.setViewportSize({ width, height:width === 320 ? 568 : 800 });
    await page.getByRole('button', { name:'Ya lo resolví' }).click();
    const dialog = page.getByRole('dialog', { name:'¿Cerrar esta búsqueda?' });
    const group = dialog.getByRole('group', { name:'¿Encontraste al artista por BuscARTE?' });
    assert.ok(await group.getByText('Tu respuesta es opcional y privada.').isVisible());
    const buttons = dialog.getByRole('button');
    for (const target of [...await group.locator('label').all(), ...await buttons.all()]) {
      const box = await target.boundingBox();
      assert.ok(box.width >= 44 && box.height >= 44 && box.x >= 0 && box.x + box.width <= width);
      assert.ok(box.y >= 0 && box.y + box.height <= page.viewportSize().height);
    }
    if (width === 320) {
      await group.getByText(answer, { exact:true }).tap();
    } else {
      await page.keyboard.press('Tab');
      await page.keyboard.press('ArrowRight');
    }
    assert.ok(await group.getByRole('radio', { name:answer }).isChecked());
    assert.equal(writes.length, 0);
    await buttons.filter({ hasText:'Cerrar búsqueda' }).click();
    await page.locator('.estado-resuelto').waitFor();
    assert.deepEqual(writes, [{ p_anuncio_id:22, p_user_id:user.id, p_accion:'resolver_busqueda', p_resultado:value }]);
  });
}

test('a double submit sends one outcome; a failed close requires another explicit choice', async t => {
  const row = ad(90);
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  const { page, writes } = await ownerFixture(t, [row], async body => {
    if (body.p_resultado === 'si') {
      await pending;
      return { status:503, body:{} };
    }
    Object.assign(row, { estado:'resuelto', resuelto_at:resolved });
    return { body:[row] };
  });
  const done = page.getByRole('button', { name:'Ya lo resolví' });
  const dialog = page.getByRole('dialog', { name:'¿Cerrar esta búsqueda?' });
  await done.click();
  await dialog.getByRole('radio', { name:'Sí' }).check();
  try {
    await dialog.getByRole('button', { name:'Cerrar búsqueda' }).evaluate(button => {
      button.form.requestSubmit(button);
      button.form.requestSubmit(button);
    });
    await page.waitForFunction(() => document.querySelector('[data-vigencia="resolver_busqueda"]').disabled);
  } finally { release(); }
  await page.getByRole('status').filter({ hasText:'No pudimos verificar el cambio' }).waitFor();
  await done.click();
  assert.equal(await dialog.getByRole('radio', { name:'Sí' }).isChecked(), false);
  await dialog.getByRole('button', { name:'Cerrar búsqueda' }).click();
  await page.locator('.estado-resuelto').waitFor();
  assert.deepEqual(writes.map(body => body.p_resultado), ['si', undefined]);
  assert.equal(Object.hasOwn(writes[1], 'p_resultado'), false);
});

test('legacy rows, other types, expired and paused rows retain their previous controls', async t => {
  const legacy = ad(1);
  delete legacy.confirmado_at;
  delete legacy.resuelto_at;
  const rows = [legacy, ad(2, { tipo:'jam' }), ad(3, { estado:'pausado' }), ad(4, { estado:'vencido' }),
    ad(5, { oculto:true }), ad(6, { tipo:'musico', confirmado_at:confirmed })];
  const { page, writes } = await ownerFixture(t, rows, () => assert.fail('unexpected write'), 1280);
  assert.equal(await page.locator('.mi-anuncio').count(), 5);
  assert.equal(await page.getByRole('button', { name:'Sigo buscando' }).count(), 1);
  const card = id => page.locator('.mi-anuncio[data-id="' + id + '"]');
  for (const id of [1,2]) assert.ok(await card(id).getByRole('button', { name:/Pausar/ }).isVisible());
  assert.ok(await card(3).getByRole('button', { name:/Reactivar/ }).isVisible());
  assert.ok(await card(4).getByRole('button', { name:/Republicar/ }).isVisible());
  assert.ok(await card(6).getByText(/Última confirmación el 29/).isVisible());
  await card(6).getByText('Más opciones').click();
  assert.ok(await card(6).getByRole('link', { name:/Ver anuncio/ }).isVisible());
  assert.ok(await card(6).getByRole('button', { name:/Pausar/ }).isVisible());
  assert.deepEqual(writes, []);
});

test('first mobile search can be managed above the navigation bar; help and totals follow the list', async t => {
  const { page } = await ownerFixture(t, [ad(1), ad(2)], () => assert.fail('unexpected write'));
  for (const [width, height] of [[320,568],[390,844]]) {
    await page.setViewportSize({ width, height });
    await page.waitForFunction(() => document.querySelector('#anuncios-lista').nextElementSibling.id === 'anuncios-contexto');
    const title = await page.getByRole('heading', { name:'Mis anuncios' }).boundingBox();
    const filters = await page.locator('#quick-filter-tabs').boundingBox();
    const first = await page.locator('.mi-anuncio').first().boundingBox();
    const nav = await page.locator('#mobile-bottom-nav').boundingBox();
    assert.ok(title.y < filters.y && filters.y < first.y);
    for (const name of ['Sigo buscando','Ya lo resolví']) {
      const box = await page.locator('.mi-anuncio').first().getByRole('button', { name }).boundingBox();
      assert.ok(box.y + box.height <= nav.y, name + ' at ' + (box.y + box.height) + ', nav starts at ' + nav.y);
    }
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  }
  await page.setViewportSize({ width:1280, height:800 });
  await page.waitForFunction(() => document.querySelector('#quick-filter-tabs').previousElementSibling.id === 'anuncios-contexto');
  assert.ok(await page.getByRole('region', {name:'Cómo funcionan tus anuncios'}).getByText('Resuelta', {exact:true}).last().isVisible());
});

test('pending update accepts one tap, reconciles ambiguous responses and permits a retry', async t => {
  const row = ad(17);
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  let attempts = 0;
  const { page, writes } = await ownerFixture(t, [row], async () => {
    attempts++;
    if (attempts === 1) { await pending; return { body:[{ ...row, id:18, confirmado_at:confirmed }] }; }
    row.confirmado_at = confirmed;
    return { body:[row] };
  });
  const still = page.locator('[data-vigencia="confirmar_busqueda"]');
  await still.click();
  try {
    assert.ok(await still.isDisabled());
    assert.ok(await page.getByRole('button', { name:'Ya lo resolví' }).isDisabled());
    await still.evaluate(button => cambiarVigencia(button));
  } finally { release(); }
  await page.getByRole('status').filter({ hasText:'No pudimos verificar el cambio' }).waitFor();
  await page.waitForFunction(() => !document.querySelector('[data-vigencia]').disabled);
  assert.equal(writes.length, 1);
  assert.doesNotMatch(await page.locator('.anuncio-date').textContent(), /Última confirmación/);
  await still.click();
  await page.locator('.anuncio-date').filter({ hasText:/Última confirmación el 29/ }).waitFor();
  assert.equal(writes.length, 2);
});

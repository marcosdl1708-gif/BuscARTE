const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require(process.env.BUSCARTE_PLAYWRIGHT_MODULE || 'playwright');
const { setupFixture, origin } = require('./mobile-ux-fixture.cjs');

const user = { id:710, nombre:'Artista de prueba', rubro:'audiovisual', tipo_cuenta:'artista' };
const rows = ['busco','jam','clases','ofrezco','vende'].flatMap((tipo, i) =>
  ['musica','audiovisual'].map((rubro,j) => ({id:200 + 2*i + j,tipo,rubro,rubro_buscado:rubro,
    user_id:user.id,titulo:tipo + ' · ' + rubro,estado:'activo',created_at:'2026-12-01T12:00:00Z'})));
const cards = '#anuncios-lista .anuncio';
let browser;
before(async () => { browser = await chromium.launch({channel:process.platform === 'win32' ? 'msedge' : undefined}); });
after(async () => browser?.close());

async function fixture(t, route, identity) {
  const f = await setupFixture({browser, route, user:identity, profiles:[user],
    api({call}) {
      if (call.method === 'GET' && call.path === '/rest/v1/anuncios') return {body:rows};
    }
  });
  t.after(() => f.close());
  return f.page;
}

async function checkResults(p, tipo, expectedRows, tab) {
  await p.waitForFunction(({tipo, expected}) => {
    const shown = [...document.querySelectorAll('#anuncios-lista .anuncio')];
    return shown.length === expected && (tipo === 'todos' || shown.every(card => card.dataset.tipo === tipo));
  }, {tipo, expected:expectedRows.length});
  const ids = await p.locator(cards).evaluateAll(nodes => nodes.map(n => Number(n.dataset.id)).sort());
  assert.deepEqual(ids, expectedRows.map(row => row.id).sort());
  if (tab) assert.equal(await p.locator('.tipo-tab.active').textContent(), tab);
  else assert.equal(await p.locator('.tipo-tabs').isVisible(), false);
}

const entries = [
  ['index.html', '.intent-card', [['Oportunidades','busco','Busco artista'],['Eventos y jams','jam','Jam / Evento'],
    ['Clases y talleres','clases','Clases'],['Marketplace','vende',null]]],
  ['buscARTE_index.html', '.step', [['Mirá oportunidades','busco','Busco artista'],
    ['Compartí una jam','jam','Jam / Evento'],['Comprá y vendé','vende',null]]]
];
for (const [home, selector, options] of entries) {
  for (const actor of [null, user]) {
    test(home + ' opens each chosen category across disciplines for ' + (actor?.rubro || 'guests'), async t => {
      const p = await fixture(t, home, actor);
      for (const [label,tipo,tab] of options) {
        const cta = p.locator(selector).filter({hasText:label});
        await cta.click();
        await p.waitForURL(url => url.pathname.endsWith('buscARTE_anuncios.html') && url.searchParams.get('tipo') === tipo);
        const expected = rows.filter(row => row.tipo === tipo);
        await checkResults(p,tipo,expected,tab);
        await p.reload();
        await checkResults(p,tipo,expected,tab);
        await p.goto(origin + '/' + home);
      }
    });
  }
}

test('changing the category keeps all disciplines until a user explicitly chooses a discipline, including after reload', async t => {
  const p = await fixture(t, 'buscARTE_anuncios.html?tipo=busco', user);
  await checkResults(p,'busco',rows.filter(r => r.tipo === 'busco'),'Busco artista');
  const tabs = p.locator('.tipo-tabs');
  const nonSale = rows.filter(r => r.tipo !== 'vende');
  await tabs.getByRole('button',{name:/^Clases$/i}).click();
  await checkResults(p,'clases',rows.filter(r => r.tipo === 'clases'),'Clases');
  assert.equal(new URL(p.url()).searchParams.get('tipo'),'clases');
  await tabs.getByRole('button',{name:/^Todos$/i}).click();
  await p.reload();
  await checkResults(p,'todos',nonSale,'Todos');
  const filters = p.locator('#fp-rubro-global');
  if (!await filters.isVisible()) await p.getByRole('button',{name:/Filtros/}).first().click();
  await filters.locator('[data-rubro="audiovisual"]').click();
  await p.reload();
  await checkResults(p,'todos',nonSale.filter(r => r.rubro === 'audiovisual'),'Todos');
  await tabs.getByRole('button',{name:/^Busco foto\/video$/i}).click();
  await p.reload();
  await checkResults(p,'busco',rows.filter(r => r.tipo === 'busco' && r.rubro_buscado === 'audiovisual'),'Busco foto/video');
});

for (const [tipo,tab] of [['jam','Jam / Evento'],['clases','Clases']]) {
  test('an explicit audiovisual/' + tipo + ' link renders the chosen tab even when absent from the default board', async t => {
    const p = await fixture(t, 'buscARTE_anuncios.html?rubro=audiovisual&tipo=' + tipo, user);
    const expected = rows.filter(r => r.tipo === tipo && r.rubro === 'audiovisual');
    await checkResults(p,tipo,expected,tab);
    await p.reload();
    await checkResults(p,tipo,expected,tab);
    await p.locator('.tipo-tabs').getByRole('button',{name:/^Todos$/i}).click();
    await checkResults(p,'todos',rows.filter(r => r.tipo !== 'vende' && r.rubro === 'audiovisual'),'Todos');
    await p.reload();
    assert.equal(await p.locator('.tipo-tab').filter({hasText:tab}).count(),0);
  });
}

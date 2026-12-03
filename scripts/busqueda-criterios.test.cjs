const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require(process.env.BUSCARTE_PLAYWRIGHT_MODULE || 'playwright');
const { setupFixture } = require('./mobile-ux-fixture.cjs');

let browser;
before(async () => { browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : undefined }); });
after(async () => browser?.close());

function artist(id, rubro, extra = {}) {
  return { id, rubro, tipo_cuenta:'artista', nombre:'Artista ' + id, baneado:false,
    created_at:new Date(Date.UTC(2026, 9, id)).toISOString(), ...extra };
}
const photo = artist(1, 'audiovisual', { ciudad:'Buenos Aires (CABA)', barrio:'Palermo',
  campos_especificos: {rol:['Fotógrafo'], especialidad:['Moda']} });
const video = artist(2, 'audiovisual', { ciudad:'Gran Buenos Aires', barrio:'Centro',
  campos_especificos: {'chips-rol-av':['Videomaker'], 'chips-esp-av':['Moda']} });
const portrait = artist(3, 'audiovisual', { ciudad:'Lanús', provincia:'Buenos Aires',
  campos_especificos: JSON.stringify({rol:['Fotógrafo'], especialidad:['Retrato']}) });
const bass = artist(4, 'musica', { instrumento:'Bajo', generos:'Jazz', ciudad:'Capital Federal', barrio:'Palermo' });
const guitar = artist(5, 'musica', { instrumento:'Guitarra', generos:'Rock', ciudad:'Rosario' });

async function directory(t, rubro, profiles, params = '', user = null) {
  const f = await setupFixture({browser, width:1366, route:'buscARTE_busqueda.html?rubro=' + rubro + params,
    profiles, user});
  t.after(() => f.close());
  await f.page.waitForFunction(() => perfilesCache !== null && !resultsLoading && window.BuscARTESesion.status !== 'pending');
  return f.page;
}
async function ids(page) {
  await page.waitForFunction(() => !resultsLoading);
  return page.locator('.musician-card').evaluateAll(cards => cards.map(card => Number(card.dataset.id)));
}
async function search(page, text) {
  await page.locator('#main-search').fill(text);
  await page.locator('#main-search').press('Enter');
  return ids(page);
}

test('phrase crosses specialty, role and neighborhood, including historic fields', async t => {
  const page = await directory(t, 'audiovisual', [photo, video, portrait]);
  assert.deepEqual(await search(page, 'fotógrafo de moda en Palermo'), [1]);
  assert.deepEqual(await search(page, 'fotografo moda palermo'), [1]);
  assert.deepEqual(await search(page, 'fotógrafo de moda en Rosario'), []);
  assert.deepEqual(await search(page, 'fotógrafo de retrato'), [3]);
  assert.deepEqual(await search(page, 'videomaker moda'), [2]);
});

test('the directory offers one project entry after short lists and preserves its position on longer lists', async t => {
  for (const count of [0,1,2,3,4,11]) {
    const profiles = Array.from({length:count},(_,i) => artist(i+1,'audiovisual'));
    const page = await directory(t,'audiovisual',profiles);
    const project = page.getByRole('link',{name:'Publicar una búsqueda',exact:true});
    assert.equal(await project.count(),1,`project entry with ${count} results`);
    assert.match(await project.getAttribute('href'),/publicar=busco&rubro=audiovisual/);
    if (count > 0) {
      const bridge = page.locator('.ad-bridge-card');
      assert.equal(await bridge.locator('xpath=preceding-sibling::*[contains(@class,"musician-card")]').count(),Math.min(count,6));
      if (count > 9) {
        await page.locator('#btn-load-more').click();
        await page.waitForFunction(n => document.querySelectorAll('.musician-card').length === n,count);
        assert.equal(await bridge.count(),1);
      }
    }
  }
});

test('CABA, GBA, registered municipios and the provincial interior stay distinct', async t => {
  const rows = [photo, video, portrait, artist(4, 'audiovisual', {ciudad:'La Plata', provincia:'Buenos Aires'}),
    artist(5, 'audiovisual', {ciudad:'Buenos Aires', provincia:'CABA'}),
    artist(6, 'audiovisual', {ciudad:'Pilar', provincia:'Córdoba'}),
    artist(7, 'audiovisual', {ciudad:'GBA Zona Norte'}), artist(8, 'audiovisual', {ciudad:'Capital Federal'})];
  const page = await directory(t, 'audiovisual', rows, '&ciudad=CABA');
  assert.equal(await page.locator('#ciudad-select').inputValue(), 'Buenos Aires (CABA)');
  assert.deepEqual(await ids(page), [8,5,1]);
  await page.locator('#ciudad-select').selectOption('Gran Buenos Aires');
  assert.deepEqual(await ids(page), [7,3,2]);
  await page.locator('#ciudad-select').selectOption('La Plata');
  assert.deepEqual(await ids(page), [4]);
});

test('en inside an artist name or professional role stays searchable, including from a filtered city', async t => {
  const rows = [
    artist(8, 'audiovisual', {nombre:'Sonido en Vivo', ciudad:'Rosario'}),
    artist(9, 'audiovisual', {campos_especificos:{rol:['Sonido en vivo']}, ciudad:'Córdoba'}),
    artist(10, 'audiovisual', {bio:'Sonido en vivo. Fotógrafo de moda en Palermo.', ciudad:'Rosario'})
  ];
  const page = await directory(t, 'audiovisual', rows);
  assert.deepEqual(await search(page, 'sonido en vivo'), [9,8]);
  assert.deepEqual(await search(page, 'fotógrafo de moda en Palermo'), []);
  await page.locator('#ciudad-select').selectOption('Rosario');
  assert.deepEqual(await search(page, 'sonido en vivo'), [8]);
});

test('different filter groups intersect and alternatives within the same group combine', async t => {
  const page = await directory(t, 'audiovisual', [photo, video, portrait]);
  await page.getByRole('button', {name:'Fotógrafo', exact:true}).click();
  await page.getByRole('button', {name:'Moda', exact:true}).click();
  assert.deepEqual(await ids(page), [1]);
  await page.getByRole('button', {name:'Retrato', exact:true}).click();
  assert.deepEqual(await ids(page), [3,1]);
  await page.locator('#ciudad-select').selectOption('Gran Buenos Aires');
  assert.deepEqual(await ids(page), [3]);
});

test('musical aliases still work; guests see the real ordering', async t => {
  const doubleBass = artist(6, 'musica', { instrumento:'Contrabajo', generos:'Jazz', bio:'Trabajo en Palermo' });
  const page = await directory(t, 'musica', [bass, guitar, doubleBass]);
  assert.equal(await page.locator('#sort-select').inputValue(), 'recientes');
  assert.equal(await page.locator('option[value="afinidad"]').isDisabled(), true);
  assert.deepEqual(await ids(page), [6,5,4]);
  assert.deepEqual(await search(page, 'bajista de jazz en Palermo'), [4]);
  assert.deepEqual(await search(page, 'bajista de rock en Palermo'), []);
  assert.deepEqual(await search(page, 'bajo'), [4]);
  await search(page, '');
  await page.getByRole('button', {name:'Bajo', exact:true}).click();
  assert.deepEqual(await ids(page), [4]);
});

test('affinity ranks matching Music profiles only with verified musical preferences', async t => {
  const user = artist(17, 'musica', { generos:'Jazz' });
  const page = await directory(t, 'musica', [bass, guitar], '', user);
  assert.equal(await page.locator('#sort-select').inputValue(), 'afinidad');
  assert.deepEqual(await ids(page), [4,5]);
  await page.locator('#sort-select').selectOption('recientes');
  assert.deepEqual(await ids(page), [5,4]);
  const other = await directory(t, 'audiovisual', [photo, video], '', user);
  assert.equal(await other.locator('#sort-select').inputValue(), 'recientes');
  assert.equal(await other.locator('option[value="afinidad"]').isDisabled(), true);
  const blank = await directory(t, 'musica', [bass, guitar], '', artist(18, 'musica'));
  assert.equal(await blank.locator('#sort-select').inputValue(), 'recientes');
});

test('historic musical Otro URLs select the intended group and survive a reload', async t => {
  const rows = [artist(1,'musica',{instrumento:'Otro',generos:'Rock'}),
    artist(2,'musica',{instrumento:'Guitarra',generos:'Otro'})];
  const page = await directory(t, 'musica', rows, '&genero=Otro');
  assert.deepEqual(await ids(page), [2]);
  assert.deepEqual(await page.locator('.fchip.on').allTextContents(), ['Otro género']);
  await page.reload();
  await page.waitForFunction(() => perfilesCache !== null && !resultsLoading);
  assert.deepEqual(await ids(page), [2]);
  const other = await directory(t, 'musica', rows, '&instrumento=Otro');
  assert.deepEqual(await ids(other), [1]);
});

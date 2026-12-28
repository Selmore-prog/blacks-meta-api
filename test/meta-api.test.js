// Versión de la API de Meta en un solo lugar + lo que cambió de v21 a v26 (28-dic-2026).
// No llama a Meta: fetch falso. Corre con: node --test test/meta-api.test.js
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const RAIZ = path.join(__dirname, '..');
const archivos = ['src', 'scripts'].flatMap((d) => fs.readdirSync(path.join(RAIZ, d))
  .filter((f) => f.endsWith('.js')).map((f) => path.join(d, f)));
const leer = (f) => fs.readFileSync(path.join(RAIZ, f), 'utf8');
const { API_VERSION, sinExplore, SOLO_SITIO } = require('../src/metaApi');

test('la versión sólo se escribe en src/metaApi.js', () => {
  assert.match(API_VERSION, /^v\d+\.0$/);
  assert.equal(require('../src/config').meta.apiVersion, API_VERSION);
  const sueltas = archivos.filter((f) => f !== path.join('src', 'metaApi.js')
    && /graph(-video)?\.facebook\.com\/v\d|META_API_VERSION|['"`]v\d\d\.0['"`]/.test(leer(f)));
  assert.deepEqual(sueltas, []);
});

test('ningún script pide la ubicación explore, y se saca al copiar un conjunto viejo', () => {
  const conExplore = archivos.filter((f) => /instagram_positions: \[[^\]]*explore/.test(leer(f)));
  assert.deepEqual(conExplore, []);
  const viejo = { age_min: 25, instagram_positions: ['stream', 'explore', 'reels'] };
  assert.deepEqual(sinExplore(viejo), { age_min: 25, instagram_positions: ['stream', 'reels'] });
  assert.deepEqual(viejo.instagram_positions, ['stream', 'explore', 'reels']); // no pisa el original
  assert.deepEqual(sinExplore({ age_min: 25 }), { age_min: 25 }); // ubicaciones automáticas
});

test('los creativos que llevan a la web no se van a la tienda de Facebook', () => {
  assert.equal(SOLO_SITIO.destination_spec.destination_type, 'WEBSITE_AND_SHOP_OPT_OUT');
  for (const f of ['subir-anuncios', 'subir-piezas-motor', 'setup-catalogo-mas-vendidos']) {
    assert.match(leer(path.join('scripts', `${f}.js`)), /\.\.\.SOLO_SITIO/);
  }
});

test('nadie usa ?ids= ni la métrica impressions de Instagram, que Meta retiró', () => {
  assert.doesNotMatch(leer('src/adsPerformance.js'), /ids: lote/);
  assert.match(leer('src/insights.js'), /metrics = 'reach,views,/);
});

test('las vistas de Instagram se guardan en la columna impressions', async () => {
  const dbPath = require.resolve('../src/db');
  const guardado = [];
  require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: {
    async query(sql, params) {
      if (/^SELECT/.test(sql.trim())) return { rows: [{ id: 7, meta_post_id: '111' }] };
      guardado.push(params);
      return { rows: [] };
    },
  } };
  const config = require('../src/config');
  config.meta.pageAccessToken = 'falso';
  const original = global.fetch;
  global.fetch = async () => ({ json: async () => ({ data: [
    { name: 'reach', values: [{ value: 40 }] }, { name: 'views', values: [{ value: 90 }] }, { name: 'likes', values: [{ value: 5 }] },
  ] }) });
  try { await require('../src/insights').syncPostInsights(); } finally { global.fetch = original; }
  assert.deepEqual(guardado, [[7, '111', 40, 90, 0, 0, 5, 0]]);
});

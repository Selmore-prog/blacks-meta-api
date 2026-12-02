// Página "Más vendidos" de la tienda (2-dic-2026): lo más vendido en 30 días,
// con relleno de 90 días en un mes flojo. Base FALSA: no toca la base de verdad.
// Corre con: node --test test/mas-vendidos.test.js
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');

const SRC = path.join(__dirname, '..', 'src');
const consultas = [];
let filas30 = [];
let filas90 = [];
let falla90 = false;
let config = null;

const pool = {
  async query(sql, params = []) {
    consultas.push({ sql, params });
    if (/FROM orders_cache/.test(sql)) {
      if (falla90) throw new Error('relation "orders_cache" does not exist');
      const fuera = new Set(params[1].map(Number));
      return { rows: filas90.filter((r) => !fuera.has(Number(r.id))).slice(0, params[0]) };
    }
    if (/FROM products_cache/.test(sql) && /sales_30d/.test(sql)) {
      const fuera = new Set(params[1].map(Number));
      return { rows: filas30.filter((r) => !fuera.has(Number(r.id))).slice(0, params[0]) };
    }
    throw new Error('SQL no previsto en la prueba: ' + sql.slice(0, 60));
  },
};

const fake = (archivo, exportsObj) => {
  const id = path.join(SRC, archivo);
  require.cache[id] = { id, filename: id, loaded: true, exports: exportsObj };
};
fake('db.js', pool);
fake('settings.js', { getSetting: async () => (config ? JSON.stringify(config) : null), setSetting: async () => {} });
fake('analytics.js', { runReport: async () => ({ rows: [] }), isEnabled: () => false });

const hr = require(path.join(SRC, 'homeRails.js'));

const fila = (id, extra = {}) => ({
  id, name: `Producto ${id}`, brand: null, price: 50999, promo_price: 43999, stock: 40, sizes_in_stock: 6,
  image_url: `https://x.mitiendanube.com/stores/1/1/products/f${id}-1024-1024.webp`, images: [],
  free_shipping: false, permalink: `producto-${id}`, ...extra,
});

test.beforeEach(() => {
  consultas.length = 0;
  filas30 = []; filas90 = []; falla90 = false;
  config = { rails: [], transfer_discount_pct: 10, blocked_ids: [] };
});

test('con 8 o más de 30 días no consulta el relleno y respeta el orden', async () => {
  filas30 = [1, 2, 3, 4, 5, 6, 7, 8, 9].map((id) => fila(id));
  const r = await hr.buildMasVendidos();
  assert.deepStrictEqual(r.products.map((p) => p.id), [1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.strictEqual(r.dias, 30);
  assert.strictEqual(r.relleno_dias, null);
  assert.ok(!consultas.some((c) => /orders_cache/.test(c.sql)), 'no hacía falta el relleno');
  const q = consultas[0];
  assert.match(q.sql, /ORDER BY sales_30d DESC, stock DESC/);
  assert.match(q.sql, /COALESCE\(sales_30d, 0\) > 0/);
  assert.match(q.sql, /stock >= 5/, 'mismo piso que los rieles (eligibleSQL)');
  assert.strictEqual(q.params[0], hr.MV_MAXIMO);
});

test('tarjeta igual a la del riel: url con barra, oferta, % y transferencia', async () => {
  filas30 = [fila(1), fila(2), fila(3), fila(4), fila(5), fila(6), fila(7), fila(8)];
  const [p] = (await hr.buildMasVendidos()).products;
  assert.strictEqual(p.url, '/productos/producto-1/');
  assert.strictEqual(p.price, 50999);
  assert.strictEqual(p.promo_price, 43999);
  assert.strictEqual(p.discount_pct, 14);
  assert.strictEqual(p.transfer_price, 39599.1);
  assert.ok(!('sales_30d' in p), 'no publica cuántas unidades se vendieron');
});

test('con menos de 8 completa con 90 días, después y sin repetir', async () => {
  filas30 = [fila(1), fila(2), fila(3)];
  filas90 = [fila(2), fila(10), fila(11), fila(1), fila(12), fila(13), fila(14), fila(15)];
  const r = await hr.buildMasVendidos();
  assert.deepStrictEqual(r.products.map((p) => p.id), [1, 2, 3, 10, 11, 12, 13, 14]);
  assert.strictEqual(r.products.length, hr.MV_MINIMO);
  assert.strictEqual(r.relleno_dias, 90);
  const q = consultas.find((c) => /orders_cache/.test(c.sql));
  assert.match(q.sql, /payment_status = 'paid'/);
  assert.match(q.sql, /cancelled_at IS NULL/);
  assert.strictEqual(q.params[2], 90);
});

test('lo que el dueño sacó del home tampoco sale acá', async () => {
  config.blocked_ids = [2, '3'];
  filas30 = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((id) => fila(id));
  const r = await hr.buildMasVendidos();
  assert.deepStrictEqual(r.products.map((p) => p.id), [1, 4, 5, 6, 7, 8, 9, 10]);
});

test('si el relleno falla, sale igual con lo de 30 días', async () => {
  filas30 = [fila(1), fila(2)];
  falla90 = true;
  const r = await hr.buildMasVendidos();
  assert.deepStrictEqual(r.products.map((p) => p.id), [1, 2]);
  assert.strictEqual(r.relleno_dias, null);
});

test('sin foto o sin dirección no se publica', async () => {
  filas30 = [fila(1), fila(2, { image_url: null }), fila(3, { permalink: null }), fila(4), fila(5), fila(6), fila(7), fila(8), fila(9), fila(10)];
  const r = await hr.buildMasVendidos();
  assert.deepStrictEqual(r.products.map((p) => p.id), [1, 4, 5, 6, 7, 8, 9, 10]);
});

test('la ruta es pública (la pide la tienda) y cachea', () => {
  const fs = require('fs');
  const s = fs.readFileSync(path.join(SRC, 'server.js'), 'utf8');
  const open = s.slice(s.indexOf('const open = ['), s.indexOf('];', s.indexOf('const open = [')));
  assert.ok(open.includes("'/api/mas-vendidos'"), 'tiene que estar en la lista de rutas abiertas');
  assert.match(s, /app\.get\('\/api\/mas-vendidos', publicGetCors,/);
  assert.match(s, /app\.options\('\/api\/mas-vendidos', publicGetCors\)/);
});

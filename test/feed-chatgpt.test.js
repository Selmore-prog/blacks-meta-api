// Archivo de productos para ChatGPT (src/feedChatgpt.js), sin red ni base.
// node --test test/feed-chatgpt.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const { armar, filasDe, textoPlano, gtinValido, marca, crear, COLUMNAS } = require('../src/feedChatgpt');

const es = (t) => ({ es: t });
const foto = (id, position) => ({ id, position, src: `https://cdn.test/f${id}-1024-1024.webp` });
const v = (id, color, talle, extra = {}) => ({
  id, price: '54999.00', promotional_price: '39999.00', stock: 5, visible: true, image_id: color === 'Negro' ? 3 : 1,
  values: [es(color), es(talle)], gender: null, barcode: null, mpn: null, ...extra,
});
const jean = (variants, extra = {}) => ({
  promo_price: 39999,
  raw: {
    id: 900, name: es('Jean Vaquero'), brand: 'Vaquero', published: true, visibility: 'visible', has_stock: true, is_kit: false,
    canonical_url: 'https://blacksindumentaria.com.ar/productos/jean/', attributes: [es('Color'), es('Talle')],
    description: es('<!--calce:regular--><p>Denim, 12 oz</p><ul><li>Recto</li><li>Cierre &quot;YKK&quot;</li></ul>'),
    images: [foto(1, 1), foto(2, 2), foto(3, 3), foto(4, 4)],
    categories: [
      { id: 21736015, name: es('Shop Online'), parent: null }, { id: 5, name: es('Pantalones'), parent: 21736015 },
      { id: 6, name: es('Jeans'), parent: 5 }, { id: 7, name: es('NAVIDAD'), parent: 21736015 },
    ],
    variants, ...extra,
  },
});

// Lector de CSV mínimo, para comprobar el archivo como lo lee otro programa.
function leer(csv) {
  const filas = [[]]; let c = ''; let dentro = false;
  for (let i = 0; i < csv.length; i += 1) {
    const x = csv[i];
    if (dentro) { if (x === '"') { if (csv[i + 1] === '"') { c += '"'; i += 1; } else dentro = false; } else c += x; }
    else if (x === '"') dentro = true;
    else if (x === ',') { filas.at(-1).push(c); c = ''; }
    else if (x === '\n') { filas.at(-1).push(c); c = ''; filas.push([]); }
    else if (x !== '\r') c += x;
  }
  filas.pop();
  const [cab, ...resto] = filas;
  return resto.map((f) => { assert.equal(f.length, cab.length); return Object.fromEntries(cab.map((k, i) => [k, f[i]])); });
}

test('una fila por color y talle, con precio, oferta, foto del color y link a la variante', () => {
  const { csv } = armar([jean([v(11, 'Claro', '40'), v(12, 'Negro', '42', { stock: 0 })])]);
  const [a, b] = leer(csv);
  assert.deepEqual(Object.keys(a), COLUMNAS);
  assert.equal(a.item_id, '11');
  assert.equal(a.group_id, 'P900');
  assert.equal(a.listing_has_variations, 'true');
  assert.deepEqual(JSON.parse(a.variant_dict), { Color: 'Claro', Talle: '40' });
  assert.equal(a.title, 'Jean Vaquero — Claro, talle 40');
  assert.equal(a.url, 'https://blacksindumentaria.com.ar/productos/jean/?variant=11');
  assert.equal(a.price, '54999.00 ARS');
  assert.equal(a.sale_price, '39999.00 ARS');
  assert.equal(a.availability, 'in_stock');
  assert.equal(a.product_category, 'Pantalones > Jeans');
  assert.match(a.image_url, /f1-/);
  assert.match(a.additional_image_urls, /f2-/);
  assert.doesNotMatch(a.additional_image_urls, /f3-|f4-/, 'las fotos del negro no van en el claro');
  assert.equal(b.availability, 'out_of_stock');
  assert.match(b.image_url, /f3-/);
});

test('con los atributos cargados al revés (Talle, Color) el título sale igual', () => {
  const alReves = v(1, 'Claro', '40', { values: [es('40'), es('Claro')] });
  const [f] = filasDe(jean([alReves, { ...alReves, id: 2, values: [es('42'), es('Claro')] }], { attributes: [es('Talle'), es('Color')] }));
  assert.equal(f.title, 'Jean Vaquero — Claro, talle 40');
  assert.equal(f.variant_dict, '{"Color":"Claro","Talle":"40"}');
  assert.deepEqual([f.color, f.size], ['Claro', '40']);
});

test('no entran: sin precio, agotados, despublicados ni merchandising', () => {
  assert.deepEqual(filasDe(jean([v(1, 'Claro', '40', { price: null })])), []);
  assert.deepEqual(filasDe(jean([v(1, 'Claro', '40', { stock: 0 })])), []);
  assert.deepEqual(filasDe(jean([v(1, 'Claro', '40')], { published: false })), []);
  assert.deepEqual(filasDe(jean([v(1, 'Claro', '40')], { categories: [{ id: 1623225, name: es('Merchandising') }] })), []);
});

test('la variante oculta (stock null) no figura en stock', () => {
  const f = filasDe(jean([v(1, 'Claro', '40'), v(2, 'Claro', '56', { stock: null, visible: false })]));
  assert.deepEqual(f.map((x) => x.item_id), ['1']);
});

test('dos variantes iguales: queda una sola, la que tiene stock', () => {
  const f = filasDe(jean([v(1, 'Claro', '40', { stock: 0 }), v(2, 'Claro', '40')]));
  assert.deepEqual(f.map((x) => [x.item_id, x.availability]), [['2', 'in_stock']]);
});

test('kit: precio final con su descuento; si no se pudo leer, no entra', () => {
  const unico = [{ id: 5, price: '59997.00', promotional_price: null, stock: null, visible: true, image_id: null, values: [] }];
  const kit = { ...jean(unico, { is_kit: true, attributes: [] }), kit_discount_pct: 5, promo_price: 56997.15 };
  const [f] = filasDe(kit);
  assert.equal(f.price, '59997.00 ARS');
  assert.equal(f.sale_price, '56997.15 ARS');
  assert.equal(f.group_id, undefined);
  assert.equal(f.url, 'https://blacksindumentaria.com.ar/productos/jean/');
  assert.deepEqual(filasDe({ ...kit, kit_discount_pct: null, promo_price: null }), []);
  assert.equal(filasDe({ ...kit, kit_discount_pct: 0, promo_price: null })[0].sale_price, '');
  kit.raw.has_stock = false;
  assert.deepEqual(filasDe(kit), []);
});

test('la oferta igual o más cara que el precio no va', () => {
  assert.equal(filasDe(jean([v(1, 'Claro', '40', { promotional_price: '54999.00' })]))[0].sale_price, '');
});

test('descripción: texto corrido, sin comentarios ni etiquetas, y con comillas bien escapadas', () => {
  assert.equal(textoPlano('<!--x--><h3>Tela</h3><p>Denim&nbsp;12 oz</p><script>a()</script><ul><li>Recto</li></ul>'), 'Tela. Denim 12 oz. Recto');
  assert.ok(textoPlano('palabra '.repeat(2000)).length <= 5000);
  const [f] = leer(armar([jean([v(1, 'Claro', '40')])]).csv);
  assert.equal(f.description, 'Denim, 12 oz. Recto. Cierre "YKK"');
});

test('marca: se unifica y no se manda "Genérica" ni "Propia"', () => {
  const m = (brand, name = 'Pantalón') => marca({ brand, name: es(name) });
  assert.equal(m('PAMPERO'), 'Pampero');
  assert.equal(m('Propia', 'Cargo Ripstop Gurre'), 'Gurre');
  assert.equal(m(null, 'Guante Frigo Pampero'), 'Pampero');
  assert.equal(m('Genérica', 'Top Deportivo'), 'Blacks');
  assert.equal(m('Otra Marca'), 'Otra Marca');
});

test('código de barras: sólo con dígito verificador correcto', () => {
  assert.equal(gtinValido('4006381333931'), '4006381333931');
  assert.equal(gtinValido('4006381333930'), '');
  assert.equal(gtinValido('CJP-38'), '');
});

const varios = (n) => Array.from({ length: n }, (_, i) => jean([v(100 + i, 'Claro', '40')], { id: 1000 + i }));

test('con una lectura corta o caída usa el respaldo, y sin respaldo falla (nunca un archivo vacío)', async () => {
  const corto = crear({ vivo: async () => varios(2), respaldo: async () => varios(30) });
  assert.equal((await corto()).origen, 'products_cache');
  const caido = crear({ vivo: async () => { throw new Error('503'); }, respaldo: async () => [] });
  await assert.rejects(caido());
});

test('si Tiendanube falla al renovar, sigue con el último archivo bueno', async () => {
  let n = 0;
  const f = crear({ vivo: async () => { n += 1; if (n > 1) throw new Error('caída'); return varios(30); }, respaldo: async () => [], ttl: -1 });
  const primero = await f();
  assert.equal((await f()).at, primero.at);
  await new Promise((r) => setImmediate(r));
  assert.equal((await f()).productos, 30);
});

test('muchos pedidos a la vez hacen una sola lectura', async () => {
  let n = 0;
  const f = crear({ vivo: async () => { n += 1; return varios(30); }, respaldo: async () => [] });
  await Promise.all([f(), f(), f()]);
  assert.equal(n, 1);
});

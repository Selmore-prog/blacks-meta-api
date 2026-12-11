/* =========================================================================
 * ARCHIVO DE PRODUCTOS PARA CHATGPT (dic-2026)
 *
 * En ChatGPT (Business Hub → Productos → "Usar una URL alojada") se pega UNA
 * dirección y OpenAI la lee sola:
 *     https://blacks-meta-api.onrender.com/feeds/chatgpt-productos.csv
 * Formato: https://developers.openai.com/commerce/specs/file-upload/products
 *
 * QUÉ ENTRA: una fila por color y talle de los productos publicados, con precio
 * y con algún talle en stock. Los talles agotados de esos productos van como
 * `out_of_stock`. Los mayoristas no entran: no tienen precio y `price` es
 * obligatorio. Merchandising queda afuera a propósito (por ahora).
 *
 * CADA ENVÍO ES LA FOTO COMPLETA DEL CATÁLOGO: lo que no está en el archivo,
 * OpenAI lo borra. Por eso NUNCA se contesta un archivo vacío o a medias: si no
 * hay datos confiables se contesta 503 y OpenAI se queda con lo que tenía.
 *
 * Los datos salen de la API de Tiendanube (no de products_cache, que se
 * actualiza una vez por día: en una oferta flash mostraría el precio viejo) y
 * se guardan 30 minutos. products_cache es sólo el respaldo.
 *
 * Detalles medidos sobre el catálogo real (11-dic-2026):
 *   - Las variantes ocultas (`visible: false`, jean elastizado 56 y 58) llegan
 *     con stock null: sin saltearlas figurarían "en stock".
 *   - Los kits no traen su descuento en la API (ver withKitPrice).
 *   - Muchas fotos existen sólo en .webp (el .jpg da 403): van así.
 * ========================================================================= */

const { pickText, fetchAllProducts } = require('./tiendanube');

const TIENDA = 'https://blacksindumentaria.com.ar';
const VENDEDOR = 'Blacks Indumentaria';
const MARCA_PROPIA = 'Blacks';
const CATEGORIA_MERCH = 1623225;
const CATEGORIA_TIENDA = 21736015; // "Shop Online": raíz de las categorías minoristas
// No describen al producto (campañas, liquidación, temporada).
const CATEGORIAS_CAMPANIA = /liquidaci|invierno|verano|primavera|cyber|navidad|fiestas|dia del|día del|black friday|combos/i;
const MAX_FOTOS_EXTRA = 8;
const MIN_PRODUCTOS = 20; // menos que esto es una lectura fallida, no el catálogo
const TTL_MS = 30 * 60 * 1000;
const ESPERA_FRIO_MS = 25 * 1000;

const COLUMNAS = [
  'item_id', 'group_id', 'listing_has_variations', 'variant_dict',
  'title', 'description', 'url', 'brand', 'seller_name', 'seller_url',
  'image_url', 'additional_image_urls',
  'price', 'sale_price', 'availability',
  'condition', 'product_category', 'color', 'size', 'gender', 'gtin', 'mpn',
  'accepts_returns', 'return_deadline_in_days', 'return_policy',
  'is_eligible_search', 'is_ads_eligible',
  'target_countries', 'store_country',
];

/* ---------- Textos ---------- */

const ENTIDADES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', hellip: '…',
  deg: '°', ordm: 'º', ordf: 'ª', middot: '·', bull: '•', iexcl: '¡', iquest: '¿', reg: '®', trade: '™', times: '×',
  ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’', laquo: '«', raquo: '»', frac12: '½', sup2: '²',
  ntilde: 'ñ', Ntilde: 'Ñ', uuml: 'ü', Uuml: 'Ü',
  aacute: 'á', eacute: 'é', iacute: 'í', oacute: 'ó', uacute: 'ú',
  Aacute: 'Á', Eacute: 'É', Iacute: 'Í', Oacute: 'Ó', Uacute: 'Ú' };

function entidades(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z0-9]+);/gi, (todo, e) => {
    if (e[0] !== '#') return Object.hasOwn(ENTIDADES, e) ? ENTIDADES[e] : todo;
    const n = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : Number(e.slice(1));
    return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '';
  });
}

/** Descripción en HTML → texto corrido, en una línea y con cada ítem separado. */
function textoPlano(html, max = 5000) {
  const t = String(html || '')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|iframe)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/\s+/g, ' ')
    .replace(/<\/(p|li|h[1-6]|div|tr|ul|ol|table)>|<br\s*\/?>/gi, '\n')
    .replace(/<\/t[dh]>/gi, ' ')
    .replace(/<[^>]+>/g, '');
  const lineas = entidades(t).split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter((l) => /[\p{L}\p{N}]/u.test(l));
  const todo = lineas.map((l, i) => (i === lineas.length - 1 || /[.:;,!?…]$/.test(l) ? l : `${l}.`)).join(' ');
  if (todo.length <= max) return todo;
  const corte = todo.slice(0, max);
  return corte.slice(0, Math.max(corte.lastIndexOf(' '), max - 80)).trim();
}

const limpio = (t) => String(t || '').replace(/\s+/g, ' ').trim();

/* ---------- Datos de cada fila ---------- */

// Lo que se carga en "Marca" cuando no hay marca.
const SIN_MARCA = /^(gen[eé]ric[oa]|propia|importad[oa]|sin marca|blacks|-|)$/i;
const MARCAS = ['Pampero', 'Gurre', 'Ombu', 'Grafa 70', 'Rueda', 'Libus', 'Hawaianas', 'Flecha', 'Vaquero'];

function marca(raw) {
  const cargada = limpio(raw.brand);
  const base = SIN_MARCA.test(cargada) ? pickText(raw.name) : cargada;
  const conocida = MARCAS.find((m) => new RegExp(`(^|\\W)${m}(\\W|$)`, 'i').test(base));
  if (conocida) return conocida;
  return SIN_MARCA.test(cargada) ? MARCA_PROPIA : cargada;
}

/** Camino de categorías más profundo dentro de "Shop Online", sin campañas. */
function categoria(raw) {
  const porId = new Map((raw.categories || []).map((c) => [Number(c.id), c]));
  let mejor = [];
  for (const c of porId.values()) {
    const camino = [];
    const vistos = new Set();
    let x = c;
    while (x && !vistos.has(x.id)) {
      vistos.add(x.id);
      camino.unshift(x);
      x = porId.get(Number(x.parent));
    }
    if (Number(camino[0].id) !== CATEGORIA_TIENDA && Number(camino[0].parent) !== CATEGORIA_TIENDA) continue;
    const nombres = camino.filter((k) => Number(k.id) !== CATEGORIA_TIENDA).map((k) => limpio(pickText(k.name)))
      .filter((n) => n && !CATEGORIAS_CAMPANIA.test(n));
    if (nombres.length > mejor.length) mejor = nombres;
  }
  return mejor.join(' > ');
}

function gtinValido(codigo) {
  const c = String(codigo || '').trim();
  if (!/^(\d{8}|\d{12}|\d{13}|\d{14})$/.test(c) || /^0+$/.test(c)) return '';
  const d = [...c].map(Number);
  const control = d.pop();
  const suma = d.reverse().reduce((a, n, i) => a + n * (i % 2 ? 1 : 3), 0);
  return (10 - (suma % 10)) % 10 === control ? c : '';
}

function genero(raw, v) {
  const g = String(v.gender || '').toLowerCase();
  if (['male', 'female', 'unisex'].includes(g)) return g;
  const n = pickText(raw.name);
  if (/\b(dama|mujer|femenin[oa])\b/i.test(n)) return 'female';
  if (/\bhombre\b/i.test(n)) return 'male';
  return '';
}

const pesos = (n) => `${n.toFixed(2)} ARS`;
const url = (u) => new URL(String(u)).href.replace(/,/g, '%2C');

/**
 * Fotos de cada variante. Misma regla que la galería de la ficha (paso 4.3 de
 * templates/product.tpl): cada foto es del color cuya portada la precede. Si el
 * color no tiene portada asignada, van las fotos del producto.
 */
function fotosPorPortada(raw) {
  const imgs = [...(raw.images || [])].filter((i) => i && i.src).sort((a, b) => (a.position || 0) - (b.position || 0));
  const portadas = new Set((raw.variants || []).map((v) => v.image_id).filter(Boolean));
  const grupos = new Map();
  let actual = null;
  for (const i of imgs) {
    if (portadas.has(i.id)) { actual = i.id; grupos.set(actual, []); }
    if (actual !== null) grupos.get(actual).push(i.src);
  }
  const todas = imgs.map((i) => i.src);
  return (v) => (portadas.size > 1 && grupos.get(v.image_id))
    || (grupos.has(v.image_id) ? [...new Set([...grupos.get(v.image_id), ...todas])] : todas);
}

/** Filas de un producto normalizado ({ raw, price, promo_price }). [] = no entra. */
function filasDe(p) {
  const raw = p && p.raw;
  if (!raw || raw.published === false || (raw.visibility && raw.visibility !== 'visible')) return [];
  if ((raw.categories || []).some((c) => Number(c.id) === CATEGORIA_MERCH || Number(c.parent) === CATEGORIA_MERCH)) return [];
  const nombre = limpio(pickText(raw.name));
  const pagina = limpio(raw.canonical_url);
  if (!nombre || !/^https:\/\//.test(pagina)) return [];
  // Un kit sin el descuento leído saldría a un precio más caro que el de la ficha.
  if (raw.is_kit === true && p.kit_discount_pct == null && !(p.promo_price > 0)) return [];

  const hayStock = (v) => (v.stock === null || v.stock === undefined ? raw.has_stock !== false : Number(v.stock) > 0);
  const variantes = (raw.variants || []).filter((v) => v.visible !== false && Number(v.price) > 0);
  if (!variantes.some(hayStock)) return [];

  const atributos = (raw.attributes || []).map((a) => limpio(pickText(a)));
  const iColor = atributos.findIndex((a) => /color/i.test(a));
  const iTalle = atributos.findIndex((a) => /talle|talla|n[uú]mero/i.test(a));
  const peso = (i) => (i === iColor ? 0 : i === iTalle ? 2 : 1);
  const conVariantes = atributos.length > 0 && variantes.length > 1;
  const fotos = fotosPorPortada(raw);
  const descripcion = textoPlano(pickText(raw.description));
  const comun = {
    brand: marca(raw),
    seller_name: VENDEDOR,
    seller_url: TIENDA,
    condition: 'new',
    product_category: categoria(raw),
    accepts_returns: 'true',
    return_deadline_in_days: '30',
    return_policy: `${TIENDA}/politicas-y-funcionamiento/`,
    is_eligible_search: 'true',
    is_ads_eligible: 'true',
    target_countries: 'AR',
    store_country: 'AR',
  };

  const filas = [];
  const vistas = new Map();
  for (const v of variantes) {
    const valores = atributos.map((_, i) => limpio(pickText((v.values || [])[i])));
    const color = iColor >= 0 ? valores[iColor] : '';
    const talle = iTalle >= 0 ? valores[iTalle] : '';
    const lista = fotos(v);
    if (!lista.length) continue;
    // Siempre color → otros → talle, aunque en la tienda esté cargado al revés.
    const orden = atributos.map((_, i) => i).sort((a, b) => peso(a) - peso(b));
    const detalle = orden.map((i) => (valores[i] && i === iTalle ? `talle ${valores[i]}` : valores[i])).filter(Boolean).join(', ');
    const precio = Number(v.price);
    // En un kit la oferta no está en la variante: es la del producto.
    const oferta = raw.is_kit === true ? Number(p.promo_price) : Number(v.promotional_price);
    const opciones = {};
    orden.forEach((i) => { if (atributos[i] && valores[i]) opciones[atributos[i]] = valores[i]; });
    const fila = {
      ...comun,
      item_id: String(v.id),
      title: limpio(detalle ? `${nombre} — ${detalle}` : nombre).slice(0, 150),
      description: descripcion || `${nombre}${detalle ? ` (${detalle})` : ''}. Marca ${comun.brand}.`,
      url: conVariantes ? `${pagina}?variant=${v.id}` : pagina,
      image_url: url(lista[0]),
      additional_image_urls: lista.slice(1, 1 + MAX_FOTOS_EXTRA).map(url).join(','),
      price: pesos(precio),
      sale_price: oferta > 0 && oferta < precio ? pesos(oferta) : '',
      availability: hayStock(v) ? 'in_stock' : 'out_of_stock',
      color,
      size: talle,
      gender: genero(raw, v),
      gtin: gtinValido(v.barcode),
      mpn: limpio(v.mpn),
    };
    if (conVariantes && Object.keys(opciones).length) {
      fila.group_id = `P${raw.id}`;
      fila.listing_has_variations = 'true';
      fila.variant_dict = JSON.stringify(opciones);
      // Dos variantes con el mismo color y talle no se admiten: queda la que tiene stock.
      const antes = vistas.get(fila.variant_dict);
      if (antes !== undefined) {
        if (filas[antes].availability !== 'in_stock' && fila.availability === 'in_stock') filas[antes] = fila;
        continue;
      }
      vistas.set(fila.variant_dict, filas.length);
    }
    filas.push(fila);
  }
  return filas.some((f) => f.availability === 'in_stock') ? filas : [];
}

/* ---------- Archivo ---------- */

const celda = (x) => {
  const s = x === null || x === undefined ? '' : String(x);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

function armar(productos) {
  const filas = [];
  let cuantos = 0;
  for (const p of productos || []) {
    const f = filasDe(p);
    if (f.length) { cuantos += 1; filas.push(...f); }
  }
  const csv = [COLUMNAS.join(','), ...filas.map((f) => COLUMNAS.map((c) => celda(f[c])).join(','))].join('\r\n') + '\r\n';
  return { csv, filas, productos: cuantos };
}

/* ---------- De dónde salen los datos ---------- */

async function kitsGuardados(ids) {
  const pool = require('./db');
  const { rows } = await pool.query('SELECT id, promo_price FROM products_cache WHERE id = ANY($1::bigint[])', [ids]);
  return new Map(rows.map((r) => [Number(r.id), Number(r.promo_price)]));
}

async function deTiendanube() {
  const productos = await fetchAllProducts();
  const dudosos = productos.filter((p) => p.raw.is_kit === true && p.kit_discount_pct == null);
  if (dudosos.length) {
    const antes = await kitsGuardados(dudosos.map((p) => p.id)).catch(() => new Map());
    for (const p of dudosos) if (antes.get(Number(p.id)) > 0) p.promo_price = antes.get(Number(p.id));
  }
  return productos;
}

async function deLaBase() {
  const pool = require('./db');
  const { rows } = await pool.query('SELECT price, promo_price, raw FROM products_cache WHERE COALESCE(published, true) = true AND price > 0');
  return rows.map((r) => ({ ...r, promo_price: Number(r.promo_price) || null, raw: typeof r.raw === 'string' ? JSON.parse(r.raw) : r.raw }));
}

/**
 * Guarda el último archivo bueno. `vivo` y `respaldo` devuelven productos
 * normalizados; se pasan por parámetro para poder probarlo sin red ni base.
 */
function crear({ vivo = deTiendanube, respaldo = deLaBase, ttl = TTL_MS, espera = ESPERA_FRIO_MS, minimo = MIN_PRODUCTOS } = {}) {
  let guardado = null;
  let enCurso = null;

  const revisar = (productos, origen) => {
    const r = armar(productos);
    if (r.productos < minimo) throw new Error(`sólo ${r.productos} productos desde ${origen}`);
    return { csv: r.csv, productos: r.productos, filas: r.filas.length, origen, at: Date.now() };
  };
  const refrescar = () => {
    if (!enCurso) {
      enCurso = vivo().then((p) => { guardado = revisar(p, 'tiendanube'); return guardado; })
        .finally(() => { enCurso = null; });
      enCurso.catch((e) => console.error('[feed-chatgpt]', e.message));
    }
    return enCurso;
  };

  return async function obtener() {
    if (guardado) {
      if (Date.now() - guardado.at > ttl) refrescar(); // contesta ya y renueva por detrás
      // Con más de un día sin poder renovar, el precio ya no es confiable.
      if (Date.now() - guardado.at < 24 * 60 * 60 * 1000) return guardado;
    }
    let reloj;
    try {
      return await Promise.race([
        refrescar(),
        new Promise((_, no) => { reloj = setTimeout(() => no(new Error('Tiendanube tardó demasiado')), espera); }),
      ]);
    } catch (e) {
      console.warn('[feed-chatgpt] uso products_cache:', e.message);
      return revisar(await respaldo(), 'products_cache'); // no se guarda: la próxima vuelve a probar en vivo
    } finally {
      clearTimeout(reloj);
    }
  };
}

module.exports = { obtener: crear(), crear, armar, filasDe, textoPlano, gtinValido, marca, COLUMNAS };

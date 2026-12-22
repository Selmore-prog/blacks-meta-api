/* =========================================================================
 * ENVÍO FLEX: HORARIOS DE CORTE Y DÍAS SIN ENVÍO (dic-2026)
 *
 * Pedido del dueño (22-dic): la logística que lleva los Flex de la tienda es la
 * misma que lleva los de Mercado Libre. La semana de Navidad el corte pasó a
 * las 11 y el 24 y 25 no hay envíos, y la tienda seguía prometiendo "Llega hoy"
 * hasta las 13.
 *
 * QUIÉN DECIDE LA FECHA EN LA TIENDA
 * "Envío Flex Rápido" son envíos personalizados de Tiendanube (uno por zona, y
 * otro por zona para el envío gratis). La fecha la calcula Tiendanube con el
 * corte de cada uno (medido con los pedidos: 13 h de lunes a viernes; saltea
 * fines de semana y feriados nacionales; la zona de La Plata/Pilar no tiene
 * corte y promete "hoy" a cualquier hora). No hay API para cambiarlos.
 * Lo de acá CORRIGE esa fecha donde la ve el cliente: ficha, carrito
 * (snipplets/shipping/flex-corte.tpl del tema), checkout (backend/checkout-app),
 * asistente IA y WhatsApp. SÓLO LA ATRASA, NUNCA LA ADELANTA: si Tiendanube dice
 * el lunes (feriado, producto a pedido), queda el lunes.
 *
 * QUÉ RECIBE CADA UNO
 * Toda la cuenta de calendario se hace acá. `publico()` devuelve una lista con
 * los días en que sale Flex y su hora de corte:
 *   { activo, salidas: { "2026-12-22": "11:00", "2026-12-28": "13:00", … }, desde, hasta }
 * La regla del otro lado es una sola: la entrega es el primer día de la lista
 * que no sea anterior al de Tiendanube y cuyo corte no haya pasado.
 *
 * QUÉ SE GUARDA (app_settings, clave `envio_flex`)
 *   activo, desde, hasta (horas de entrega)
 *   semana: { "1": "13:00", … "7": null }     1 = lunes … 7 = domingo; null = no sale
 *   fechas: [{ fecha, corte, nota }]           corte null = ese día no hay envíos
 * ========================================================================= */

const pool = require('./db');
const { setSetting } = require('./settings');

const SETTING_KEY = 'envio_flex';
const DIAS_PUBLICOS = 60;      // hasta dónde llega la lista que lee la tienda
const MAX_FECHAS = 60;
const NOMBRES = ['', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado', 'domingo'];

// Feriados nacionales de fecha fija: no sale Flex, salvo que el dueño cargue esa
// fecha con un corte. Los que se mudan (Güemes, San Martín…) ya los saltea
// Tiendanube, y acá la fecha de Tiendanube nunca se adelanta.
const FERIADOS = {
  '01-01': 'Año Nuevo', '03-24': 'Día de la Memoria', '04-02': 'Malvinas', '05-01': 'Día del Trabajador',
  '05-25': 'Revolución de Mayo', '06-20': 'Día de la Bandera', '07-09': 'Independencia',
  '12-08': 'Inmaculada Concepción', '12-25': 'Navidad',
};

// Lo que rige mientras nadie guardó nada desde el panel.
const DE_FABRICA = {
  activo: true,
  desde: 15,
  hasta: 21,
  semana: { 1: '13:00', 2: '13:00', 3: '13:00', 4: '13:00', 5: '13:00', 6: null, 7: null },
  fechas: [
    { fecha: '2026-12-22', corte: '11:00', nota: 'Semana de Navidad' },
    { fecha: '2026-12-23', corte: '11:00', nota: 'Semana de Navidad' },
    { fecha: '2026-12-24', corte: null, nota: 'Nochebuena' },
    { fecha: '2026-12-25', corte: null, nota: 'Navidad' },
  ],
};

/* ---------- fechas (hora argentina, UTC-3 fijo: no hay horario de verano) ---------- */

/** { fecha: "2026-12-22", hora: "10:41" } en Argentina. */
function ahoraAR(ms = Date.now()) {
  const iso = new Date(ms - 3 * 3600 * 1000).toISOString();
  return { fecha: iso.slice(0, 10), hora: iso.slice(11, 16) };
}
const aUTC = (fecha) => new Date(`${fecha}T12:00:00Z`);
const sumarDias = (fecha, n) => new Date(aUTC(fecha).getTime() + n * 86400000).toISOString().slice(0, 10);
const diaSemana = (fecha) => aUTC(fecha).getUTCDay() || 7;   // 1 = lunes … 7 = domingo

const esFecha = (f) => /^\d{4}-\d{2}-\d{2}$/.test(String(f || ''))
  && !Number.isNaN(aUTC(f).getTime()) && aUTC(f).toISOString().slice(0, 10) === f;

/** "11", "11:00", "9:30" → "11:00", "11:00", "09:30". Lo que no es una hora → null. */
function normalizarHora(v) {
  const m = /^\s*(\d{1,2})(?::(\d{2}))?\s*$/.exec(String(v == null ? '' : v));
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2] || 0);
  return h > 23 || min > 59 ? null : `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
}

/* ---------- la configuración ---------- */

function normalizar(c) {
  const cfg = c && typeof c === 'object' ? c : {};
  const guardada = cfg.semana && typeof cfg.semana === 'object' ? cfg.semana : {};
  const semana = {};
  for (let d = 1; d <= 7; d++) {
    semana[d] = d in guardada ? normalizarHora(guardada[d]) : DE_FABRICA.semana[d];
  }
  const vistas = new Map();
  (Array.isArray(cfg.fechas) ? cfg.fechas : []).forEach((f) => {
    if (!f || !esFecha(f.fecha)) return;
    vistas.set(f.fecha, { fecha: f.fecha, corte: normalizarHora(f.corte), nota: String(f.nota || '').trim().slice(0, 60) });
  });
  const hora = (v, porDefecto) => (Number.isInteger(Number(v)) && v !== null && v !== '' && v >= 0 && v <= 24 ? Number(v) : porDefecto);
  return {
    activo: cfg.activo !== false,
    desde: hora(cfg.desde, DE_FABRICA.desde),
    hasta: hora(cfg.hasta, DE_FABRICA.hasta),
    semana,
    fechas: [...vistas.values()].sort((a, b) => a.fecha.localeCompare(b.fecha)).slice(0, MAX_FECHAS),
  };
}

/** Qué pasa con Flex ese día: { corte: "11:00" | null, motivo }. */
function delDia(cfg, fecha) {
  const especial = cfg.fechas.find((f) => f.fecha === fecha);
  if (especial) return { corte: especial.corte, motivo: especial.nota || 'Fecha especial', especial: true };
  const feriado = FERIADOS[fecha.slice(5)];
  if (feriado) return { corte: null, motivo: feriado, feriado: true };
  const corte = cfg.semana[diaSemana(fecha)];
  return { corte, motivo: corte ? '' : `Los ${NOMBRES[diaSemana(fecha)].replace(/([^s])$/, '$1s')} no sale` };
}

/** { "2026-12-22": "11:00", … }: sólo los días en que sale, desde hoy. */
function salidas(cfg, hoy, dias = DIAS_PUBLICOS) {
  const r = {};
  for (let i = 0; i < dias; i++) {
    const f = sumarDias(hoy, i);
    const { corte } = delDia(cfg, f);
    if (corte) r[f] = corte;
  }
  return r;
}

/**
 * El día de entrega de una compra hecha en ese momento, o '' si no se sabe.
 * `plataforma`: la fecha que dio Tiendanube; nunca se devuelve una anterior.
 * Es la misma cuenta que hacen el tema, el checkout, el cotizador y el Worker.
 */
function entrega(lista, { fecha, hora }, plataforma = '') {
  return Object.keys(lista || {}).sort()
    .find((f) => f >= fecha && f >= plataforma && !(f === fecha && hora >= lista[f])) || '';
}

/* ---------- lectura y guardado ---------- */

// Si la base no contesta vale lo último que se leyó, no lo de fábrica: si no, un
// corte de la base cambiaría los horarios de la tienda sin que nadie los toque.
const CACHE_MS = 30 * 1000;
const cache = { at: 0, cfg: null, guardado: false };

async function leer({ force = false } = {}) {
  if (!force && cache.cfg && Date.now() - cache.at < CACHE_MS) return cache.cfg;
  try {
    const { rows } = await pool.query('SELECT value FROM app_settings WHERE key = $1', [SETTING_KEY]);
    const v = rows[0] ? rows[0].value : null;
    cache.cfg = normalizar(v ? (typeof v === 'string' ? JSON.parse(v) : v) : DE_FABRICA);
    cache.guardado = Boolean(v);
  } catch (e) {
    console.error('[envio-flex] leer:', e.message);
    if (!cache.cfg) cache.cfg = normalizar(DE_FABRICA);
  }
  cache.at = Date.now();
  return cache.cfg;
}

const aPublico = (cfg, momento) => ({
  activo: cfg.activo,
  salidas: cfg.activo ? salidas(cfg, momento.fecha) : {},
  desde: cfg.desde,
  hasta: cfg.hasta,
});

async function publico() {
  return aPublico(await leer(), ahoraAR());
}

const paraPanel = (cfg, momento) => ({
  config: cfg,
  guardado: cache.guardado,
  ahora: momento,
  feriados: FERIADOS,
  // Las próximas dos semanas, para ver el resultado antes y después de guardar.
  dias: Array.from({ length: 14 }, (_, i) => {
    const fecha = sumarDias(momento.fecha, i);
    return { fecha, dia: NOMBRES[diaSemana(fecha)], ...delDia(cfg, fecha) };
  }),
  entregaAhora: entrega(salidas(cfg, momento.fecha), momento),
});

async function panel() {
  return paraPanel(await leer({ force: true }), ahoraAR());
}

const error400 = (msg) => Object.assign(new Error(msg), { status: 400 });

/** Lo que se puede guardar, o un error que diga qué está mal. */
function validar(entrada, hoy) {
  const e = entrada && typeof entrada === 'object' ? entrada : {};
  for (let d = 1; d <= 7; d++) {
    const v = e.semana ? e.semana[d] : null;
    if (v && !normalizarHora(v)) throw error400(`El corte del ${NOMBRES[d]} no es una hora válida.`);
  }
  (Array.isArray(e.fechas) ? e.fechas : []).forEach((f) => {
    if (!f || !esFecha(f.fecha)) throw error400('Hay una fecha especial sin el día.');
    if (f.corte && !normalizarHora(f.corte)) throw error400(`El corte del ${f.fecha.slice(8)}/${f.fecha.slice(5, 7)} no es una hora válida.`);
  });
  const cfg = normalizar(e);
  if (cfg.activo && !Object.values(cfg.semana).some(Boolean)) throw error400('Dejá al menos un día de la semana con envíos Flex.');
  if (cfg.desde >= cfg.hasta) throw error400('El horario de entrega tiene que terminar después de empezar.');
  // Las que ya pasaron no hacen falta.
  cfg.fechas = cfg.fechas.filter((f) => f.fecha >= hoy);
  return cfg;
}

async function guardar(entrada) {
  const momento = ahoraAR();
  const cfg = validar(entrada, momento.fecha);
  await setSetting(SETTING_KEY, JSON.stringify(cfg));
  Object.assign(cache, { at: Date.now(), cfg, guardado: true });
  return paraPanel(cfg, momento);
}

module.exports = {
  publico, panel, guardar,
  // Para las pruebas.
  DE_FABRICA, ahoraAR, normalizar, normalizarHora, delDia, salidas, entrega, validar, aPublico,
};

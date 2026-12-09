/* =========================================================================
 * VENTAS REALES → GOOGLE ADS (conversiones offline con el gclid del pedido)
 *
 * POR QUÉ (9-dic-2026): entre el 13-nov y el 7-dic Google Ads registró UNA sola
 * compra, y en ese lapso la tienda tuvo 4 pedidos pagos que entraron por un
 * anuncio de Google (3 de "Shopping | Cargos", con el gad_campaignid en la URL).
 * Las acciones de Tiendanube ("Website purchases" y "Backend purchases") no las
 * vieron. Una campaña de Performance Max que puja por conversiones aprende de
 * lo que Google ve: si no ve las ventas, gasta a ciegas.
 *
 * QUÉ HACE: toma los pedidos PAGOS de orders_cache cuya visita trae gclid,
 * gbraid o wbraid y los manda a la acción "Ventas Tiendanube verificadas (motor)"
 * (UPLOAD_CLICKS) con su valor real y el número de pedido como transactionId
 * (Google no cuenta dos veces el mismo). Va por la Data Manager API (la vía vieja
 * de Google Ads, UploadClickConversions, ya no acepta integraciones nuevas: ver
 * src/googleAds.js). La Data Manager API es asíncrona: cada corrida primero lee
 * el resultado de los envíos anteriores (requestStatus) y después manda lo nuevo.
 * La tabla google_conversiones guarda en qué quedó cada pedido.
 *
 * La acción es SECUNDARIA a propósito: así no cambia lo que cuentan como
 * conversión las campañas que usan los objetivos de la cuenta (las de Rodri).
 * La PMax minorista puja por ella a través de un objetivo personalizado de
 * campaña (asignarObjetivoPmax), que se asigna cuando ya hay ventas subidas.
 *
 * Corre todos los días después del sync de pedidos (cron.yml → /api/cron/google-conversiones).
 * A mano: node scripts/google-conversiones.js [--dias 90] [--validar] [--estado]
 * ========================================================================= */

const pool = require('./db');
const ads = require('./googleAds');

const NOMBRE_ACCION = 'Ventas Tiendanube verificadas (motor)';
const NOMBRE_OBJETIVO = 'Ventas verificadas (motor)';
const PMAX_MINORISTA = '24335397349';
const MAX_INTENTOS = 5;

let tablaLista = false;
async function asegurarTabla() {
  if (tablaLista) return;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS google_conversiones (
      order_id       TEXT PRIMARY KEY,
      click_tipo     TEXT NOT NULL,          -- gclid | gbraid | wbraid
      click_id       TEXT NOT NULL,
      valor          NUMERIC,
      convertido_at  TIMESTAMPTZ,
      estado         TEXT NOT NULL,          -- enviada | subida | reintentar | rechazada
      request_id     TEXT,                   -- envío de la Data Manager API
      indice         INT,                    -- posición del pedido dentro de ese envío
      error          TEXT,
      intentos       INT NOT NULL DEFAULT 0,
      enviado_at     TIMESTAMPTZ,
      actualizado_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )`);
  tablaLista = true;
}

const rn = (tipo, id) => `customers/${require('./config').googleAds.customerId}/${tipo}/${id}`;

/** Busca la acción de conversión del motor; si no existe la crea (secundaria). */
async function asegurarAccion({ crear = true } = {}) {
  const filas = await ads.gaql(`
    SELECT conversion_action.resource_name, conversion_action.id, conversion_action.status
    FROM conversion_action
    WHERE conversion_action.name = '${NOMBRE_ACCION}' AND conversion_action.status != 'REMOVED'`);
  if (filas.length) return { rn: filas[0].conversionAction.resourceName, id: String(filas[0].conversionAction.id) };
  if (!crear) return null;
  const r = await ads.mutate([{
    conversionActionOperation: {
      create: {
        name: NOMBRE_ACCION,
        type: 'UPLOAD_CLICKS',
        category: 'PURCHASE',
        status: 'ENABLED',
        primaryForGoal: false,
        countingType: 'MANY_PER_CLICK',
        clickThroughLookbackWindowDays: 90,
        valueSettings: { defaultValue: 0, defaultCurrencyCode: 'ARS', alwaysUseDefaultValue: false },
      },
    },
  }]);
  const res = r[0].conversionActionResult.resourceName;
  return { rn: res, id: res.split('/').pop() };
}

/* Tiendanube guarda la URL de entrada cortada en 255 caracteres. Google pega el gclid
   al final, así que en las fichas con nombre largo queda trunco (Google lo rechaza
   como INVALID_GCLID). El último parámetro de una URL de 255 no es confiable. */
const LARGO_TIENDANUBE = 255;

/** Saca el identificador de clic de Google de la URL de entrada (gclid manda sobre gbraid/wbraid). */
function clickDe(landing) {
  const completos = new Map();
  for (const url of String(landing || '').split(/\s+/).filter(Boolean)) {
    const params = [...url.matchAll(/[?&](gclid|gbraid|wbraid)=([^&#]*)/g)];
    params.forEach((m, i) => {
      const ultimo = i === params.length - 1 && url.endsWith(m[0]);
      if (ultimo && url.length >= LARGO_TIENDANUBE) return;
      if (m[2] && !completos.has(m[1])) completos.set(m[1], decodeURIComponent(m[2]));
    });
  }
  for (const tipo of ['gclid', 'gbraid', 'wbraid']) {
    if (completos.has(tipo)) return { tipo, id: completos.get(tipo) };
  }
  return null;
}

/** Fecha RFC 3339 en hora argentina ("2026-11-26T06:38:10-03:00"). */
function fechaGoogle(d) {
  const ar = new Date(new Date(d).getTime() - 3 * 3600 * 1000);
  return `${ar.toISOString().slice(0, 19)}-03:00`;
}

/* Motivos de la Data Manager API (PROCESSING_ERROR_REASON_…). "Ya estaba" cuenta como
   subido; "reintentar" es lo que se arregla solo con el tiempo; el resto es definitivo. */
const YA_ESTABA = /DUPLICATE_TRANSACTION_ID/;
const REINTENTAR = /TOO_RECENTLY_CREATED|INTERNAL|UNKNOWN|TRY_AGAIN|RATE/;

/** Lee el resultado de los envíos que quedaron esperando y actualiza cada pedido. */
async function revisarEnvios() {
  const { rows } = await pool.query(`
    SELECT request_id, min(enviado_at) AS enviado_at, count(*)::int AS pedidos
      FROM google_conversiones WHERE estado = 'enviada' AND request_id IS NOT NULL
     GROUP BY request_id`);
  const resumen = [];
  for (const envio of rows) {
    let st;
    try { st = await ads.requestStatus(envio.request_id); } catch (e) { resumen.push({ envio: envio.request_id, error: e.message }); continue; }
    const dest = (st.requestStatusPerDestination || [])[0] || {};
    const estadoEnvio = dest.requestStatus || 'REQUEST_STATUS_UNKNOWN';
    const horas = (Date.now() - new Date(envio.enviado_at).getTime()) / 36e5;
    if (estadoEnvio === 'PROCESSING' || (estadoEnvio === 'REQUEST_STATUS_UNKNOWN' && horas < 48)) {
      resumen.push({ envio: envio.request_id, estado: estadoEnvio, pedidos: envio.pedidos });
      continue;
    }
    const errorPorIndice = new Map();
    for (const c of (((dest.errorInfo || {}).errorCounts) || [])) {
      for (const i of (c.recordIndices || [])) errorPorIndice.set(Number(i), c.reason || 'ERROR');
    }
    const pedidos = await pool.query('SELECT order_id, indice, intentos FROM google_conversiones WHERE request_id = $1', [envio.request_id]);
    const cuenta = { subidas: 0, reintentar: 0, rechazadas: 0 };
    for (const p of pedidos.rows) {
      let error = errorPorIndice.get(p.indice) || null;
      // Un envío FALLIDO sin detalle por pedido: se reintenta entero.
      if (!error && (estadoEnvio === 'FAILED' || estadoEnvio === 'REQUEST_STATUS_UNKNOWN')) error = estadoEnvio;
      let estado = 'subida';
      if (error && !YA_ESTABA.test(error)) estado = REINTENTAR.test(error) && p.intentos < MAX_INTENTOS ? 'reintentar' : (error === estadoEnvio && p.intentos < MAX_INTENTOS ? 'reintentar' : 'rechazada');
      cuenta[{ subida: 'subidas', reintentar: 'reintentar', rechazada: 'rechazadas' }[estado]]++;
      await pool.query('UPDATE google_conversiones SET estado = $2, error = $3, actualizado_at = now() WHERE order_id = $1', [p.order_id, estado, error]);
    }
    resumen.push({ envio: envio.request_id, estado: estadoEnvio, ...cuenta });
  }
  return resumen;
}

async function subirVentas({ dias = 90, validar = false } = {}) {
  if (!ads.isEnabled()) return { ok: false, motivo: 'Google Ads no está configurado en este entorno' };
  await asegurarTabla();
  const accion = await asegurarAccion({ crear: !validar });
  if (!accion) return { ok: false, motivo: `No existe la acción "${NOMBRE_ACCION}" (se crea en la primera corrida real)` };

  const revisados = validar ? [] : await revisarEnvios();

  const { rows } = await pool.query(`
    SELECT o.id::text AS order_id, o.total, COALESCE(o.paid_at, o.created_at) AS cuando,
           COALESCE(o.raw->'customer_visit'->>'landing_page', '') || ' ' || COALESCE(o.landing_url, '') AS landing,
           g.estado AS estado_previo, g.click_id AS click_previo
      FROM orders_cache o
      LEFT JOIN google_conversiones g ON g.order_id = o.id::text
     WHERE o.payment_status = 'paid' AND o.status <> 'cancelled'
       AND o.created_at >= now() - ($1::int * interval '1 day')
       AND (g.order_id IS NULL OR g.estado = 'reintentar'
            OR (g.estado = 'rechazada' AND g.error LIKE '%INVALID_GCLID%'))
     ORDER BY o.created_at
     LIMIT 2000`, [dias]);

  // Un clic rechazado por inválido sólo se vuelve a mandar con otro identificador.
  const pendientes = rows.map((r) => ({ ...r, click: clickDe(r.landing) }))
    .filter((r) => r.click && !(r.estado_previo === 'rechazada' && r.click.id === r.click_previo));
  const base = { ok: true, validar, accion: accion.id, revisados };
  if (!pendientes.length) return { ...base, enviadas: 0 };

  const events = pendientes.map((p) => ({
    adIdentifiers: { [p.click.tipo]: p.click.id },
    eventTimestamp: fechaGoogle(p.cuando),
    eventSource: 'WEB',
    transactionId: p.order_id,
    conversionValue: Math.round((Number(p.total) || 0) * 100) / 100,
    currency: 'ARS',
  }));

  const resp = await ads.ingestEvents({ conversionActionId: accion.id, events, validateOnly: validar });
  if (validar) return { ...base, enviadas: pendientes.length, nota: 'Google validó el envío (no se subió nada).', avisos: resp.fieldWarnings || [] };

  for (const [i, p] of pendientes.entries()) {
    await pool.query(`
      INSERT INTO google_conversiones (order_id, click_tipo, click_id, valor, convertido_at, estado, request_id, indice, intentos, enviado_at, actualizado_at)
      VALUES ($1, $2, $3, $4, $5, 'enviada', $6, $7, 1, now(), now())
      ON CONFLICT (order_id) DO UPDATE SET estado = 'enviada', request_id = EXCLUDED.request_id, indice = EXCLUDED.indice,
        error = NULL, intentos = google_conversiones.intentos + 1, enviado_at = now(), actualizado_at = now()`,
    [p.order_id, p.click.tipo, p.click.id, p.total, p.cuando, resp.requestId, i]);
  }
  return {
    ...base, enviadas: pendientes.length, requestId: resp.requestId, avisos: resp.fieldWarnings || [],
    valor: Math.round(pendientes.reduce((a, p) => a + Number(p.total || 0), 0)),
  };
}

/**
 * Hace que la PMax minorista puje por las ventas verificadas (y sólo por ellas)
 * con un objetivo personalizado a nivel de campaña. No toca los objetivos de la
 * cuenta, que son los que usan las demás campañas.
 */
async function asignarObjetivoPmax({ validar = false } = {}) {
  const accion = await asegurarAccion({ crear: false });
  if (!accion) throw new Error(`Falta la acción "${NOMBRE_ACCION}": corré primero la subida de ventas.`);
  const existentes = await ads.gaql(`SELECT custom_conversion_goal.resource_name, custom_conversion_goal.name, custom_conversion_goal.status FROM custom_conversion_goal`);
  const objetivo = (existentes.find((r) => r.customConversionGoal.name === NOMBRE_OBJETIVO && r.customConversionGoal.status !== 'REMOVED') || {}).customConversionGoal;
  let objetivoRn = objetivo && objetivo.resourceName;
  const crearObjetivo = { customConversionGoalOperation: { create: { name: NOMBRE_OBJETIVO, conversionActions: [accion.rn], status: 'ENABLED' } } };
  if (!objetivoRn) {
    if (validar) {
      await ads.mutate([crearObjetivo], { validateOnly: true });
      return { ok: true, validar, nota: 'El objetivo se puede crear; la asignación a la campaña se valida al crearlo.' };
    }
    objetivoRn = (await ads.mutate([crearObjetivo]))[0].customConversionGoalResult.resourceName;
  }
  await ads.mutate([{
    conversionGoalCampaignConfigOperation: {
      update: { resourceName: rn('conversionGoalCampaignConfigs', PMAX_MINORISTA), goalConfigLevel: 'CAMPAIGN', customConversionGoal: objetivoRn },
      updateMask: 'goal_config_level,custom_conversion_goal',
    },
  }], { validateOnly: validar });
  return { ok: true, validar, objetivo: objetivoRn, campana: PMAX_MINORISTA };
}

/** Resumen de lo subido, para el panel o la consola. */
async function estado() {
  await asegurarTabla();
  const { rows } = await pool.query(`
    SELECT estado, count(*)::int AS pedidos, COALESCE(sum(valor), 0)::float AS valor, max(actualizado_at) AS ultima
      FROM google_conversiones GROUP BY estado ORDER BY estado`);
  const errores = await pool.query(`SELECT order_id, error, intentos FROM google_conversiones WHERE error IS NOT NULL ORDER BY actualizado_at DESC LIMIT 20`);
  return { porEstado: rows, ultimosErrores: errores.rows };
}

module.exports = { subirVentas, revisarEnvios, asignarObjetivoPmax, estado, clickDe, fechaGoogle, NOMBRE_ACCION };

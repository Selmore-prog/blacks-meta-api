#!/usr/bin/env node
/* =========================================================================
 * CAMPAÑA DEL FINDE LARGO DE VERANO (sábado 5 al martes 8 de diciembre de 2026)
 *
 * POR QUÉ EXISTE (pedido de Sebastián, 3-dic-2026)
 * "Hacer algo parecido a Black Friday, que tuvo buena conversión, para el
 * verano". Después del Black las ventas se cortaron (0 el 1 y el 2-dic) y la
 * campaña de Primavera no vende desde el 26-nov. El 7-dic es día no laborable
 * con fines turísticos y el 8 feriado: cuatro días seguidos, como el Black.
 *
 * Copia de setup-black-friday.js SIN teaser. En el Black (25 al 30-nov) la
 * imagen del jean con precio hizo 6 de las 8 compras de Meta con $39.114 de
 * gasto; "2 jeans" gastó $11.129 sin vender y el video $2.301 sin vender: no
 * se repiten. Va: jean, alpargatas (producto de verano), carrusel y "Último día".
 *
 * CÓMO ESTÁ ARMADA (igual que Black Friday y Cyber Blacks)
 *  · CAMPAÑA APARTE, presupuesto por conjunto (ABO), sin tocar el 02.
 *  · Conjunto Ofertas (con precio) del inicio al fin + conjunto Último día.
 *  · OPTIMIZA COMPRA con el píxel, SIN EXCLUSIONES, edad 25-64, zona del 02,
 *    Instagram completo + Reels de Facebook.
 *  · Los anuncios con precio NO pueden salir antes de que la tienda cobre el
 *    precio de oferta: la tienda arranca sola el viernes 4 a las 23:30
 *    (revision-finde-largo/aplicar.cjs en ~/tiendanube-tpl) y los anuncios el
 *    sábado 5 a las 00:00.
 *
 *   node scripts/setup-finde-largo.js                 → vista previa y estado
 *   node scripts/setup-finde-largo.js --aplicar       → crea campaña y conjuntos EN PAUSA
 *   node scripts/setup-finde-largo.js --programar     → deja PROGRAMADO (Meta no entrega antes
 *        de start_time): ofertas desde --inicio y "Último día" desde el martes 8.
 *   node scripts/setup-finde-largo.js --activar       → prende las ofertas ya
 *   node scripts/setup-finde-largo.js --ultimo-dia    → prende también el "Último día" ya
 *   node scripts/setup-finde-largo.js --terminar      → pausa todo
 *   node scripts/setup-finde-largo.js --volver-primavera → Primavera 26 vuelve a $12.400/día
 *        (el 4-dic se bajó a $6.000 mientras dura el finde largo: en la semana anterior gastó
 *        $87.306 sin ventas). Correrlo el miércoles 9.
 *   ... --presupuesto 15000 · --presupuesto-ultimo-dia 5000
 *   ... --inicio 2026-12-05T00:00:00-0300 · --fin 2026-12-08T23:59:00-0300
 *
 * Los anuncios los sube scripts/subir-anuncios.js (EN PAUSA, así Meta los
 * revisa antes y al prenderlos salen sin esperar):
 *   node scripts/subir-anuncios.js anuncios/2026-12/finde-largo/subir-ofertas.json --aplicar --en-pausa
 *   node scripts/subir-anuncios.js anuncios/2026-12/finde-largo/subir-ultimo-dia.json --aplicar --en-pausa
 * ========================================================================= */

require('dotenv').config();

const GRAPH = 'https://graph.facebook.com';
const API = process.env.META_API_VERSION || 'v21.0';
const TOKEN = process.env.META_ADS_ACCESS_TOKEN;

const CUENTA = 'act_3195782590470274';
const PIXEL = '5254594451333358';
const CONJUNTO_02 = '120250779709150783'; // de ahí salen la zona y la atribución

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > -1 ? process.argv[i + 1] : d; };
const PRESUPUESTO = Number(arg('presupuesto', 15000));
const INICIO = arg('inicio', '2026-12-05T00:00:00-0300');
const FIN = arg('fin', '2026-12-08T23:59:00-0300');

const INICIO_ULTIMO = arg('inicio-ultimo-dia', '2026-12-08T00:00:00-0300');
const PRESUPUESTO_ULTIMO = Number(arg('presupuesto-ultimo-dia', 5000));

const CAMPANA = 'Motor | Finde largo verano | Web';
const CONJ_ULTIMO = 'Finde largo · Último día · Todos 25-64';
const CONJ_OFERTAS = 'Finde largo · Ofertas · Todos 25-64 · Compra';
const ANUNCIO_ULTIMO_DIA = 'FL7 · Jean · Último día';
const CARPETA = 'anuncios/2026-12/finde-largo';

async function fbGet(p) {
  const res = await fetch(`${GRAPH}/${API}/${p}${p.includes('?') ? '&' : '?'}access_token=${TOKEN}`);
  const d = await res.json();
  if (d.error) throw new Error(d.error.error_user_msg || d.error.message);
  return d;
}

async function fbPost(p, campos) {
  const body = new URLSearchParams();
  for (const [k, v] of Object.entries(campos)) body.append(k, typeof v === 'object' ? JSON.stringify(v) : String(v));
  body.append('access_token', TOKEN);
  const res = await fetch(`${GRAPH}/${API}/${p}`, { method: 'POST', body });
  const d = await res.json();
  if (d.error) throw new Error(`${d.error.error_user_title ? d.error.error_user_title + ': ' : ''}${d.error.error_user_msg || d.error.message} [${d.error.code}/${d.error.error_subcode || ''}]`);
  return d;
}

const TODOS = encodeURIComponent(JSON.stringify(['ACTIVE', 'PAUSED', 'PENDING_REVIEW', 'IN_PROCESS', 'WITH_ISSUES', 'DISAPPROVED', 'CAMPAIGN_PAUSED', 'ADSET_PAUSED']));
async function buscar(edge, nombre) {
  const d = await fbGet(`${edge}?fields=id,name,effective_status,status&limit=200&effective_status=${TODOS}`);
  return (d.data || []).find((x) => x.name === nombre);
}
async function anuncios(conjuntoId) {
  const d = await fbGet(`${conjuntoId}/ads?fields=id,name,status,effective_status&limit=50&effective_status=${TODOS}`);
  return d.data || [];
}
const pesos = (n) => `$${Number(n).toLocaleString('es-AR')}`;

const PRIMAVERA = '120250570335540783';
const PRIMAVERA_PRESUPUESTO = 12400;

(async () => {
  if (process.argv.includes('--volver-primavera')) {
    await fbPost(PRIMAVERA, { daily_budget: PRIMAVERA_PRESUPUESTO * 100 });
    const d = await fbGet(`${PRIMAVERA}?fields=name,daily_budget`);
    console.log(`✓ ${d.name}: ${pesos(Number(d.daily_budget) / 100)}/día`);
    return;
  }
  const flags = ['aplicar', 'activar', 'ultimo-dia', 'terminar', 'programar'].filter((f) => process.argv.includes(`--${f}`));
  const crear = flags.length > 0 && !flags.includes('terminar');

  const base = await fbGet(`${CONJUNTO_02}?fields=targeting,attribution_spec`);
  const targeting = {
    geo_locations: base.targeting.geo_locations,
    age_min: 25,
    age_max: 64,
    targeting_automation: { advantage_audience: 0 },
    publisher_platforms: ['instagram', 'facebook'],
    instagram_positions: ['stream', 'story', 'explore', 'reels', 'profile_feed'],
    facebook_positions: ['facebook_reels'],
  };

  console.log(`\n${CAMPANA}`);
  console.log(`  ${CONJ_OFERTAS}: ${pesos(PRESUPUESTO)}/día, ${INICIO} → ${FIN}`);
  console.log(`  ${CONJ_ULTIMO}: ${pesos(PRESUPUESTO_ULTIMO)}/día, ${INICIO_ULTIMO} → ${FIN}`);
  console.log(`  optimiza compra · edad 25-64 · sin exclusiones · Instagram + Reels de Facebook`);

  let campana = await buscar(`${CUENTA}/campaigns`, CAMPANA);
  if (!campana && !crear) {
    console.log('\nTodavía no existe. Corré con --aplicar para crearla EN PAUSA.');
    return;
  }
  if (!campana) {
    campana = await fbPost(`${CUENTA}/campaigns`, {
      name: CAMPANA, objective: 'OUTCOME_SALES', special_ad_categories: [],
      is_adset_budget_sharing_enabled: false, status: 'PAUSED',
    });
    console.log(`✓ campaña ${campana.id} (en pausa)`);
  }

  const conjunto = async (nombre, presupuesto, fin, inicio = null) => {
    let c = await buscar(`${campana.id}/adsets`, nombre);
    if (!c && crear) {
      c = await fbPost(`${CUENTA}/adsets`, {
        name: nombre, campaign_id: campana.id, billing_event: 'IMPRESSIONS',
        optimization_goal: 'OFFSITE_CONVERSIONS',
        promoted_object: { pixel_id: PIXEL, custom_event_type: 'PURCHASE' },
        attribution_spec: base.attribution_spec, bid_strategy: 'LOWEST_COST_WITHOUT_CAP',
        daily_budget: Math.round(presupuesto * 100), end_time: fin, ...(inicio ? { start_time: inicio } : {}), targeting, status: 'PAUSED',
      });
      console.log(`✓ conjunto ${nombre} ${c.id} (en pausa)`);
      c = { id: c.id, name: nombre, status: 'PAUSED' };
    }
    return c;
  };
  // Las ofertas se crean YA con start_time: Meta no deja cambiar la hora de inicio de
  // un conjunto creado "desde ahora" (error 1487057, visto el 23-nov).
  const ofertas = await conjunto(CONJ_OFERTAS, PRESUPUESTO, FIN, new Date(INICIO).getTime() > Date.now() ? INICIO : null);
  // El "Último día" también se crea ya con su start_time (martes 8 00:00).
  const ultimo = await conjunto(CONJ_ULTIMO, PRESUPUESTO_ULTIMO, FIN, new Date(INICIO_ULTIMO).getTime() > Date.now() ? INICIO_ULTIMO : null);

  const exigirAnuncios = async (c, spec) => {
    const ads = await anuncios(c.id);
    if (!ads.length) throw new Error(`"${c.name || ''}" no tiene anuncios: node scripts/subir-anuncios.js ${CARPETA}/${spec} --aplicar --en-pausa`);
    return ads;
  };

  if (flags.includes('activar') || flags.includes('ultimo-dia')) {
    const ads = await exigirAnuncios(ofertas, 'subir-ofertas.json');
    for (const a of ads) if (a.status !== 'ACTIVE') { await fbPost(a.id, { status: 'ACTIVE' }); console.log(`  ✓ ${a.name}`); }
    await fbPost(ofertas.id, { status: 'ACTIVE', daily_budget: Math.round(PRESUPUESTO * 100), end_time: FIN });
    console.log(`✓ OFERTAS prendidas a ${pesos(PRESUPUESTO)}/día hasta ${FIN}`);
    if (flags.includes('ultimo-dia')) {
      const adsU = await exigirAnuncios(ultimo, 'subir-ultimo-dia.json');
      for (const a of adsU) if (a.status !== 'ACTIVE') await fbPost(a.id, { status: 'ACTIVE' });
      await fbPost(ultimo.id, { status: 'ACTIVE', daily_budget: Math.round(PRESUPUESTO_ULTIMO * 100), end_time: FIN });
      console.log(`✓ ÚLTIMO DÍA prendido a ${pesos(PRESUPUESTO_ULTIMO)}/día hasta ${FIN}`);
    }
    await fbPost(campana.id, { status: 'ACTIVE' });
  }

  if (flags.includes('programar')) {
    // Ofertas: todo ACTIVO pero con start_time: Meta lo muestra "Programado" y no
    // entrega ni gasta antes de esa hora. El "Último día" del conjunto de ofertas
    // queda en pausa: va en su propio conjunto, que arranca el martes 8.
    if (new Date(INICIO).getTime() <= Date.now()) throw new Error(`--inicio ${INICIO} ya pasó: para prender ahora usá --activar.`);
    const ads = await exigirAnuncios(ofertas, 'subir-ofertas.json');
    for (const a of ads) {
      const quiero = a.name === ANUNCIO_ULTIMO_DIA ? 'PAUSED' : 'ACTIVE';
      if (a.status !== quiero) await fbPost(a.id, { status: quiero });
    }
    await fbPost(ofertas.id, { status: 'ACTIVE', start_time: INICIO, end_time: FIN, daily_budget: Math.round(PRESUPUESTO * 100) });
    console.log(`✓ OFERTAS programadas: arrancan ${INICIO}, ${pesos(PRESUPUESTO)}/día hasta ${FIN}`);
    const adsUltimo = await anuncios(ultimo.id);
    if (!adsUltimo.length) {
      console.log(`  · "Último día" sin anuncio: node scripts/subir-anuncios.js ${CARPETA}/subir-ultimo-dia.json --aplicar --en-pausa y volver a correr --programar`);
    } else {
      for (const a of adsUltimo) if (a.status !== 'ACTIVE') await fbPost(a.id, { status: 'ACTIVE' });
      await fbPost(ultimo.id, { status: 'ACTIVE', start_time: INICIO_ULTIMO, end_time: FIN, daily_budget: Math.round(PRESUPUESTO_ULTIMO * 100) });
      console.log(`✓ ÚLTIMO DÍA programado: arranca ${INICIO_ULTIMO}, ${pesos(PRESUPUESTO_ULTIMO)}/día hasta ${FIN}`);
    }
    await fbPost(campana.id, { status: 'ACTIVE' });
  }

  if (flags.includes('terminar')) {
    for (const c of [ofertas, ultimo].filter(Boolean)) await fbPost(c.id, { status: 'PAUSED' });
    await fbPost(campana.id, { status: 'PAUSED' });
    console.log('✓ campaña y conjuntos pausados');
  }

  console.log(`\ncampaña ${campana.id}`);
  for (const c of [ofertas, ultimo].filter(Boolean)) {
    const ads = await anuncios(c.id);
    const d = await fbGet(`${c.id}?fields=effective_status,start_time,end_time,daily_budget`);
    console.log(`  ${c.id} ${c.name} · ${d.effective_status} · ${d.start_time || ''} → ${d.end_time || ''} · ${pesos(Number(d.daily_budget) / 100)}/día`);
    for (const a of ads) console.log(`     ${a.id} ${a.name} · ${a.effective_status}`);
  }
})().catch((e) => {
  console.error('\nFalló:', e.message);
  process.exit(1);
});

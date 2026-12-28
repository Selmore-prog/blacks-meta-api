#!/usr/bin/env node
/* =========================================================================
 * CAMPAÑA DE AÑO NUEVO (miércoles 30-dic-2026 al miércoles 6-ene-2027, Reyes)
 *
 * POR QUÉ EXISTE (pedido de Sebastián, 28-dic-2026)
 * Reemplazar Navidad por "algo parecido, a lo seguro" y más rentable.
 * Medido en Navidad (9 al 23-dic), pedidos pagos por utm y lo que dejó cada uno
 * según ML Manager (sin gastos fijos):
 *   · Campaña: $184.396 → 15 pedidos, $1.300.006 (7x) que dejaron $191.434: +$7.000.
 *   · N1 jean con precio: $95.317 → 10 pedidos que dejaron ~$137.000 (+$42.000).
 *   · N6 video del jean puesto: $19.483 → 2 pedidos, ~$34.800 (+$15.000).
 *   · N2 combo: $40.121 → 3 pedidos, ~$19.500 (−$20.600). El resto de los
 *     anuncios: $29.475 → 0 pedidos.
 * Por eso van sólo las dos recetas que ganaron + UNA prueba para subir el
 * margen: 3 jeans dejan ~$21.000 y uno solo ~$8.600.
 * En enero de 2026 se vendió más por día del 1 al 6 (3,5) que en Navidad (2,3).
 *
 * Misma armazón que Navidad (scripts/setup-navidad.js): campaña aparte,
 * presupuesto por conjunto, optimiza COMPRA, 25-64, Instagram + Reels de FB.
 * La tienda arranca a las 00:00 (~/tiendanube-tpl/revision-ano-nuevo/aplicar.cjs
 * --programar) y los anuncios a las 00:30: nunca antes que el precio.
 *
 *   node scripts/setup-ano-nuevo.js               → vista previa y estado
 *   node scripts/setup-ano-nuevo.js --aplicar     → crea campaña y conjuntos EN PAUSA
 *   node scripts/setup-ano-nuevo.js --programar   → queda PROGRAMADA
 *   node scripts/setup-ano-nuevo.js --activar     → prende las ofertas ya
 *   node scripts/setup-ano-nuevo.js --ultimo-dia  → prende también el "Último día" ya
 *   node scripts/setup-ano-nuevo.js --terminar    → pausa todo
 *   ... --presupuesto 12000 · --presupuesto-ultimo-dia 5000 · --inicio · --fin
 * ========================================================================= */

require('dotenv').config();

const GRAPH = 'https://graph.facebook.com';
const { API_VERSION: API } = require('../src/metaApi');
const TOKEN = process.env.META_ADS_ACCESS_TOKEN;

const CUENTA = 'act_3195782590470274';
const PIXEL = '5254594451333358';
const CONJUNTO_02 = '120250779709150783'; // de ahí salen la zona y la atribución

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > -1 ? process.argv[i + 1] : d; };
const PRESUPUESTO = Number(arg('presupuesto', 12000));
const INICIO = arg('inicio', '2026-12-30T00:30:00-0300');
const FIN = arg('fin', '2027-01-06T23:59:00-0300');

const INICIO_ULTIMO = arg('inicio-ultimo-dia', '2027-01-06T00:00:00-0300');
const PRESUPUESTO_ULTIMO = Number(arg('presupuesto-ultimo-dia', 5000));

const CAMPANA = 'Motor | Año Nuevo | Web';
const CONJ_ULTIMO = 'Año Nuevo · Último día · Todos 25-64';
const CONJ_OFERTAS = 'Año Nuevo · Ofertas · Todos 25-64 · Compra';
const ANUNCIO_ULTIMO_DIA = 'A8 · Jean · Último día';
const CARPETA = 'anuncios/2026-12/ano-nuevo';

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

(async () => {
  const flags = ['aplicar', 'activar', 'ultimo-dia', 'terminar', 'programar'].filter((f) => process.argv.includes(`--${f}`));
  const crear = flags.length > 0 && !flags.includes('terminar');

  const base = await fbGet(`${CONJUNTO_02}?fields=targeting,attribution_spec`);
  const targeting = {
    geo_locations: base.targeting.geo_locations,
    age_min: 25,
    age_max: 64,
    targeting_automation: { advantage_audience: 0 },
    publisher_platforms: ['instagram', 'facebook'],
    instagram_positions: ['stream', 'story', 'reels', 'profile_feed'],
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
  // El "Último día" también se crea ya con su start_time (miércoles 6 00:00).
  const ultimo = await conjunto(CONJ_ULTIMO, PRESUPUESTO_ULTIMO, FIN, new Date(INICIO_ULTIMO).getTime() > Date.now() ? INICIO_ULTIMO : null);

  const exigirAnuncios = async (c, spec) => {
    const ads = await anuncios(c.id);
    if (!ads.length) throw new Error(`"${c.name || ''}" no tiene anuncios: node scripts/subir-anuncios.js ${CARPETA}/${spec} --aplicar --en-pausa`);
    return ads;
  };

  if (flags.includes('activar') || flags.includes('ultimo-dia')) {
    const ads = await exigirAnuncios(ofertas, 'subir-ofertas.json');
    for (const a of ads) if (a.status !== 'ACTIVE') { await fbPost(a.id, { status: 'ACTIVE' }); console.log(`  ✓ ${a.name}`); }
    // Si estaba programada para más adelante, "prender ya" también tiene que adelantar
    // el inicio: con sólo ACTIVE, Meta seguía esperando al 30-dic (visto el 28-dic).
    const { start_time: arranca } = await fbGet(`${ofertas.id}?fields=start_time`);
    const adelantar = arranca && new Date(arranca).getTime() > Date.now();
    await fbPost(ofertas.id, {
      status: 'ACTIVE', daily_budget: Math.round(PRESUPUESTO * 100), end_time: FIN,
      ...(adelantar ? { start_time: new Date(Date.now() + 3 * 60e3).toISOString() } : {}),
    });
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
    // queda en pausa: va en su propio conjunto, que arranca el miércoles 6.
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

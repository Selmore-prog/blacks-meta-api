#!/usr/bin/env node
/* =========================================================================
 * NAVIDAD HASTA EL MIÉRCOLES 23 (20-dic-2026)
 *
 * Pedido de Sebastián (domingo 20-dic): "volvamos a activar las ofertas de
 * Navidad, que hasta el 23 estamos vendiendo para que la gente compre por
 * Navidad, y también la publicidad en Meta que mejor haya funcionado".
 *
 * Lo medido del 9 al 20-dic (Meta, compras del píxel):
 *   N1 jean $39.999     $50.248 → 7 compras  $457.759 (9,1x)
 *   N6 video jean       $19.044 → 3 compras  $248.936 (13,1x)
 *   N2 jean + chomba    $38.552 → 4 compras  $286.734 (7,4x)
 *   N7 talle / N9 foto  $2.488  → 0 (Meta casi no los eligió)
 * Tienda 9 al 19-dic: 12 pedidos con fbclid por $942.987 sobre ~$155.000 de
 * Meta (Navidad + remarketing) ≈ 6x verificado (equilibrio ≈ 5x).
 *
 * Qué hace (--aplicar):
 *  · Conjunto Ofertas: end_time al miércoles 23 23:59, mismo presupuesto.
 *  · N7 y N9 en pausa: quedan N1, N2, N6 y la trekking nueva (N10).
 *  · "Último día" del domingo 20 en pausa: su anuncio dice "termina hoy".
 *  · Copia de ese conjunto (con su anuncio N8, que no nombra fecha) que
 *    arranca el martes 22 a las 23:59 (Meta pide 24 h como mínimo) y termina
 *    el miércoles 23 a las 23:59, con la oferta.
 * La tienda se prendió con ~/tiendanube-tpl/revision-navidad/aplicar.cjs --si
 * (fin 23-dic 23:59) y el cron de GitHub prueba apagarla el 24 a las 00:09.
 *
 *   node scripts/navidad-hasta-23.js            → estado
 *   node scripts/navidad-hasta-23.js --aplicar  → aplica lo de arriba
 * ========================================================================= */

require('dotenv').config();

const GRAPH = 'https://graph.facebook.com';
const { API_VERSION: API } = require('../src/metaApi');
const TOKEN = process.env.META_ADS_ACCESS_TOKEN;

const OFERTAS = '120251776022310783';
const ULTIMO_20 = '120251776024530783';
const PAUSAR = { '120251883676410783': 'N7 · ¿Dudás con el talle?', '120251883680430783': 'N9 · Jean puesto · foto' };
const FIN = '2026-12-23T23:59:00-0300';
// Meta exige 24 h como mínimo para un conjunto con presupuesto diario (error 1487793):
// arranca el martes 22 a las 23:59 y termina justo con la oferta.
const INICIO_ULTIMO = '2026-12-22T23:59:00-0300';
const NOMBRE_ULTIMO_23 = 'Navidad · Último día 23 · Todos 25-64';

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

async function estado() {
  const camp = await fbGet(`${OFERTAS}?fields=campaign_id`);
  const sets = await fbGet(`${camp.campaign_id}/adsets?fields=id,name,effective_status,start_time,end_time,daily_budget&limit=20&effective_status=${TODOS}`);
  for (const s of sets.data) {
    console.log(`${s.id} ${s.name} · ${s.effective_status} · ${s.start_time} → ${s.end_time} · $${Number(s.daily_budget) / 100}/día`);
    const ads = await fbGet(`${s.id}/ads?fields=id,name,effective_status&limit=50&effective_status=${TODOS}`);
    for (const a of ads.data) console.log(`   ${a.id} ${a.name} · ${a.effective_status}`);
  }
  return sets.data;
}

(async () => {
  if (!process.argv.includes('--aplicar')) { await estado(); console.log('\nVista: no se cambió nada. --aplicar para estirar hasta el 23.'); return; }

  await fbPost(OFERTAS, { end_time: FIN });
  console.log(`✓ Ofertas hasta ${FIN}`);
  for (const [id, nombre] of Object.entries(PAUSAR)) { await fbPost(id, { status: 'PAUSED' }); console.log(`✓ pausado ${nombre}`); }
  await fbPost(ULTIMO_20, { status: 'PAUSED' });
  console.log('✓ "Último día" del domingo 20 en pausa');

  const camp = await fbGet(`${OFERTAS}?fields=campaign_id`);
  const sets = await fbGet(`${camp.campaign_id}/adsets?fields=id,name&limit=20&effective_status=${TODOS}`);
  // Si una corrida anterior llegó a copiar y se cortó antes de renombrar, se reusa esa copia.
  let nuevo = sets.data.find((s) => s.name === NOMBRE_ULTIMO_23)
    || sets.data.find((s) => s.id !== ULTIMO_20 && s.name.startsWith('Navidad · Último día'));
  if (!nuevo) {
    const copia = await fbPost(`${ULTIMO_20}/copies`, { deep_copy: true, status_option: 'PAUSED', start_time: INICIO_ULTIMO, end_time: FIN });
    nuevo = { id: copia.copied_adset_id };
    console.log(`✓ copia del "Último día": ${nuevo.id}`);
  }
  await fbPost(nuevo.id, { name: NOMBRE_ULTIMO_23, start_time: INICIO_ULTIMO, end_time: FIN, status: 'ACTIVE' });
  const ads = await fbGet(`${nuevo.id}/ads?fields=id,name,status&limit=10&effective_status=${TODOS}`);
  for (const a of ads.data) {
    const nombre = a.name.replace(/ - Copia.*$| - Copy.*$/i, '');
    await fbPost(a.id, { status: 'ACTIVE', ...(nombre !== a.name ? { name: nombre } : {}) });
  }
  console.log(`✓ "${NOMBRE_ULTIMO_23}" programado: ${INICIO_ULTIMO} → ${FIN}`);
  console.log('');
  await estado();
})().catch((e) => { console.error('\nFalló:', e.message); process.exit(1); });

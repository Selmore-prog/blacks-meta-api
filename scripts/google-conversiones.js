#!/usr/bin/env node
/* Sube a Google Ads las ventas pagas de Tiendanube que entraron por un anuncio
 * de Google (ver src/googleConversiones.js).
 *
 *   node scripts/google-conversiones.js                 → sube lo pendiente de los últimos 90 días
 *   node scripts/google-conversiones.js --dias 30       → otra ventana
 *   node scripts/google-conversiones.js --validar       → ensayo: Google revisa, no se guarda nada
 *   node scripts/google-conversiones.js --estado        → qué se subió y qué falló
 *   node scripts/google-conversiones.js --objetivo-pmax [--validar]
 *                                                       → la PMax minorista puja por estas ventas
 */
require('dotenv').config({ quiet: true });
const pool = require('../src/db');
const gc = require('../src/googleConversiones');

const args = process.argv.slice(2);
const validar = args.includes('--validar');
const iDias = args.indexOf('--dias');
const dias = iDias >= 0 ? Number(args[iDias + 1]) || 90 : 90;

(async () => {
  let r;
  if (args.includes('--estado')) r = await gc.estado();
  else if (args.includes('--objetivo-pmax')) r = await gc.asignarObjetivoPmax({ validar });
  else r = await gc.subirVentas({ dias, validar });
  console.log(JSON.stringify(r, null, 2));
})()
  .catch((e) => { console.error('ERROR:', e.message); process.exitCode = 1; })
  .finally(() => pool.end());

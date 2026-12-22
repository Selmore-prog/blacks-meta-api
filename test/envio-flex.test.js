// Cortes y días sin envío del Flex (src/envioFlex.js). Sin base ni red.
// node --test test/envio-flex.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const ef = require('../src/envioFlex');

const cfg = ef.normalizar(ef.DE_FABRICA);
const lista = ef.salidas(cfg, '2026-12-22');
const a = (fecha, hora, plataforma) => ef.entrega(lista, { fecha, hora }, plataforma);

test('la hora es la de Argentina aunque el servidor esté en UTC', () => {
  assert.deepEqual(ef.ahoraAR(Date.UTC(2026, 11, 22, 13, 59)), { fecha: '2026-12-22', hora: '10:59' });
  assert.deepEqual(ef.ahoraAR(Date.UTC(2026, 11, 23, 2, 30)), { fecha: '2026-12-22', hora: '23:30' });
});

test('semana de Navidad: hasta las 11 llega hoy; después, el día siguiente que sale', () => {
  assert.equal(a('2026-12-22', '10:59'), '2026-12-22');
  assert.equal(a('2026-12-22', '11:00'), '2026-12-23');
  assert.equal(a('2026-12-23', '10:59'), '2026-12-23');
  assert.equal(a('2026-12-23', '11:00'), '2026-12-28', 'saltea 24, 25, sábado y domingo');
});

test('24 y 25 no hay envíos a ninguna hora', () => {
  assert.equal(a('2026-12-24', '08:00'), '2026-12-28');
  assert.equal(a('2026-12-25', '08:00'), '2026-12-28');
  assert.equal('2026-12-24' in lista, false);
  assert.equal('2026-12-25' in lista, false);
});

test('después de Navidad vuelve solo el corte de las 13', () => {
  assert.equal(a('2026-12-28', '12:59'), '2026-12-28');
  assert.equal(a('2026-12-28', '13:00'), '2026-12-29');
});

test('Año Nuevo se saltea por ser feriado; con una fecha cargada, manda la fecha', () => {
  assert.equal(a('2026-12-31', '14:00'), '2027-01-04');
  const conSalida = ef.normalizar({ ...ef.DE_FABRICA, fechas: [{ fecha: '2027-01-01', corte: '10' }] });
  assert.equal(ef.delDia(conSalida, '2027-01-01').corte, '10:00');
});

test('nunca adelanta la fecha de Tiendanube (feriado movible, producto a pedido)', () => {
  assert.equal(a('2026-12-22', '09:00', '2026-12-30'), '2026-12-30');
  assert.equal(a('2026-12-22', '09:00', '2026-12-24'), '2026-12-28', 'si cae en un día sin envíos, pasa al siguiente');
});

test('apagado, la tienda recibe una lista vacía y no corrige nada', () => {
  const p = ef.aPublico(ef.normalizar({ ...ef.DE_FABRICA, activo: false }), { fecha: '2026-12-22', hora: '10:00' });
  assert.deepEqual(p, { activo: false, salidas: {}, desde: 15, hasta: 21 });
});

test('guardar: entiende las horas, borra lo que ya pasó y rechaza lo que no se entiende', () => {
  const ok = ef.validar({ ...ef.DE_FABRICA, semana: { ...ef.DE_FABRICA.semana, 6: '9:30' } }, '2026-12-24');
  assert.equal(ok.semana[6], '09:30');
  assert.equal(ok.semana[7], null);
  assert.deepEqual(ok.fechas.map((f) => f.fecha), ['2026-12-24', '2026-12-25']);
  assert.throws(() => ef.validar({ semana: { 1: '25:00' } }, '2026-12-22'), /corte del lunes/);
  assert.throws(() => ef.validar({ fechas: [{ fecha: '2026-02-30' }] }, '2026-12-22'), /sin el día/);
  assert.throws(() => ef.validar({ semana: { 1: null, 2: null, 3: null, 4: null, 5: null, 6: null, 7: null } }, '2026-12-22'), /al menos un día/);
  assert.throws(() => ef.validar({ desde: 21, hasta: 15 }, '2026-12-22'), /horario de entrega/);
});

test('una configuración rota en la base no rompe nada: queda lo de fábrica', () => {
  assert.equal(ef.normalizar(null).semana[1], '13:00');
  assert.equal(ef.normalizar({ semana: 'x', fechas: 'y' }).fechas.length, 0);
});

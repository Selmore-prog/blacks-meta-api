/* =========================================================================
 * PANEL "ENVÍOS FLEX" (Home → Envíos Flex)
 *
 * Hasta qué hora una compra con Envío Flex llega en el día y qué fechas no
 * salen (Navidad, paros, feriados). Corrige el "Llega hoy" de la ficha, el
 * carrito, el checkout y el asistente IA.
 *
 * Depende de los helpers de dashboard.js (api, esc, toast, tip, panelHead,
 * hydrateIcons, skeleton). Backend: src/envioFlex.js + /api/envio-flex/panel.
 * ========================================================================= */

const efState = { data: null, cfg: null, sucio: false, guardando: false };
const EF_DIAS = ['', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado', 'Domingo'];

async function efCargar() {
  const box = document.getElementById('hs-envios');
  if (!box) return;
  if (!efState.data) box.innerHTML = `<div class="panel">${skeleton('rows', 4)}</div>`;
  try {
    efTomar(await api('/api/envio-flex/panel'));
  } catch (err) {
    box.innerHTML = `<div class="panel">${panelHead('Envíos Flex')}
      <p class="error" style="margin:0">${esc(err.message)}</p>
      <div class="nav-acciones"><button class="btn-ghost btn-sm" onclick="efCargar()">Reintentar</button></div></div>`;
  }
}

function efTomar(d) {
  efState.data = d;
  efState.cfg = JSON.parse(JSON.stringify(d.config));
  // Las que ya pasaron no se muestran (al guardar se borran).
  efState.cfg.fechas = efState.cfg.fechas.filter((f) => f.fecha >= d.ahora.fecha);
  efState.sucio = false;
  efRender();
}

const efCorta = (f) => `${f.slice(8, 10)}/${f.slice(5, 7)}`;

// "llega hoy" | "llega mañana" | "llega el lunes 28/12"
function efCuando(fecha) {
  const d = efState.data;
  if (!fecha) return 'sin fecha: se ve la de Tiendanube';
  if (fecha === d.ahora.fecha) return 'llega hoy';
  const dia = d.dias.find((x) => x.fecha === fecha);
  if (d.dias[1] && d.dias[1].fecha === fecha) return `llega mañana, ${dia.dia} ${efCorta(fecha)}`;
  return `llega el ${dia ? `${dia.dia} ` : ''}${efCorta(fecha)}`;
}

function efRender() {
  const box = document.getElementById('hs-envios');
  const { data: d, cfg: c } = efState;
  if (!box || !d) return;

  box.innerHTML = `<div class="panel ef-panel">
    ${panelHead('Envíos Flex: hora de corte y días sin envío',
      'Corrige la fecha de "Envío Flex Rápido" en la ficha, el carrito, el checkout y el asistente IA. Sólo la atrasa: si Tiendanube da una fecha posterior (un feriado, un producto a pedido), queda la de Tiendanube. Los envíos por correo no cambian.')}

    <label class="nav-sw" style="margin-bottom:6px">
      <input type="checkbox" ${c.activo ? 'checked' : ''} onchange="efSet('activo', this.checked)">
      <span>Usar estos horarios en la tienda</span>
    </label>
    <p class="hint" style="margin:0 0 4px">${c.activo
      ? 'El cambio se ve en la tienda en menos de un minuto.'
      : 'Apagado: la tienda muestra la fecha que calcula Tiendanube.'}</p>

    <h4 class="pv-h">1. Una semana normal ${tip('Hasta esa hora la compra llega en el día. Sin tildar, ese día no salen envíos Flex.')}</h4>
    <div class="ef-semana">
      ${[1, 2, 3, 4, 5, 6, 7].map((n) => `<div class="ef-dia ${c.semana[n] ? '' : 'ef-no'}">
        <label><input type="checkbox" ${c.semana[n] ? 'checked' : ''} onchange="efDia(${n}, this.checked)"> ${EF_DIAS[n]}</label>
        ${c.semana[n]
          ? `<input class="input" type="time" aria-label="Corte del ${EF_DIAS[n].toLowerCase()}" value="${esc(c.semana[n])}" onchange="efHora(${n}, this.value)">`
          : '<span>No sale</span>'}
      </div>`).join('')}
    </div>

    <h4 class="pv-h">2. Fechas especiales ${tip('Pisan a la semana normal sólo ese día. Cuando pasan, se borran solas.')}</h4>
    <div class="ef-fechas">
      ${c.fechas.length ? c.fechas.map((f, i) => `<div class="ef-fecha">
        <input class="input" type="date" aria-label="Fecha" min="${d.ahora.fecha}" value="${esc(f.fecha)}" onchange="efFecha(${i}, 'fecha', this.value)">
        <select class="input" aria-label="Qué pasa ese día" onchange="efFecha(${i}, 'corte', this.value === 'no' ? null : '11:00')">
          <option value="no" ${f.corte ? '' : 'selected'}>No hay envíos Flex</option>
          <option value="si" ${f.corte ? 'selected' : ''}>Corte a las…</option>
        </select>
        ${f.corte ? `<input class="input" type="time" aria-label="Hora de corte" value="${esc(f.corte)}" onchange="efFecha(${i}, 'corte', this.value)">` : ''}
        <input class="input ef-nota" type="text" maxlength="60" aria-label="Nota" placeholder="Nota para vos (no se ve en la tienda)" value="${esc(f.nota || '')}" onchange="efFecha(${i}, 'nota', this.value)">
        <button class="btn-ghost btn-sm" onclick="efQuitar(${i})">Quitar</button>
      </div>`).join('') : '<p class="hint" style="margin:0">Ninguna. Los feriados nacionales de fecha fija ya se saltean solos.</p>'}
    </div>
    <div class="nav-acciones" style="margin-top:10px">
      <button class="btn-ghost btn-sm" onclick="efAgregar()"><span data-ic="plus"></span> Agregar una fecha</button>
    </div>

    <h4 class="pv-h">3. Horario de entrega ${tip('Lo que se lee al lado de la fecha: "de 15 a 21 h".')}</h4>
    <div class="ef-horario">De
      <input class="input" type="number" min="0" max="23" aria-label="Desde" value="${c.desde}" onchange="efSet('desde', Number(this.value))"> a
      <input class="input" type="number" min="1" max="24" aria-label="Hasta" value="${c.hasta}" onchange="efSet('hasta', Number(this.value))"> h
    </div>

    <div class="nav-acciones ef-pie">
      <button class="btn-primary btn-sm" id="ef-guardar" onclick="efGuardar()" ${efState.sucio && !efState.guardando ? '' : 'disabled'}>${efState.guardando ? 'Guardando…' : 'Guardar'}</button>
      <span class="hint">${efState.sucio ? 'Hay cambios sin guardar.' : 'Todo guardado.'}</span>
    </div>

    <h4 class="pv-h">Cómo queda ${tip('Los próximos 14 días con lo que está guardado.')}</h4>
    <p class="ef-ahora">Comprando ahora (${esc(d.ahora.hora)} h) con Envío Flex: <b>${esc(d.config.activo ? efCuando(d.entregaAhora) : 'la fecha de Tiendanube')}</b>.</p>
    <div class="ef-tabla">
      ${d.dias.map((x) => `<div class="${x.corte ? '' : 'ef-no'}">
        <span>${esc(x.dia)} ${efCorta(x.fecha)}</span>
        <b>${x.corte ? `hasta las ${esc(x.corte)}` : 'sin envíos'}</b>
        <em>${esc(x.motivo || '')}</em>
      </div>`).join('')}
    </div>
  </div>`;
  hydrateIcons(box);
}

function efCambio() { efState.sucio = true; efRender(); }
function efSet(k, v) { efState.cfg[k] = v; efCambio(); }
// Al volver a tildar un día arranca con el corte de otro día de la semana.
function efDia(n, si) {
  const otro = Object.values(efState.cfg.semana).find(Boolean) || '13:00';
  efState.cfg.semana[n] = si ? otro : null;
  efCambio();
}
function efHora(n, v) { if (v) efState.cfg.semana[n] = v; efCambio(); }
function efFecha(i, k, v) {
  if (k === 'corte' && v === '') return efRender();
  efState.cfg.fechas[i][k] = v;
  efCambio();
}
function efQuitar(i) { efState.cfg.fechas.splice(i, 1); efCambio(); }
function efAgregar() {
  const usadas = new Set(efState.cfg.fechas.map((f) => f.fecha));
  const libre = efState.data.dias.find((x) => !usadas.has(x.fecha) && x.corte);
  efState.cfg.fechas.push({ fecha: libre ? libre.fecha : efState.data.ahora.fecha, corte: null, nota: '' });
  efCambio();
}

async function efGuardar() {
  if (efState.guardando) return;
  const repetida = efState.cfg.fechas.map((f) => f.fecha).find((f, i, t) => f && t.indexOf(f) !== i);
  if (repetida) return toast(`El ${efCorta(repetida)} está dos veces.`, 'error');
  efState.guardando = true;
  efRender();
  try {
    const d = await api('/api/envio-flex/panel', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(efState.cfg),
    });
    efState.guardando = false;
    efTomar(d);
    toast('Guardado. La tienda lo toma en menos de un minuto.', 'ok');
  } catch (err) {
    efState.guardando = false;
    efRender();
    toast(err.message, 'error');
  }
}

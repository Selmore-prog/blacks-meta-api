/* =========================================================================
 * CARRITOS ABANDONADOS (pestaña "Carritos")
 *
 * Los avisos los manda el Worker de Cloudflare (repo del theme,
 * backend/lookbook-discounts/worker.js) cada hora, desde el número de WhatsApp
 * de la empresa, y crea el lead en Kommo. Esta pantalla muestra lo mismo que
 * mostraba Nuby y dos cosas que Nuby no tenía: quién respondió (eventos de
 * Kommo) y si la compra fue de ESE carrito o de otra cosa.
 *
 * De dónde sale cada número (lo calcula el Worker, acá sólo se dibuja):
 * - Enviados / fallidos: registro de envíos del Worker.
 * - Entregados / leídos / clics: estadísticas de las plantillas en Meta. Son
 *   totales por día con unas horas de demora.
 * - Entregado / leído de CADA aviso: webhook del Worker (/wa-webhook), desde
 *   que se conecta con el botón de "Ajustes de envío". Lo anterior no lo tiene.
 * - Compras: pedidos de Tiendanube hasta 7 días después del aviso, del mismo
 *   carrito o de la misma persona (email o celular).
 * - Lo que respondió cada uno (dic-2026): el mismo webhook del Worker recibe
 *   los mensajes que entran al WhatsApp minorista y guarda los de quien tuvo un
 *   aviso en los últimos 7 días. Kommo no da el texto por su API (sólo un id).
 *   Lo que contesta el equipo desde Kommo no llega: sigue estando sólo allá.
 *
 * Los ajustes (horario de envío, 2º aviso, aviso de pago rechazado, mensaje por
 * etapa) viven en el KV del Worker: el cron los lee en cada corrida.
 *
 * Depende de los helpers de dashboard.js (api, esc, toast, tip, icon, skeleton).
 * Backend: src/cartRecovery.js → /api/carritos/stats, /modo, /config,
 * /plantillas y /lecturas.
 * ========================================================================= */

const crState = { data: null, filtro: 'todos', cambiandoModo: false, guardando: false, ajustesAbiertos: false };
window.crCargado = false;

const crMoney = (n) => (n === null || n === undefined ? '—' : `$${Math.round(Number(n)).toLocaleString('es-AR')}`);
const crNum = (n) => (n === null || n === undefined ? '—' : Number(n).toLocaleString('es-AR'));
const crPct = (a, b) => (a === null || a === undefined || !b ? null : Math.round((a / b) * 100));

function crDos(n) { return String(n).padStart(2, '0'); }

// "06/10 15:42". A mano: toLocaleString('es-AR') agrega "a. m." según el navegador.
function crFechaHora(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${crDos(d.getDate())}/${crDos(d.getMonth() + 1)} ${crDos(d.getHours())}:${crDos(d.getMinutes())}`;
}

function crHace(ms) {
  const min = Math.round((Date.now() - ms) / 60000);
  if (min < 1) return 'recién';
  if (min < 60) return `hace ${min} min`;
  if (min < 24 * 60) return `hace ${Math.round(min / 60)} h`;
  return `el ${crFechaHora(ms)}`;
}

function crDemora(horas) {
  if (horas < 1) return 'menos de 1 h';
  if (horas < 24) return `${horas} h`;
  const d = Math.floor(horas / 24);
  const h = horas % 24;
  return `${d} día${d > 1 ? 's' : ''}${h ? ` ${h} h` : ''}`;
}

function crRango() {
  const v = document.getElementById('cr-periodo').value;
  const hoy = new Date();
  const ymd = (d) => d.toLocaleDateString('sv-SE');
  if (v === 'mes_actual') return { desde: ymd(new Date(hoy.getFullYear(), hoy.getMonth(), 1)), hasta: ymd(hoy) };
  if (v === 'mes_pasado') {
    return { desde: ymd(new Date(hoy.getFullYear(), hoy.getMonth() - 1, 1)), hasta: ymd(new Date(hoy.getFullYear(), hoy.getMonth(), 0)) };
  }
  const dias = Number(v) || 30;
  return { desde: ymd(new Date(hoy.getTime() - (dias - 1) * 864e5)), hasta: ymd(hoy) };
}

async function carritosCargar() {
  const body = document.getElementById('carritos-body');
  if (!body) return;
  window.crCargado = true;
  // Si los ajustes estaban abiertos (p. ej. recién se guardaron), quedan abiertos.
  crState.ajustesAbiertos = crState.ajustesAbiertos || Boolean(body.querySelector('.cr-ajustes[open]'));
  body.innerHTML = skeleton('stats') + skeleton('rows', 4);
  const { desde, hasta } = crRango();
  try {
    crState.data = await api(`/api/carritos/stats?desde=${desde}&hasta=${hasta}`);
    crRender();
  } catch (err) {
    window.crCargado = false;
    body.innerHTML = `<div class="panel"><p class="error" style="margin:0">${esc(err.message)}</p>
      <div style="margin-top:12px"><button class="btn-ghost btn-sm" onclick="carritosCargar()">Reintentar</button></div></div>`;
  }
}

async function carritosModo(modo) {
  if (crState.cambiandoModo) return;
  const pregunta = modo === 'activo'
    ? '¿Activar el envío automático?\n\nDesde ahora, cada hora le llega un WhatsApp a quien abandone un carrito. '
      + 'Apagá el aviso de carrito abandonado de Nuby para que no reciban dos mensajes.'
    : '¿Pausar los avisos?\n\nNo sale ningún WhatsApp hasta que lo vuelvas a activar.';
  if (!window.confirm(pregunta)) return;
  crState.cambiandoModo = true;
  try {
    await api('/api/carritos/modo', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ modo }),
    });
    toast(modo === 'activo' ? 'Avisos activados: el próximo sale en la revisión de la hora en punto.' : 'Avisos pausados.', 'ok');
    await carritosCargar();
  } catch (err) {
    toast(err.message, 'err');
  } finally {
    crState.cambiandoModo = false;
  }
}

function carritosFiltrar(valor) {
  crState.filtro = valor;
  crPintarMensajes();
}

/* ---------------- ajustes: horario, 2º aviso, pago rechazado, lectura ---------------- */

const CR_DIAS = [[1, 'Lun'], [2, 'Mar'], [3, 'Mié'], [4, 'Jue'], [5, 'Vie'], [6, 'Sáb'], [0, 'Dom']];

const CR_ESTADO_PLANTILLA = {
  APPROVED: ['ok', 'Aprobada por Meta'],
  PENDING: ['naranja', 'En revisión de Meta'],
  IN_APPEAL: ['naranja', 'En revisión de Meta (apelada)'],
  REJECTED: ['rojo', 'Rechazada por Meta'],
  PAUSED: ['rojo', 'Pausada por Meta (muchos la bloquearon)'],
  DISABLED: ['rojo', 'Desactivada por Meta'],
  NO_EXISTE: ['', 'Todavía no está creada'],
};

// Las etapas con mensaje propio, en el orden en que se abandona.
const CR_ETAPAS = [
  ['envio_costo', 'Eligió un envío con costo'],
  ['sin_envio', 'No eligió envío (menos de $45.000)'],
  ['envio_gratis', 'Envío gratis, sin medio de pago'],
  ['solo_pagar', 'Eligió medio de pago, no intentó'],
];

function crPlantilla(cual, p) {
  if (!p) return '';
  // Cada variable con su ejemplo: las de etapa tienen varias.
  const ejemplos = p.ejemplos || ['Sofía'];
  const mensaje = String(p.texto || '').replace(/\{\{(\d+)\}\}/g, (m, n) => ejemplos[Number(n) - 1] ?? m);
  const [clase, texto] = CR_ESTADO_PLANTILLA[p.estado] || ['', p.estado ? `Estado: ${p.estado}` : 'No pude consultar a Meta'];
  const motivo = p.motivo_rechazo ? ` · ${esc(p.motivo_rechazo)}` : '';
  const crear = p.estado === 'NO_EXISTE' || p.estado === 'REJECTED'
    ? `<button class="btn-ghost btn-sm" onclick="carritosCrearPlantilla('${cual}', this)">Mandar a revisión de Meta</button>` : '';
  const demora = p.estado === 'PENDING' ? '<span class="hint">Suele tardar de unos minutos a 24 h. Hasta que se apruebe no sale nada con esta plantilla.</span>' : '';
  return `<div class="cr-plantilla">
    <div class="cr-plantilla-top">
      <span class="badge ia-tag ${clase}">${esc(texto)}${motivo}</span>
      <code>${esc(p.nombre)}</code>${p.categoria ? `<small class="cr-cat" title="Categoría de la plantilla en Meta">${esc(p.categoria === 'UTILITY' ? 'utilidad' : 'marketing')}</small>` : ''}
      ${crear}
    </div>
    ${demora}
    <div class="cr-burbuja">${esc(mensaje)}
      <span class="cr-burbuja-btn">${icon('cart')} ${esc(p.boton || '')}</span>${(p.respuestas || []).map((r) => `
      <span class="cr-burbuja-btn cr-burbuja-resp">${icon('comment')} ${esc(r)}</span>`).join('')}</div>
  </div>`;
}

// Los mensajes firmados por Santi: cada uno reemplaza a su par cuando Meta lo aprueba.
const CR_SANTI = [
  ['santi_primero', 'Aviso común'],
  ['santi_segundo', '2º aviso'],
  ['santi_pago', 'Pago rechazado'],
  ['santi_envio_costo', 'Eligió un envío con costo'],
  ['santi_sin_envio', 'No eligió envío (menos de $45.000)'],
  ['santi_envio_gratis', 'Envío gratis, sin medio de pago'],
  ['santi_solo_pagar', 'Eligió medio de pago, no intentó'],
];

// Worker sin actualizar: no tiene a Santi y la sección no aparece.
function crAjusteSanti(c, p) {
  if (!c.santi) return '';
  const faltan = CR_SANTI.filter(([cual]) => p[cual] && (p[cual].estado === 'NO_EXISTE' || p[cual].estado === 'REJECTED'));
  const aprobadas = CR_SANTI.filter(([cual]) => p[cual] && p[cual].estado === 'APPROVED').length;
  return `<section class="cr-aj cr-aj-ancho">
        <label class="ia-check"><input type="checkbox" id="cr-santi-on"${c.santi.activo ? ' checked' : ''}> <b>Mensajes firmados por Santi</b></label>
        <p class="hint">Cada mensaje se presenta como Santi, dice qué quedó en el carrito y trae botones para responder con un toque: la respuesta
          cae en el chat de Kommo. Reemplaza a su par sólo cuando Meta lo aprueba (van ${aprobadas} de ${CR_SANTI.length}); el 2º aviso, el de pago y los de etapa
          siguen dependiendo de su propio interruptor. Cuando alguien responde, queda una tarea en Kommo para contestarle en 30 minutos.
          <b>Apagalo si nadie va a contestar ese WhatsApp</b>: un "escribime" sin respuesta es peor que no decir nada.</p>
        ${faltan.length ? `<div><button class="btn-ghost btn-sm" onclick="carritosCrearSanti(this)">Mandar ${faltan.length === 1 ? 'la que falta' : `las ${faltan.length} que faltan`} a revisión de Meta</button></div>` : ''}
        <div class="cr-etapas">
          ${CR_SANTI.map(([cual, titulo]) => `<div class="cr-etapa"><b>${esc(titulo)}</b>${crPlantilla(cual, p[cual])}</div>`).join('')}
        </div>
      </section>`;
}

// Worker sin actualizar: no tiene etapas y la sección no aparece.
function crAjusteEtapas(c, p) {
  if (!c.etapas) return '';
  return `<section class="cr-aj cr-aj-ancho">
        <label class="ia-check"><input type="checkbox" id="cr-etapas-on"${c.etapas.activo ? ' checked' : ''}> <b>Mensaje según la etapa</b></label>
        <p class="hint">En vez del aviso común, cada carrito recibe el mensaje de la etapa donde se quedó, con su envío y su fecha reales.
          Sólo sale el que Meta ya aprobó: los demás siguen con el aviso común, igual que si esto está apagado.
          Apagado también se anota la etapa de cada aviso, así la tabla "Recuperación por etapa" tiene con qué comparar.</p>
        <div class="cr-etapas">
          ${CR_ETAPAS.map(([cual, titulo]) => `<div class="cr-etapa"><b>${esc(titulo)}</b>${crPlantilla(cual, p[cual])}</div>`).join('')}
        </div>
      </section>`;
}

function crLecturaAjuste(w) {
  if (w.conectado) {
    const ultimo = w.ultimo_estado
      ? `Último estado recibido ${esc(crHace(Date.parse(w.ultimo_estado)))}.`
      : 'Todavía no llegó ningún estado: aparece con el próximo aviso que salga.';
    return `<p class="hint" style="margin:0;"><span class="badge ia-tag ok">Conectada</span> desde el ${esc(crFechaHora(w.conectado))}. ${ultimo}</p>`;
  }
  return `<p class="hint" style="margin:0 0 8px;">Sin conectar: sólo se ven los totales por día de Meta, no qué aviso se leyó.</p>
    <button class="btn-ghost btn-sm" onclick="carritosConectarLecturas(this)">Conectar</button>`;
}

function crAjustes(e) {
  const c = e.config;
  if (!c) return ''; // Worker sin actualizar: no tiene ajustes
  const p = e.plantillas || {};
  const w = e.webhook || {};
  const horas = (sel) => Array.from({ length: 24 }, (_, h) => `<option value="${h}"${h === sel ? ' selected' : ''}>${crDos(h)}:00</option>`).join('');
  const dias = CR_DIAS.map(([n, label]) => `<button type="button" class="cr-dia${c.horario.dias.includes(n) ? ' on' : ''}" data-dia="${n}"
      aria-pressed="${c.horario.dias.includes(n)}" onclick="carritosDia(this)">${label}</button>`).join('');
  const opcionesSeg = [...new Set([12, 18, 24, 36, 48, 72, c.segundo.horas])].sort((a, b) => a - b)
    .map((h) => `<option value="${h}"${h === c.segundo.horas ? ' selected' : ''}>${h} h</option>`).join('');
  const resumen = [
    e.horario ? `Envíos ${e.horario.texto}` : '',
    `2º aviso ${c.segundo.activo ? `a las ${c.segundo.horas} h` : 'apagado'}`,
    `pago rechazado ${c.pago.activo ? 'activo' : 'apagado'}`,
    c.etapas ? `mensaje por etapa ${c.etapas.activo ? 'activo' : 'apagado'}` : '',
    c.santi ? `firmados por Santi ${c.santi.activo ? 'sí' : 'no'}` : '',
    `lectura por mensaje ${w.conectado ? 'conectada' : 'sin conectar'}`,
  ].filter(Boolean).join(' · ');

  return `<details class="panel ia-ajustes cr-ajustes"${crState.ajustesAbiertos ? ' open' : ''}>
    <summary>${panelHead('Ajustes de envío', 'Se guardan en el Worker de Cloudflare y valen desde la próxima revisión (a la hora en punto).')}
      <p class="hint cr-resumen">${esc(resumen)}</p></summary>

    <div class="cr-aj-grid">
      ${crAjusteSanti(c, p)}

      <section class="cr-aj">
        <h4>Horario de envío</h4>
        <div class="cr-horas">De <select class="input" id="cr-desde">${horas(c.horario.desde)}</select>
          a <select class="input" id="cr-hasta">${horas(c.horario.hasta)}</select></div>
        <div class="cr-dias">${dias}</div>
        <p class="hint">Revisa a cada hora en punto: con 8 a 21, la primera tanda sale a las 8:00 y la última a las 21:00.
          Lo que se abandona de noche sale en la primera tanda de la mañana, siempre que no hayan pasado 24 h.
          Vale también para el 2º aviso y el de pago rechazado.</p>
      </section>

      <section class="cr-aj">
        <label class="ia-check"><input type="checkbox" id="cr-seg-on"${c.segundo.activo ? ' checked' : ''}> <b>2º aviso</b></label>
        <div class="cr-horas">Sale a las <select class="input" id="cr-seg-horas">${opcionesSeg}</select> del primero</div>
        <p class="hint">Uno solo por carrito, y sólo si la persona no compró, no respondió, el carrito sigue abandonado y no le falta stock.
          Si a esa hora está fuera de horario, sale en la primera tanda siguiente (hasta 24 h más tarde; después ya no).</p>
        ${crPlantilla('segundo', p.segundo)}
      </section>

      <section class="cr-aj">
        <label class="ia-check"><input type="checkbox" id="cr-pago-on"${c.pago.activo ? ' checked' : ''}> <b>Pago rechazado</b></label>
        <p class="hint">Tiendanube cuenta los intentos de pago de cada carrito: si hubo alguno y el carrito sigue abandonado, la tarjeta no pasó.
          A esa persona le llega este mensaje en vez del aviso común, a los 20 minutos y no a la hora. En Kommo el lead se llama
          "Pago rechazado TN" y lleva esa etiqueta. Mientras la plantilla no esté aprobada, sale el aviso común.</p>
        ${crPlantilla('pago', p.pago)}
      </section>

      ${crAjusteEtapas(c, p)}

      <section class="cr-aj">
        <h4>Leído por mensaje ${tip('WhatsApp avisa cuándo se entregó y cuándo se leyó cada mensaje. Quien tiene apagada la confirmación de lectura (los tildes azules) nunca figura como leído aunque lo haya leído.')}</h4>
        ${crLecturaAjuste(w)}
        <details class="cr-manual"><summary class="hint">Si conectaste y no llega ningún estado</summary>
          <p class="hint">En developers.facebook.com → app <b>Blacks Publicador</b> → WhatsApp → Configuración → Webhook, cargá
            esta URL y este token y suscribí el campo <b>messages</b>. No toca a Kommo: cada app tiene su propia suscripción.</p>
          <p class="hint">URL: <code>${esc(w.url || '')}</code><br>Token: <code>${esc(w.verify_token || '')}</code></p>
        </details>
      </section>
    </div>

    <div class="cr-aj-pie">
      <button class="btn-primary" onclick="carritosGuardarAjustes(this)">${icon('save')} Guardar ajustes</button>
    </div>
  </details>`;
}

function carritosDia(boton) {
  const on = !boton.classList.contains('on');
  boton.classList.toggle('on', on);
  boton.setAttribute('aria-pressed', String(on));
}

async function carritosGuardarAjustes(boton) {
  if (crState.guardando || !crState.data) return;
  const e = crState.data.estado;
  const antes = e.config;
  const dias = [...document.querySelectorAll('.cr-dia.on')].map((b) => Number(b.dataset.dia));
  const cambios = {
    horario: { desde: Number(document.getElementById('cr-desde').value), hasta: Number(document.getElementById('cr-hasta').value), dias },
    segundo: { activo: document.getElementById('cr-seg-on').checked, horas: Number(document.getElementById('cr-seg-horas').value) },
    pago: { activo: document.getElementById('cr-pago-on').checked },
  };
  const etapasOn = document.getElementById('cr-etapas-on');
  if (etapasOn) cambios.etapas = { activo: etapasOn.checked };
  const santiOn = document.getElementById('cr-santi-on');
  if (santiOn) cambios.santi = { activo: santiOn.checked };
  if (cambios.horario.desde > cambios.horario.hasta) { toast('La hora de inicio tiene que ser anterior a la de fin.', 'err'); return; }
  if (!dias.length) { toast('Elegí al menos un día de envío.', 'err'); return; }

  const prende = [];
  if (cambios.segundo.activo && !antes.segundo.activo) prende.push(`un 2º WhatsApp ${cambios.segundo.horas} h después del primero a quien no compró ni respondió`);
  if (cambios.pago.activo && !antes.pago.activo) prende.push('el mensaje de pago rechazado a quien intentó pagar y no pudo');
  if (cambios.etapas && cambios.etapas.activo && !(antes.etapas && antes.etapas.activo)) prende.push('el mensaje según la etapa, en vez del aviso común, en las plantillas que Meta ya aprobó');
  if (cambios.santi && cambios.santi.activo && !(antes.santi && antes.santi.activo)) prende.push('los mensajes firmados por Santi (alguien tiene que contestar ese WhatsApp)');
  if (prende.length && !window.confirm(`¿Activar ${prende.join(' y ')}?\n\nSale solo, desde el número de la empresa, en el horario elegido.`)) return;

  crState.guardando = true;
  boton.disabled = true;
  try {
    await api('/api/carritos/config', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(cambios),
    });
    const pend = (cual) => cambios[cual].activo && e.plantillas && e.plantillas[cual] && e.plantillas[cual].estado !== 'APPROVED';
    const etapaPendiente = cambios.etapas && cambios.etapas.activo && CR_ETAPAS.some(([cual]) => e.plantillas && e.plantillas[cual] && e.plantillas[cual].estado !== 'APPROVED');
    const santiPendiente = cambios.santi && cambios.santi.activo && CR_SANTI.some(([cual]) => e.plantillas && e.plantillas[cual] && e.plantillas[cual].estado !== 'APPROVED');
    toast(pend('segundo') || pend('pago') || etapaPendiente || santiPendiente
      ? 'Ajustes guardados. Ojo: lo que usa una plantilla sin aprobar empieza a salir cuando Meta la apruebe.'
      : 'Ajustes guardados: valen desde la próxima revisión.', 'ok');
    crState.ajustesAbiertos = true;
    await carritosCargar();
  } catch (err) {
    toast(err.message, 'err');
  } finally {
    crState.guardando = false;
    boton.disabled = false;
  }
}

async function carritosCrearPlantilla(cual, boton) {
  const etapa = CR_ETAPAS.find(([k]) => k === cual);
  const santi = CR_SANTI.find(([k]) => k === cual);
  const nombre = santi ? `de Santi "${santi[1]}"` : etapa ? `de la etapa "${etapa[1]}"` : (cual === 'segundo' ? 'del 2º aviso' : 'de pago rechazado');
  if (!window.confirm(`¿Mandar la plantilla ${nombre} a revisión de Meta?\n\nSe crea en el WhatsApp de la empresa con el texto que ves acá. No se le manda nada a nadie: sólo queda lista para usar cuando Meta la apruebe.`)) return;
  boton.disabled = true;
  try {
    const r = await api('/api/carritos/plantillas', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ cual }),
    });
    toast(r.ya_existia ? 'Esa plantilla ya estaba creada.' : 'Plantilla mandada a revisión de Meta.', 'ok');
    crState.ajustesAbiertos = true;
    await carritosCargar();
  } catch (err) {
    toast(err.message, 'err');
    boton.disabled = false;
  }
}

// Las de Santi que todavía no están creadas (o que Meta rechazó), con un solo OK.
async function carritosCrearSanti(boton) {
  const p = (crState.data && crState.data.estado && crState.data.estado.plantillas) || {};
  const faltan = CR_SANTI.filter(([cual]) => p[cual] && (p[cual].estado === 'NO_EXISTE' || p[cual].estado === 'REJECTED'));
  if (!faltan.length) return;
  if (!window.confirm(`¿Mandar ${faltan.length} plantilla(s) de Santi a revisión de Meta?\n\n${faltan.map(([, t]) => '• ' + t).join('\n')}\n\nSe crean en el WhatsApp de la empresa con el texto que ves acá. No se le manda nada a nadie: sólo quedan listas para usar cuando Meta las apruebe.`)) return;
  boton.disabled = true;
  const errores = [];
  for (const [cual, titulo] of faltan) {
    try {
      await api('/api/carritos/plantillas', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ cual }) });
    } catch (err) {
      errores.push(`${titulo}: ${err.message}`);
    }
  }
  if (errores.length) toast(`No se pudieron mandar ${errores.length}: ${errores.join(' · ')}`, 'err');
  else toast('Plantillas de Santi mandadas a revisión de Meta.', 'ok');
  crState.ajustesAbiertos = true;
  await carritosCargar();
}

async function carritosConectarLecturas(boton) {
  if (!window.confirm('¿Conectar la lectura por mensaje?\n\nSe suscribe la app Blacks Publicador a la cuenta de WhatsApp de la empresa, con el Worker como destino de los estados (entregado, leído). Kommo sigue igual: tiene su propia suscripción.')) return;
  boton.disabled = true;
  try {
    const r = await api('/api/carritos/lecturas', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    const apps = (r.apps || []).map((a) => a.nombre).filter(Boolean).join(', ');
    toast(`Conectado.${apps ? ` Apps suscriptas a la cuenta: ${apps}.` : ''}`, 'ok');
    crState.ajustesAbiertos = true;
    await carritosCargar();
  } catch (err) {
    toast(err.message, 'err');
    boton.disabled = false;
  }
}

/* Estado de un mensaje según el webhook: null = sin dato (aviso anterior a la
   conexión, o todavía no llegó nada). */
function crLectura(l) {
  if (!l) return '';
  if (l.fallo) return `<span class="cr-tick err" title="${esc(l.fallo)}">No llegó · ${esc(l.fallo)}</span>`;
  if (l.leido) return `<span class="cr-tick leido" title="Leído el ${esc(crFechaHora(l.leido))}">✓✓ Leído ${esc(crFechaHora(l.leido))}</span>`;
  if (l.entregado) return `<span class="cr-tick" title="Entregado el ${esc(crFechaHora(l.entregado))}">✓✓ Entregado, sin leer</span>`;
  return '';
}

function crSegundo(m) {
  const s = m.segundo;
  const cfg = crState.data.estado.config;
  if (!s) {
    // Todavía puede salir: se muestra cuándo, para que no parezca que se olvidó.
    if (cfg && cfg.segundo.activo && m.wa === 'enviado' && !m.prueba && !m.respondio && !m.compra) {
      const sale = Date.parse(m.ts) + cfg.segundo.horas * 3600e3;
      if (sale + 24 * 3600e3 > Date.now()) return `<span class="cr-muted">Sale ~${esc(crFechaHora(sale))}</span>`;
    }
    return '<span class="cr-muted">—</span>';
  }
  if (s.wa === 'omitido') return `<span class="cr-muted" title="${esc(s.motivo || '')}">No salió: ${esc(s.motivo || '')}</span>`;
  if (s.wa === 'error') return `<span class="badge cr-err" title="${esc(s.error || '')}">Falló</span><span class="st-prod-sub cr-sub cr-err-txt">${esc(s.error || '')}</span>`;
  return `<span class="cr-nowrap">${esc(crFechaHora(s.ts))}</span><span class="st-prod-sub cr-sub">${crLectura(s.lectura) || 'Enviado'}</span>`;
}

/* ---------------- piezas ---------------- */

function crKpi(label, valor, sub, ayuda) {
  return `<div class="st-kpi">
    <span class="st-kpi-lbl">${esc(label)} ${tip(ayuda)}</span>
    <b>${valor}</b>
    <span class="st-kpi-prev">${sub || '&nbsp;'}</span>
  </div>`;
}

function crBadgePago(estado) {
  return estado === 'pagado'
    ? '<span class="badge status-approved">Pagado</span>'
    : '<span class="badge cr-pend">Pendiente</span>';
}

function crEstadoPanel(e) {
  const activo = e.modo === 'activo';
  const uc = e.ultima_corrida;
  let detalle = activo ? `Activo desde el ${esc(crFechaHora(e.activo_desde))}.` : 'No sale ningún aviso hasta que lo actives.';
  if (activo && uc && uc.fuera_de_horario) {
    detalle += ` Última revisión ${esc(crHace(uc.ts * 1000))}: fuera del horario de envío, no salió nada.`;
  } else if (activo && uc) {
    detalle += ` Última revisión ${esc(crHace(uc.ts * 1000))}: ${uc.creados} aviso${uc.creados === 1 ? '' : 's'}`
      + `${uc.segundos ? ` y ${uc.segundos} 2º aviso${uc.segundos === 1 ? '' : 's'}` : ''}`
      + `${uc.errores ? `, ${uc.errores} con error` : ''}.`;
  } else if (activo) {
    detalle += ' Todavía no revisó: lo hace a cada hora en punto.';
  }
  if (e.horario) detalle += ` Horario: ${esc(e.horario.texto)}${activo && !e.horario.ahora ? ' (ahora fuera de horario)' : ''}.`;
  const error = uc && uc.error ? `<p class="error" style="margin:8px 0 0;">La última revisión falló: ${esc(uc.error)}</p>` : '';
  return `<div class="panel cr-estado">
    <div class="cr-estado-txt">
      <span class="cr-dot ${activo ? 'on' : ''}"></span>
      <div>
        <b>${activo ? 'Envío automático activo' : 'Envío automático pausado'}
          ${tip(`Cada hora en punto, dentro del horario de envío, se toman los carritos abandonados hace entre 1 y 24 horas, con productos, de gente que aceptó recibir novedades y no compró después. A cada uno le llega la plantilla "${e.plantilla}" desde el número de la empresa, con un botón que abre SU carrito, y se crea el lead en Kommo (etapa CARRITO ABANDONADO TN). A un mismo celular, un aviso cada 7 días (más el 2º aviso de ese carrito, si está activo).`)}</b>
        <span class="hint">${detalle}</span>
        ${error}
      </div>
    </div>
    <button class="${activo ? 'btn-ghost' : 'btn-primary'} btn-sm" onclick="carritosModo('${activo ? 'apagado' : 'activo'}')">
      ${activo ? 'Pausar envíos' : 'Activar envíos'}</button>
  </div>`;
}

/* Barras = avisos enviados por día; línea = compras recuperadas por día. */
function crChart(porDia) {
  if (!porDia || !porDia.some((d) => d.enviados || d.compras)) {
    return '<p class="hint" style="margin:6px 0 0;">Sin avisos en este período.</p>';
  }
  const w = 1000; const h = 180; const padX = 8; const padY = 20;
  const maxE = Math.max(...porDia.map((d) => d.enviados), 1);
  const maxC = Math.max(...porDia.map((d) => d.compras), 1);
  const tope = Math.max(maxE, maxC); // misma escala: son cantidades de la misma gente
  const bw = (w - padX * 2) / porDia.length;
  const alto = (v) => ((h - padY * 2) * v) / tope;
  const barras = porDia.map((d, i) => `<rect x="${(padX + i * bw).toFixed(1)}" y="${(h - padY - alto(d.enviados)).toFixed(1)}"
      width="${Math.max(1, bw - 2).toFixed(1)}" height="${Math.max(0, alto(d.enviados)).toFixed(1)}" rx="1.5" fill="var(--orange)" opacity=".45">
      <title>${esc(d.fecha)}
${d.enviados} aviso(s) · ${d.compras} compra(s) · ${crMoney(d.ingresos)} cobrado</title></rect>`).join('');
  const pts = porDia.map((d, i) => `${(padX + i * bw + bw / 2).toFixed(1)},${(h - padY - alto(d.compras)).toFixed(1)}`).join(' ');
  return `<svg viewBox="0 0 ${w} ${h}" class="st-chart" preserveAspectRatio="none" role="img" aria-label="Avisos y compras por día">
      ${barras}<polyline points="${pts}" fill="none" stroke="var(--green)" stroke-width="2.5" vector-effect="non-scaling-stroke"/>
    </svg>
    <div class="st-chart-legend">
      <span><i class="sw-bar"></i> Avisos enviados (máx ${crNum(maxE)} por día)</span>
      <span><i class="sw-line"></i> Compras recuperadas (máx ${crNum(maxC)} por día)</span>
      <span class="st-chart-dates">${esc(porDia[0].fecha)} → ${esc(porDia[porDia.length - 1].fecha)}</span>
    </div>`;
}

function crTablaVentas(ventas) {
  if (!ventas.length) return '';
  const filas = ventas.map((v) => `<tr>
    <td><b>${esc(v.comprador || '—')}</b></td>
    <td><a href="${esc(v.admin_url)}" target="_blank" rel="noopener">#${esc(v.numero)} ↗</a></td>
    <td class="num">${crMoney(v.total)}</td>
    <td>${crBadgePago(v.estado)}</td>
    <td class="cr-nowrap">${esc(crFechaHora(v.fecha))}<span class="st-prod-sub cr-sub">${esc(crDemora(v.horas_despues))} después del aviso</span></td>
    <td>${v.mismo_carrito ? 'Ese mismo carrito' : 'Otra compra'}${v.tras_segundo ? '<span class="st-prod-sub cr-sub">después del 2º aviso</span>' : ''}</td>
    <td>${v.lead_url ? `<a href="${esc(v.lead_url)}" target="_blank" rel="noopener">Kommo ↗</a>` : ''}</td>
  </tr>`).join('');
  return `<div class="panel" style="margin-bottom:18px;">
    ${panelHead('Ventas recuperadas', 'Pedidos que llegaron hasta 7 días después del aviso, del mismo carrito o de la misma persona (mismo email o celular). Si una persona recibió dos avisos, la compra se le cuenta al más reciente. Los pedidos anulados no cuentan.')}
    <div class="st-block"><table class="st-table cr-table">
      <thead><tr><th>Comprador</th><th>Pedido</th><th class="num">Total</th><th>Pago</th><th>Cuándo</th><th>Qué compró</th><th></th></tr></thead>
      <tbody>${filas}</tbody>
    </table></div>
  </div>`;
}

/* Cada etapa con su mensaje al lado de la misma etapa con el aviso común. */
function crTablaEtapas(filas) {
  if (!filas || !filas.length) return '';
  const celdas = (l) => (l.enviados
    ? `<td class="num">${crNum(l.enviados)}</td>
       <td class="num">${crNum(l.compras)}<span class="st-prod-sub cr-sub">${l.tasa === null ? '' : `${Number(l.tasa).toLocaleString('es-AR', { maximumFractionDigits: 1 })}%`}</span></td>
       <td class="num">${crMoney(l.ingresos)}${l.ingresos_pendientes ? `<span class="st-prod-sub cr-sub">+ ${crMoney(l.ingresos_pendientes)} pendiente</span>` : ''}</td>`
    : '<td class="num cr-muted">—</td><td class="num cr-muted">—</td><td class="num cr-muted">—</td>');
  const cuerpo = filas.map((f) => `<tr><td><b>${esc(f.etiqueta || f.segmento)}</b></td>${celdas(f.propia)}${celdas(f.generica)}</tr>`).join('');
  return `<div class="panel" style="margin-bottom:18px;">
    ${panelHead('Recuperación por etapa', 'Dónde se había quedado cada carrito cuando salió el aviso, y qué pasó según el mensaje que recibió. Compraron = avisos con al menos un pedido, igual que la Conversión de arriba. "Antes de separar por etapa" son los avisos viejos, de los que no se guardó la etapa.')}
    <div class="st-block"><table class="st-table cr-table">
      <thead>
        <tr><th></th><th colspan="3" class="cr-grupo">Con su mensaje</th><th colspan="3" class="cr-grupo">Con el aviso común</th></tr>
        <tr><th>Etapa</th><th class="num">Avisos</th><th class="num">Compraron</th><th class="num">Recuperado</th><th class="num">Avisos</th><th class="num">Compraron</th><th class="num">Recuperado</th></tr>
      </thead>
      <tbody>${cuerpo}</tbody>
    </table></div>
    <p class="hint" style="margin:8px 0 0;">No es un experimento: compara períodos distintos (ojo con el Cyber), y con tan pocos carritos por etapa, 1 o 2 compras de diferencia no alcanzan para decidir nada.</p>
  </div>`;
}

/* ----------------------------- lo que respondieron ----------------------------- */
const CR_TIPO_RESP = { boton: 'tocó el botón', reaccion: 'reaccionó' };
const CR_RESP_MAX = 40;

function crMsg(r) {
  const etiqueta = CR_TIPO_RESP[r.tipo];
  return `<div class="cr-msg">
    <div class="cr-msg-txt">${esc(r.texto || '')}</div>
    <span class="cr-msg-hora">${etiqueta ? `${esc(etiqueta)} · ` : ''}${esc(crFechaHora(r.ts))}</span>
  </div>`;
}

function crRespuestas(d) {
  const wh = (d.estado && d.estado.webhook) || {};
  const respondieron = d.mensajes.filter((m) => m.respondio);
  if (!respondieron.length) return '';
  const head = panelHead('Lo que respondieron',
    'Lo que escribió cada persona después del aviso, tal cual llegó al WhatsApp minorista, para no tener que abrir Kommo. Lo guarda el Worker de Cloudflare con su propio webhook de WhatsApp: Kommo no deja leer el texto de los mensajes por su API. Lo que le contestó el equipo no está acá: WhatsApp sólo nos pasa lo que entra, así que la charla completa sigue en Kommo. Los audios y fotos figuran como [Audio] / [Foto], con su epígrafe si tienen.');

  if (!wh.respuestas) {
    return `<div class="panel" style="margin-bottom:18px;">${head}
      <p class="hint" style="margin:0;">Respondieron ${crNum(respondieron.filter((m) => !m.prueba).length)} en este período, pero el Worker de Cloudflare publicado todavía no guarda el texto. Hay que pegar el worker.js nuevo (repo del theme, backend/lookbook-discounts) y desplegarlo: desde ahí, lo que escriban aparece acá.</p>
    </div>`;
  }

  const ultimo = (m) => m.respuestas[m.respuestas.length - 1].ts;
  const conTexto = respondieron.filter((m) => m.respuestas && m.respuestas.length).sort((a, b) => ultimo(b).localeCompare(ultimo(a)));
  const sinTexto = respondieron.filter((m) => !(m.respuestas && m.respuestas.length));
  const desde = wh.respuestas_desde ? crFechaHora(wh.respuestas_desde).slice(0, 5) : null;

  const tarjetas = conTexto.slice(0, CR_RESP_MAX).map((m) => `<div class="cr-resp">
    <div class="cr-resp-head">
      <div><b>${esc(m.nombre || '—')}</b>${m.prueba ? ' <span class="badge type">Prueba</span>' : ''} <span class="cr-muted">${esc(m.tel || '')}</span>
        <span class="st-prod-sub cr-sub">Carrito ${crMoney(m.total)}${m.productos ? ` · ${esc(m.productos)}` : ''} · aviso del ${esc(crFechaHora(m.ts))}${m.segundo && m.segundo.wa === 'enviado' ? ` · 2º aviso ${esc(crFechaHora(m.segundo.ts))}` : ''}</span>
      </div>
      <div class="cr-resp-acc">
        ${m.compra ? `<a href="${esc(m.compra.admin_url)}" target="_blank" rel="noopener">Compró #${esc(m.compra.numero)}</a> ${crBadgePago(m.compra.estado)}` : '<span class="cr-muted">No compró</span>'}
        ${m.lead_url ? `<a href="${esc(m.lead_url)}" target="_blank" rel="noopener">Contestar en Kommo ↗</a>` : ''}
      </div>
    </div>
    <div class="cr-msgs">${m.respuestas.map(crMsg).join('')}</div>
    ${m.respuestas_mas ? `<p class="hint" style="margin:6px 0 0;">+ ${crNum(m.respuestas_mas)} mensaje${m.respuestas_mas === 1 ? '' : 's'} más: verlos en Kommo.</p>` : ''}
  </div>`).join('');

  const viejos = sinTexto.length ? `<p class="hint" style="margin:${conTexto.length ? '12px' : '0'} 0 0;">
      ${conTexto.length ? 'También respondieron' : 'Respondieron'}, sin el texto guardado: ${sinTexto.map((m) => (m.lead_url
        ? `<a href="${esc(m.lead_url)}" target="_blank" rel="noopener">${esc(m.nombre || m.tel || 'sin nombre')}</a>`
        : esc(m.nombre || m.tel || 'sin nombre'))).join(', ')}.
      ${desde ? `El texto se guarda desde el ${esc(desde)}: lo anterior` : 'Lo que escriban desde ahora va a aparecer acá; lo anterior'} sólo está en Kommo, igual que lo que entra por otro canal (Instagram, otro número).
    </p>` : '';

  return `<div class="panel" style="margin-bottom:18px;">
    ${head}
    ${tarjetas ? `<div class="cr-resps">${tarjetas}</div>` : ''}
    ${conTexto.length > CR_RESP_MAX ? `<p class="hint" style="margin:8px 0 0;">Se muestran las ${CR_RESP_MAX} charlas más nuevas; el resto, filtrando "Respondieron" en la tabla de abajo.</p>` : ''}
    ${viejos}
  </div>`;
}

// Primer mensaje, cortado, para la columna "Respondió" de la tabla.
function crRespCorta(m) {
  if (!m.respuestas || !m.respuestas.length) return '';
  const primero = m.respuestas[0].texto || '';
  const todo = m.respuestas.map((r) => r.texto).join('\n');
  const mas = m.respuestas.length - 1 + (m.respuestas_mas || 0);
  return `<span class="st-prod-sub cr-sub cr-resp-corta" title="${esc(todo)}">“${esc(primero.length > 60 ? `${primero.slice(0, 60)}…` : primero)}”${mas ? ` +${mas}` : ''}</span>`;
}

const CR_FILTROS = {
  todos: { label: 'Todos', ok: () => true },
  compraron: { label: 'Compraron', ok: (m) => !!m.compra },
  respondieron: { label: 'Respondieron', ok: (m) => !!m.respondio },
  nada: { label: 'Sin respuesta ni compra', ok: (m) => m.wa === 'enviado' && !m.prueba && !m.respondio && !m.compra },
  leidos: { label: 'Leídos', ok: (m) => !!((m.lectura && m.lectura.leido) || (m.segundo && m.segundo.lectura && m.segundo.lectura.leido)) },
  no_leidos: { label: 'Entregados sin leer', ok: (m) => !!(m.lectura && m.lectura.entregado && !m.lectura.leido) },
  segundo: { label: 'Con 2º aviso', ok: (m) => !!(m.segundo && m.segundo.wa === 'enviado') },
  pago: { label: 'Pago rechazado', ok: (m) => m.tipo === 'pago' },
  fallidos: { label: 'Fallaron', ok: (m) => m.wa === 'error' || !!(m.lectura && m.lectura.fallo) },
  pruebas: { label: 'Pruebas', ok: (m) => m.prueba },
};

function crPintarMensajes() {
  const cont = document.getElementById('cr-mensajes');
  if (!cont || !crState.data) return;
  const filtro = CR_FILTROS[crState.filtro] || CR_FILTROS.todos;
  const lista = crState.data.mensajes.filter(filtro.ok);
  if (!lista.length) {
    cont.innerHTML = `<p class="hint" style="margin:8px 0 0;">${crState.data.mensajes.length ? 'Ningún aviso con ese filtro.' : 'Todavía no hay avisos en este período.'}</p>`;
    return;
  }
  const wa = (m) => {
    if (m.prueba) return '<span class="badge type">Prueba</span>';
    if (m.wa === 'enviado') return '<span class="badge status-approved">Enviado</span>';
    if (m.wa === 'error') return `<span class="badge cr-err" title="${esc(m.error || '')}">Falló</span>`;
    return '<span class="badge type">Sin enviar</span>';
  };
  const filas = lista.map((m) => `<tr>
    <td><b>${esc(m.nombre || '—')}</b>${m.tipo === 'pago' ? ' <span class="badge cr-pago" title="Intentó pagar y la tarjeta no pasó">Pago rechazado</span>' : ''}<span class="st-prod-sub cr-sub">${esc(m.tel || '')}</span></td>
    <td class="num" title="${esc(m.productos || '')}">${crMoney(m.total)}<span class="st-prod-sub cr-sub">${crNum(m.items)} producto${m.items === 1 ? '' : 's'}</span></td>
    <td class="cr-nowrap">${esc(crFechaHora(m.ts))}${m.segmento && m.segmento !== 'sin_dato' ? `<span class="st-prod-sub cr-sub" title="${esc(m.plantilla || '')}">${esc(m.etapa || m.segmento)}</span>` : ''}</td>
    <td>${wa(m)}${m.wa === 'error' && m.error ? `<span class="st-prod-sub cr-sub cr-err-txt">${esc(m.error)}</span>` : ''}${m.lectura ? `<span class="st-prod-sub cr-sub">${crLectura(m.lectura)}</span>` : ''}</td>
    <td>${crSegundo(m)}</td>
    <td>${m.respondio ? `Sí · ${esc(crFechaHora(m.respondio))}${crRespCorta(m)}` : '<span class="cr-muted">—</span>'}</td>
    <td>${m.compra
      ? `<a href="${esc(m.compra.admin_url)}" target="_blank" rel="noopener">#${esc(m.compra.numero)}</a> ${crMoney(m.compra.total)} ${crBadgePago(m.compra.estado)}`
      : '<span class="cr-muted">—</span>'}</td>
    <td>${m.lead_url ? `<a href="${esc(m.lead_url)}" target="_blank" rel="noopener">Kommo ↗</a>` : ''}</td>
  </tr>`).join('');
  cont.innerHTML = `<div class="st-block"><table class="st-table cr-table">
    <thead><tr><th>Cliente</th><th class="num">Carrito</th><th>Aviso</th><th>WhatsApp</th><th>2º aviso</th><th>Respondió</th><th>Compró</th><th></th></tr></thead>
    <tbody>${filas}</tbody>
  </table></div>
  ${crState.data.mensajes.length >= 300 ? '<p class="hint" style="margin:8px 0 0;">Se muestran los 300 avisos más nuevos del período.</p>' : ''}`;
}

/* --------------------------------- pintar todo --------------------------------- */
function crRender() {
  const d = crState.data;
  const body = document.getElementById('carritos-body');
  if (!body || !d) return;
  const k = d.kpis;
  const meta = d.meta || {};
  const srcMeta = '<span class="src-tag">Meta</span>';

  const avisos = [];
  if (meta.error) avisos.push(`No pude leer las estadísticas de la plantilla en Meta (entregados, leídos, clics): ${meta.error}`);
  if (d.error_ordenes) avisos.push(`No pude leer los pedidos de Tiendanube, así que las compras pueden faltar: ${d.error_ordenes}`);

  const pctEntregados = crPct(k.entregados, meta.sent);
  const pctLeidos = crPct(k.leidos, k.entregados);
  const pctResp = crPct(k.respondieron, k.enviados);

  const mensajes = [
    crKpi('Enviados', crNum(k.enviados), k.pagos ? `${crNum(k.pagos)} de pago rechazado` : 'avisos de carrito abandonado',
      'WhatsApps que salieron sin error en el período (1º aviso o pago rechazado; el 2º aviso va aparte). No cuenta los envíos de prueba.'),
    crKpi('Entregados', crNum(k.entregados), pctEntregados === null ? srcMeta : `${pctEntregados}% de los enviados ${srcMeta}`,
      'Según Meta: llegaron al celular. Meta los informa por día, con algunas horas de demora, y suma también los envíos de prueba.'),
    k.con_lectura
      ? crKpi('Leídos', `${crNum(k.leidos_msg)} de ${crNum(k.con_lectura)}`, `${crPct(k.leidos_msg, k.con_lectura)}% · por mensaje`,
        'Avisos con el "leído" de WhatsApp, contados uno por uno (filtrá "Leídos" en la tabla para ver cuáles). Sólo los que salieron desde que se conectó la lectura por mensaje. Quien tiene apagados los tildes azules no figura aunque lo haya leído.')
      : crKpi('Leídos', crNum(k.leidos), pctLeidos === null ? srcMeta : `${pctLeidos}% de los entregados ${srcMeta}`,
        'Según Meta, total por día. Para ver QUÉ aviso se leyó, conectá la lectura por mensaje en "Ajustes de envío". Quien tiene apagada la confirmación de lectura (los tildes azules) no aparece acá aunque lo haya leído: este número siempre se queda corto.'),
    crKpi('Abrieron su carrito', crNum(k.clics),
      `${k.toques && k.toques > k.clics ? `${crNum(k.toques)} toques en total` : 'tocaron "Ver carrito"'} ${srcMeta}`,
      'Según Meta: personas distintas que tocaron el botón "Ver carrito" del mensaje. Si alguien lo toca varias veces, cuenta una; el total de toques va abajo.'),
    crKpi('2º avisos', crNum(k.segundos), k.segundos ? `${crNum(k.compras_tras_segundo)} compra${k.compras_tras_segundo === 1 ? '' : 's'} después` : (d.estado.config && d.estado.config.segundo.activo ? 'activo' : 'apagado'),
      'Segundos WhatsApps que salieron a quien no compró ni respondió el primero. "Compras después" = pedidos que llegaron después del 2º aviso: es lo que dice si el 2º suma o sólo molesta.'),
    crKpi('Fallidos', crNum(k.fallidos), k.fallidos ? 'ver el motivo en la tabla' : 'ninguno',
      'Avisos que WhatsApp rechazó al enviarlos (número inválido, plantilla pausada, etc.). El lead en Kommo se crea igual.'),
  ].join('');

  const resultados = [
    crKpi('Respondieron', crNum(k.respondieron), pctResp === null ? 'escribieron después del aviso' : `${pctResp}% de los avisos`,
      'Clientes que escribieron después del aviso, hasta 7 días después: los mensajes que Kommo engancha al lead o al contacto del aviso, más los que llegaron directo al WhatsApp minorista (ver "Lo que respondieron").'),
    crKpi('Compraron', crNum(k.compras), k.compras ? `${k.mismo_carrito} ${k.mismo_carrito === 1 ? 'terminó' : 'terminaron'} ese mismo carrito` : '&nbsp;',
      'Pedidos hasta 7 días después del aviso, de la misma persona (email o celular). "Ese mismo carrito" = el pedido es el carrito que se avisó.'),
    crKpi('Recuperado', crMoney(k.ingresos), k.ingresos_pendientes ? `+ ${crMoney(k.ingresos_pendientes)} pendiente de pago` : 'pedidos pagados',
      'Plata cobrada de esas compras. Lo que está pendiente (transferencia sin acreditar, por ejemplo) va aparte hasta que se pague.'),
    crKpi('Conversión', k.tasa === null ? '—' : `${Number(k.tasa).toLocaleString('es-AR', { maximumFractionDigits: 1 })}%`,
      'de los avisos terminó en compra', 'Personas que compraron dividido avisos enviados.'),
  ].join('');

  body.innerHTML = `
    ${crEstadoPanel(d.estado)}
    ${crAjustes(d.estado)}

    <div class="st-range"><b>${esc(d.rango.desde)} → ${esc(d.rango.hasta)}</b><span>${d.rango.dias} días</span></div>

    ${avisos.length ? `<div class="st-avisos"><b>${icon('info')} Ojo con estos números</b>
      <ul>${avisos.map((a) => `<li>${esc(a)}</li>`).join('')}</ul></div>` : ''}

    <h4 class="cr-h">Mensajes</h4>
    <div class="st-kpis">${mensajes}</div>
    <h4 class="cr-h">Resultados</h4>
    <div class="st-kpis">${resultados}</div>

    ${crRespuestas(d)}

    <div class="panel" style="margin-bottom:18px;">
      ${panelHead('Día por día', 'Las barras son los avisos que salieron cada día; la línea, las compras recuperadas de esos avisos, en el día en que se hizo el pedido.')}
      ${crChart(d.por_dia)}
    </div>

    ${crTablaEtapas(d.por_etapa)}

    ${crTablaVentas(d.ventas)}

    <div class="panel">
      ${panelHead('Avisos enviados', 'Uno por carrito abandonado. En "Respondió" va el primer mensaje de la persona (pasá el mouse para verlos todos); la charla completa está en "Lo que respondieron" y en Kommo.',
        `<select class="input cr-filtro" onchange="carritosFiltrar(this.value)">
          ${Object.entries(CR_FILTROS).map(([id, f]) => `<option value="${id}"${crState.filtro === id ? ' selected' : ''}>${esc(f.label)}</option>`).join('')}
        </select>`)}
      <div id="cr-mensajes"></div>
    </div>`;
  crPintarMensajes();
}

window.carritosCargar = carritosCargar;

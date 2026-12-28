const path = require('path');
const crypto = require('crypto');
const express = require('express');
const multer = require('multer');
const config = require('./config');
const pool = require('./db');
const { seedCalendar, calendarIsEmpty } = require('./calendar');
const { generateForSlot, VALID_TEMPLATES, regenerateSlide, correctPiece } = require('../scripts/generate-daily');
const { generateDaily } = require('../scripts/generate-daily');
const { publishAssetById, publishDailyAuto, getPublishQueueStatus, cancelQueuedForAsset, cancelQueuedForCalendar } = require('./publishService');
const { syncPostInsights, analyzePerformance } = require('./insights');
const { getBrandProfile } = require('./brandProfile');
const { uploadAsset } = require('./storage');
const works = require('./works');
const teamPortal = require('./teamPortal');
const teamUsers = require('./teamUsers');
const ownerSession = require('./ownerSession');
const styleService = require('./styleService');
const { importDriveFolder } = require('./driveService');
const { analyzeAccountPerformance } = require('./accountAnalyzer');
const { hasGemini, buildVideoPrompt, buildVideoPromptSet, analyzeSectionFunnel } = require('./ai');
const { sectionReport } = require('./sectionAnalysis');
const { buildSectionReportHtml } = require('./sectionReportHtml');
const { transcribeVideo } = require('./transcribe');
const { getWholesaleSettings, saveWholesaleSettings } = require('./wholesale');
const { syncCompanyInfo, getCompanyFacts } = require('./companyInfo');
const { listCommercialDates } = require('./commercialDates');
const { notifyPublishResult, notifyWeeklyReport } = require('./notifier');
const { generateMonthlyPlan, regenerateSlotTopic, getPlan, nextPlannableMonth } = require('./planner');
const { buildInterest } = require('./productInterest');
const { getRails, getRailsConfig, saveRailsConfig, validateConfig, buildPayload,
  invalidate: invalidateRails, RULES, SPECIAL_RULES, SLOT_IDS, LAYOUTS, getMasVendidos } = require('./homeRails');
const flashSale = require('./flashSale');
const comboDiscount = require('./comboDiscount');
const cartRecovery = require('./cartRecovery');
const asistenteWeb = require('./asistenteWeb');
const homeBlocks = require('./homeBlocks');
const storeMedia = require('./storeMedia');
const navMenu = require('./navMenu');
const navAssets = require('./navAssets');
const benefits = require('./benefits');
const precioVista = require('./precioVista');
const envioFlex = require('./envioFlex');
const equivalenteMinorista = require('./equivalenteMinorista');
const feedChatgpt = require('./feedChatgpt');
const metaPausa = require('./metaPausa');
const homeBlocksAssets = require('./homeBlocksAssets');
const homePlan = require('./homePlan');
const homeCopy = require('./homeCopy');
const photoIdeas = require('./photoIdeas');
const searchAnalytics = require('./searchAnalytics');
const storeHome = require('./storeHome');
const storeCategories = require('./storeCategories');
const whatsappChannel = require('./whatsappChannel');
const whatsappVisual = require('./whatsappVisual');
const storyChain = require('./storyChain');
const emailRutas = require('./email/rutas');
const emailCampanas = require('./email/campanas');

const app = express();
// El aviso de rebotes del servicio de mail viene firmado sobre el texto exacto.
app.use(express.json({ limit: '2mb', verify: (req, _res, buf) => { if (req.originalUrl.startsWith('/api/email/webhook/')) req.rawBody = buf; } }));
app.use(['/api/login', '/api/team'], (_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });

/* ----------------------- Login del panel ----------------------- */
// Si DASHBOARD_PASSWORD está seteada, todo el panel y la API piden sesión
// (cookie firmada, stateless). Sin la variable, se comporta como antes (abierto).
function hasValidSession(req) {
  return ownerSession.verifyToken(ownerSession.readToken(req));
}

const ownerAttempts = new Map();
app.post('/api/login', (req, res) => {
  if (!config.dashboardPassword) return res.json({ ok: true });
  const ip = req.socket.remoteAddress || 'desconocida';
  const attempt = ownerAttempts.get(ip);
  const now = Date.now();
  if (attempt && attempt.until > now && attempt.count >= 8) {
    return res.status(429).json({ error: 'Demasiados intentos. Probá de nuevo en 10 minutos.' });
  }
  const { password } = req.body || {};
  if (!password || password !== config.dashboardPassword) {
    ownerAttempts.set(ip, { count: (attempt && attempt.until > now ? attempt.count : 0) + 1, until: now + 10 * 60_000 });
    return res.status(401).json({ error: 'Contraseña incorrecta.' });
  }
  ownerAttempts.delete(ip);
  res.setHeader('Set-Cookie', [
    ownerSession.cookie(ownerSession.createToken()),
    teamPortal.cookieDeSalida(), teamUsers.clearCookie(),
  ]);
  res.json({ ok: true });
});

app.use(async (req, res, next) => {
  if (!config.dashboardPassword) return next();
  // Las llama la TIENDA (otro dominio), no el panel: no pueden pedir sesión.
  // /api/home/rails es de sólo lectura y devuelve lo mismo que ya se ve en la
  // vidriera pública (nombre, foto, precio y stock), así que no expone nada.
  // /api/tiendanube/oauth/callback lo llama TIENDANUBE redirigiendo al dueño
  // de la tienda: tampoco puede pedir sesión del panel. Va protegido con su
  // propio "state" de un solo uso (ver más abajo).
  const open = ['/health', '/api/health', '/api/login', '/login.html', '/favicon.ico',
    '/api/leads/click', '/api/home/rails', '/api/home/products', '/api/search/chips', '/api/search', '/api/tiendanube/oauth/callback',
    // El estilo del menú lo pide la TIENDA en todas sus páginas. Es de sólo
    // lectura y devuelve lo que ya se ve en el menú: colores y globitos.
    '/api/nav/style',
    // Precios a la vista (sin compra) de los mayoristas: los pide la ficha y la
    // grilla de la tienda. Sólo lectura: id de producto → precio que ya se ve.
    '/api/precio-vista',
    // Días que sale el Envío Flex y su hora de corte: los piden la tienda, el
    // checkout y el asistente IA. Sólo lectura. Se guarda en /panel, con sesión.
    '/api/envio-flex',
    // La ficha mayorista pregunta si hay una versión por unidad del producto.
    // Sólo lectura: devuelve un producto minorista publicado (nombre, link, foto, precio).
    '/api/minorista',
    // Página "Más vendidos" de la tienda: lo más vendido en 30 días. Sólo
    // lectura, las mismas tarjetas que el riel del home (nombre, foto, precio).
    '/api/mas-vendidos',
    // Archivo de productos que lee ChatGPT. Sólo lectura: lo mismo que ya se ve
    // en cada ficha (nombre, foto, precio y si hay stock, sin las cantidades).
    '/feeds/chatgpt-productos.csv',
    // Portal del equipo: la pantalla de ingreso y su hoja de estilos. No exponen
    // nada — son el formulario de login y CSS. Ver src/teamPortal.js.
    '/equipo.html', '/equipo.js', '/works-panel.js', '/dashboard.css', '/api/team/login', '/api/team/user-login'];
  // Los mails enviados: abrir, tocar un link, darse de baja. Y los avisos (firmados)
  // del servicio de envío. Ver src/email/rutas.js.
  if (req.path.startsWith('/e/') || req.path.startsWith('/api/email/webhook/')) return next();
  if (open.includes(req.path) || req.path.startsWith('/api/cron/')) return next(); // cron tiene su propio secret
  // La ficha de producto MAYORISTA (otro dominio) pide sus trabajos: sólo lectura
  // y devuelve fotos que ya son públicas en la vidriera. Ver src/works.js.
  if (req.method === 'GET' && req.path.startsWith('/api/works/product/')) return next();
  if (hasValidSession(req)) return next(); // el dueño: acceso total

  const user = await teamUsers.sessionFor(req).catch(() => null);
  if (user) {
    if (['/api/team/session', '/api/team/logout', '/api/team/password'].includes(req.path)) return next();
    if (teamUsers.allows(user, req.method, req.path)) {
      return ['GET', 'HEAD'].includes(req.method) ? next() : sameOrigin(req, res, next);
    }
    if (req.path.startsWith('/api/')) return res.status(403).json({ error: user.must_change_password
      ? 'Cambiá tu contraseña temporal antes de usar el portal.' : 'Tu acceso no incluye esta sección.' });
    return res.redirect('/equipo.html');
  }

  /* PORTAL DEL EQUIPO. Segunda contraseña, con permisos acotados a las secciones
     que el dueño haya tildado. Denegar por defecto: lo que no está explícitamente
     permitido no pasa — incluidas las ofertas flash, que escriben precios reales.
     Ver src/teamPortal.js. */
  const team = await teamPortal.sessionFor(req).catch(() => null);
  if (team) {
    if (req.path === '/api/team/session' || req.path === '/api/team/logout') return next();
    if (teamPortal.permite(team, req.method, req.path)) {
      return ['GET', 'HEAD'].includes(req.method) ? next() : sameOrigin(req, res, next);
    }
    if (req.path.startsWith('/api/')) {
      return res.status(403).json({ error: 'Tu acceso no incluye esta sección.' });
    }
    return res.redirect('/equipo.html'); // no lo mandamos al panel del dueño
  }

  if (req.path.startsWith('/api/')) return res.status(401).json({ error: 'Sesión requerida.', needLogin: true });
  return res.redirect('/login.html');
});

app.use(emailRutas.publicas);
app.use(emailRutas.privadas);
app.use(express.static(path.join(__dirname, '..', 'public')));

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });
const uploadVideo = multer({ storage: multer.memoryStorage(), limits: { fileSize: 120 * 1024 * 1024 } });

// Envuelve handlers async para que cualquier rechazo caiga en el middleware de errores
// (evita 500s "colgados" y promesas sin manejar).
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

function intParam(value) {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : null;
}

/**
 * Lista de ids de producto elegidos a mano. Acepta la forma nueva (`product_ids`) y la
 * vieja (`product_id`, un solo producto) para no romper nada que ya esté guardado.
 * Máximo 4: es lo que entra en una pieza sin que ninguna prenda quede de adorno.
 */
function idListParam(lista, uno) {
  const arr = Array.isArray(lista) ? lista : (lista === undefined && uno ? [uno] : []);
  return [...new Set(arr.map(Number).filter((n) => Number.isInteger(n) && n > 0))].slice(0, 4);
}

function textOrNull(value) {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const s = String(value).trim();
  return s || null;
}

function boolOrNull(value) {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value === 'boolean') return value;
  return ['1', 'true', 'yes', 'si', 'sí', 'on'].includes(String(value).toLowerCase());
}

function assertOneOf(name, value, allowed) {
  if (value === undefined || value === null) return;
  if (!allowed.includes(value)) {
    const err = new Error(`${name} inválido. Valores permitidos: ${allowed.join(', ')}`);
    err.status = 400;
    throw err;
  }
}

function assertDate(value) {
  if (value === undefined || value === null) return;
  const valid = /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(new Date(`${value}T00:00:00Z`).getTime())
    && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
  if (!valid) {
    const err = new Error('scheduled_date inválida. Usá formato YYYY-MM-DD.');
    err.status = 400;
    throw err;
  }
}

function assertTime(value) {
  if (value === undefined || value === null) return;
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) {
    const err = new Error('scheduled_time inválida. Usá formato HH:MM (00:00 a 23:59).');
    err.status = 400;
    throw err;
  }
}

app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, '..', 'public', 'dashboard.html'));
});

// Qué commit está corriendo y desde cuándo. Render expone RENDER_GIT_COMMIT en el
// entorno del servicio; si no está (corriendo local), queda 'local'.
// Existe porque después de pushear no había forma de saber si Render ya había
// desplegado: todo lo que cambia en el panel (estáticos y /api/config) está detrás
// del login, y /api/health no decía qué versión servía. Con esto se confirma un
// deploy desde afuera, sin iniciar sesión.
const BUILD = {
  commit: (process.env.RENDER_GIT_COMMIT || 'local').slice(0, 7),
  branch: process.env.RENDER_GIT_BRANCH || null,
  startedAt: new Date().toISOString(),
};

// --- Health check (Render y monitoreo) ---
app.get(['/health', '/api/health'], wrap(async (req, res) => {
  let db = 'ok';
  try { await pool.query('SELECT 1'); } catch (e) { db = 'error: ' + e.message; }
  res.json({
    ok: db === 'ok',
    db,
    ai: hasGemini() ? 'gemini' : (config.groq.apiKey ? 'groq' : 'none'),
    aiImages: config.ai.useAiImages,
    timezone: config.timezone,
    metaApi: config.meta.apiVersion,
    time: new Date().toISOString(),
    build: BUILD,
  });
}));

// --- Config para el panel (qué está activo) ---
app.get('/api/config', wrap(async (req, res) => {
  const { currentImagePriceUsd } = require('./ai');
  // Antigüedad del catálogo en la barra superior. Existe por un bug real (ago-2026):
  // el token de Tiendanube guardado en GitHub Actions venció y el sync horario de
  // precios/stock falló 9 días seguidos SIN QUE SE VIERA EN NINGÚN LADO — el panel
  // seguía mostrando el stock viejo y había que sincronizar a mano. Un chip que se
  // pone en naranja pasadas unas horas convierte una falla silenciosa en una visible.
  let sincronizado = null;
  try {
    const { rows } = await pool.query('SELECT max(synced_at) AS ultimo FROM products_cache');
    sincronizado = (rows[0] && rows[0].ultimo) || null;
  } catch (_) { /* si la DB no responde, el chip simplemente no aparece */ }

  res.json({
    ai: hasGemini() ? 'gemini' : (config.groq.apiKey ? 'groq' : 'none'),
    aiImages: config.ai.useAiImages,
    // Precio estimado por imagen IA del modelo configurado: el panel lo muestra
    // ANTES de generar. El copy/plan es gratis (tier free de Gemini/Groq).
    imageCostUsd: currentImagePriceUsd(),
    geminiReady: hasGemini(),
    autoPublishPillars: config.meta.autoPublishPillars,
    metaReady: Boolean(config.meta.igUserId && config.meta.pageAccessToken),
    timezone: config.timezone,
    brand: config.brand.name,
    catalogo: {
      sincronizado,
      minutos: sincronizado ? Math.round((Date.now() - new Date(sincronizado).getTime()) / 60000) : null,
    },
  });
}));

/* ----------------------- Cron (GitHub Actions) ----------------------- */
function authCron(req, res, next) {
  const authHeader = req.headers['authorization'];
  const cronHeader = req.headers['x-cron-secret'];
  const token = authHeader && authHeader.startsWith('Bearer ') ? authHeader.slice(7) : cronHeader;
  if (!token || token !== config.cronSecret) {
    return res.status(401).json({ error: 'Acceso no autorizado. CRON_SECRET inválido.' });
  }
  next();
}

app.post('/api/cron/generate-daily', authCron, wrap(async (req, res) => {
  // Red de seguridad: si el contador de una oferta flash venció, restaura precios.
  // (El camino principal es perezoso, al leer el home; esto cubre el caso de que
  // nadie visite la tienda justo cuando vence.)
  await flashSale.maybeAutoEnd().catch((e) => console.error('[flash] auto-end cron:', e.message));
  res.json({ ok: true, ...(await generateDaily()) });
}));

app.post('/api/cron/publish-daily', authCron, wrap(async (req, res) => {
  const result = await publishDailyAuto();
  await notifyPublishResult(result).catch(() => {});
  res.json({ ok: true, ...result });
}));

app.post('/api/cron/sync-insights', authCron, wrap(async (req, res) => {
  await syncPostInsights();
  const report = await analyzePerformance().catch(() => null);
  if (report) await notifyWeeklyReport(report).catch(() => {});
  res.json({ ok: true });
}));

// Refresca los datos verificados de la empresa desde la web oficial (cron semanal).
app.post('/api/cron/sync-company-info', authCron, wrap(async (req, res) => {
  res.json({ ok: true, ...(await syncCompanyInfo()) });
}));

app.get('/api/publish-queue', wrap(async (req, res) => {
  res.json(await getPublishQueueStatus({ limit: req.query.limit }));
}));

// Tareas en segundo plano, para el panel: qué está procesándose ahora mismo
// (videos de Reels que renderiza GitHub Actions, subtítulos en cola, cola de
// publicación). El frontend lo pollea y muestra un indicador en la barra superior.
app.get('/api/background-tasks', wrap(async (req, res) => {
  const [reels, edits, publish] = await Promise.all([
    pool.query(
      `SELECT a.id, c.scheduled_date, c.theme_title, c.pillar_detail
       FROM generated_assets a JOIN content_calendar c ON c.id = a.calendar_id
       WHERE c.post_type = 'reel' AND a.video_path IS NULL AND a.status NOT IN ('discarded')
       ORDER BY c.scheduled_date LIMIT 20`
    ),
    pool.query(
      `SELECT a.id, a.edit_status, c.scheduled_date, c.theme_title, c.pillar_detail
       FROM generated_assets a JOIN content_calendar c ON c.id = a.calendar_id
       WHERE a.edit_status IN ('queued', 'processing')
       ORDER BY a.updated_at DESC LIMIT 20`
    ),
    getPublishQueueStatus({ limit: 10 }),
  ]);
  // Videos que Veo está generando ahora mismo (tardan 1-4 min).
  const videos = await pool.query(
    `SELECT v.id, v.asset_id, v.status, v.quality, v.est_cost_usd, v.created_at, v.product_names,
            c.theme_title, c.pillar_detail
     FROM video_jobs v
     LEFT JOIN generated_assets a ON a.id = v.asset_id
     LEFT JOIN content_calendar c ON c.id = a.calendar_id
     WHERE v.status = 'running' ORDER BY v.id DESC LIMIT 10`
  ).catch(() => ({ rows: [] })); // tabla nueva: si todavía no migraron, no rompe el panel
  const summary = publish.summary || {};
  const publishActive = (summary.queued || 0) + (summary.processing || 0);
  res.json({
    // Reels sin video: ya no son una tarea automática (esperan que subas el video
    // generado en Gemini/Veo), así que no cuentan como "en proceso".
    reels: reels.rows,
    edits: edits.rows,
    videos: videos.rows,
    publish,
    active: edits.rows.length + publishActive + videos.rows.length,
    failed: summary.failed || 0,
  });
}));

// Check liviano para que el cron de GitHub Actions (cada 30 min) no gaste minutos
// instalando dependencias cuando no hay nada que renderizar.
// OJO: los Reels ya NO se auto-renderizan desde la imagen (el video estático con
// zoom no se publica más) — sólo cuentan las ediciones de subtítulos encoladas.
app.get('/api/cron/has-pending-renders', authCron, wrap(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT (SELECT COUNT(*) FROM generated_assets
             WHERE edit_status = 'queued' AND video_path IS NOT NULL)::int AS edits`
  );
  const { edits } = rows[0];
  res.json({ pending: edits > 0, reels: 0, edits });
}));

/* ----------------------- Calendario ----------------------- */
app.get('/api/calendar', wrap(async (req, res) => {
  const days = Math.min(Number(req.query.days || 14), 70);
  // Días hacia atrás: nada se borra de la base cuando una pieza no se publica
  // (por ej. se pasó la ventana horaria) — sólo queda fuera de la vista por defecto
  // porque normalmente sólo interesa hoy en adelante. Con `back` se puede pedir
  // días anteriores sin costo extra: es la misma fila que ya estaba guardada.
  const back = Math.min(Math.max(Number(req.query.back) || 0, 0), 90);

  // Sólo sembramos si el calendario está vacío (no en cada carga: eso era lento).
  if (await calendarIsEmpty()) await seedCalendar(days);

  const { rows } = await pool.query(
    `SELECT c.*,
            a.id as asset_id, a.product_id, a.caption, a.hashtags, a.cta, a.image_path, a.video_path,
            a.meta_post_id, a.status as asset_status, a.format as asset_format, a.slides, a.slides_meta,
            a.edited_video_path, a.edit_status, a.voiceover_path, a.est_cost_usd, a.gen_model, a.qa_notes, a.sticker,
            p.name as product_name, p.image_url as product_image_url, p.price as product_price, p.stock as product_stock,
            fp.name as forced_product_name, fp.image_url as forced_product_image_url,
            COALESCE(fps.items, '[]'::json) AS forced_products,
            COALESCE(cd.events, '[]'::json) AS commercial_dates,
            pq.status as queue_status, pq.last_error as queue_error
     FROM content_calendar c
     LEFT JOIN LATERAL (
       -- Preferí la última versión NO descartada; sólo si TODAS están descartadas
       -- mostramos la descartada (para poder regenerar). Antes tomaba la última por id
       -- sin filtrar y un descarte tapaba la versión buena.
       SELECT * FROM generated_assets WHERE calendar_id = c.id
       ORDER BY (status <> 'discarded') DESC, id DESC LIMIT 1
     ) a ON true
     LEFT JOIN products_cache p ON p.id = a.product_id
     LEFT JOIN products_cache fp ON fp.id = c.forced_product_id
     -- Los productos elegidos a mano, EN ORDEN: el panel los dibuja como fichitas y el
     -- generador usa el primero como protagonista.
     LEFT JOIN LATERAL (
       SELECT json_agg(json_build_object('id', pc.id, 'name', pc.name, 'image_url', pc.image_url)
                       ORDER BY t.ord) AS items
         FROM jsonb_array_elements_text(COALESCE(c.forced_product_ids, '[]'::jsonb)) WITH ORDINALITY AS t(pid, ord)
         JOIN products_cache pc ON pc.id = t.pid::bigint
     ) fps ON true
     LEFT JOIN LATERAL (
       SELECT json_agg(json_build_object(
         'id', d.id,
         'event_date', d.event_date,
         'title', d.title,
         'category', d.category,
         'angle', d.angle,
         'priority', d.priority,
         'source', d.source
       ) ORDER BY d.priority DESC, d.id) AS events
       FROM commercial_dates d
       WHERE d.event_date = c.scheduled_date
     ) cd ON true
     LEFT JOIN LATERAL (
       SELECT status, last_error FROM publish_queue WHERE asset_id = a.id ORDER BY id DESC LIMIT 1
     ) pq ON true
     WHERE c.scheduled_date >= CURRENT_DATE - ($2 || ' days')::interval
       AND c.scheduled_date < CURRENT_DATE + ($1 || ' days')::interval
     ORDER BY c.scheduled_date ASC, c.id ASC
     LIMIT 500`,
    [days, back]
  );
  res.json(rows);
}));

// Re-siembra manual del calendario.
app.post('/api/calendar/seed', wrap(async (req, res) => {
  const days = Math.min(Number(req.body && req.body.days) || 14, 70);
  const inserted = await seedCalendar(days);
  res.json({ ok: true, inserted: inserted.length });
}));

// Guion de grabación de un Reel. La generación diaria prepara los próximos
// siete días; este botón permite crear o rehacer el de un slot recién agregado.
app.post('/api/calendar/:id/reel-brief', wrap(async (req, res) => {
  const id = intParam(req.params.id);
  if (!id) return res.status(400).json({ error: 'id inválido' });
  const brief = await require('./reelBrief').generateReelBrief(id, { force: true });
  res.json({ ok: true, brief });
}));

/* Forma del carrusel y modo de arte guardados EN EL SLOT (no sólo en la regeneración de
   turno): cualquier valor que no sea uno de los conocidos vuelve a "automático" (null). */
const carouselStyleParam = (v) => (['continuo', 'clasico'].includes(v) ? v : null);
const artModeParam = (v) => (['generativa', 'foto', 'tipografica'].includes(v) ? v : null);

app.post('/api/calendar', wrap(async (req, res) => {
  const body = req.body || {};
  const scheduledDate = textOrNull(body.scheduled_date);
  const postType = textOrNull(body.post_type) || 'feed';
  const format = textOrNull(body.format) || (postType === 'feed' ? 'feed' : 'story');
  const pillar = textOrNull(body.pillar) || 'producto';
  const automationLevel = textOrNull(body.automation_level) || 'auto';
  const status = textOrNull(body.status) || (pillar === 'repost' ? 'skipped' : 'pending');
  const scheduledTime = textOrNull(body.scheduled_time);

  assertDate(scheduledDate);
  assertTime(scheduledTime);
  assertOneOf('post_type', postType, ['feed', 'story', 'reel']);
  assertOneOf('format', format, ['feed', 'story']);
  assertOneOf('automation_level', automationLevel, ['auto', 'semi']);
  assertOneOf('status', status, ['pending', 'draft', 'approved', 'published', 'skipped']);

  if (!scheduledDate) return res.status(400).json({ error: 'Falta scheduled_date.' });
  // Productos elegidos a mano: el panel manda la lista; el primero queda además en
  // forced_product_id, que es el que leen las piezas viejas y el protagonista de la nueva.
  const productIds = idListParam(body.product_ids, body.product_id);
  const forcedProductId = productIds[0] || null;
  const { rows } = await pool.query(
    `INSERT INTO content_calendar
       (scheduled_date, platform, post_type, format, pillar, pillar_detail, automation_level,
        interaction_hint, scheduled_time, theme_title, carousel, status, origin, forced_product_id,
        forced_product_ids, visual_brief, show_labels, carousel_style, art_mode)
     VALUES ($1, 'instagram', $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'manual', $12, $13, $14, $15, $16, $17)
     RETURNING *`,
    [
      scheduledDate,
      postType,
      format,
      pillar,
      textOrNull(body.pillar_detail),
      automationLevel,
      textOrNull(body.interaction_hint),
      scheduledTime,
      textOrNull(body.theme_title),
      Boolean(boolOrNull(body.carousel)),
      status,
      forcedProductId,
      JSON.stringify(productIds),
      textOrNull(body.visual_brief),
      Boolean(boolOrNull(body.show_labels)),
      carouselStyleParam(body.carousel_style),
      artModeParam(body.art_mode),
    ]
  );
  res.json({ ok: true, slot: rows[0] });
}));

app.patch('/api/calendar/:calendarId', wrap(async (req, res) => {
  const id = intParam(req.params.calendarId);
  if (!id) return res.status(400).json({ error: 'calendarId inválido' });
  const body = req.body || {};

  const values = {
    scheduled_date: textOrNull(body.scheduled_date),
    post_type: textOrNull(body.post_type),
    format: textOrNull(body.format),
    pillar: textOrNull(body.pillar),
    pillar_detail: textOrNull(body.pillar_detail),
    automation_level: textOrNull(body.automation_level),
    interaction_hint: textOrNull(body.interaction_hint),
    scheduled_time: textOrNull(body.scheduled_time),
    theme_title: textOrNull(body.theme_title),
    status: textOrNull(body.status),
    carousel: boolOrNull(body.carousel),
    objective: textOrNull(body.objective),
    // undefined = no tocar; null/vacío = desfijar el producto; número = fijarlo.
    forced_product_id: body.product_ids === undefined && body.product_id === undefined
      ? undefined
      : (idListParam(body.product_ids, body.product_id)[0] || null),
    forced_product_ids: body.product_ids === undefined && body.product_id === undefined
      ? undefined
      : JSON.stringify(idListParam(body.product_ids, body.product_id)),
    visual_brief: body.visual_brief === undefined ? undefined : (textOrNull(body.visual_brief) || null),
    show_labels: body.show_labels === undefined ? undefined : Boolean(boolOrNull(body.show_labels)),
    // Forma y arte fijados al slot: '' o null los vuelve a "automático".
    carousel_style: body.carousel_style === undefined ? undefined : carouselStyleParam(body.carousel_style),
    art_mode: body.art_mode === undefined ? undefined : artModeParam(body.art_mode),
  };

  assertDate(values.scheduled_date);
  assertTime(values.scheduled_time);
  assertOneOf('post_type', values.post_type, ['feed', 'story', 'reel']);
  assertOneOf('format', values.format, ['feed', 'story']);
  assertOneOf('automation_level', values.automation_level, ['auto', 'semi']);
  assertOneOf('status', values.status, ['pending', 'draft', 'approved', 'published', 'skipped']);
  assertOneOf('objective', values.objective, ['venta', 'trafico', 'confianza', 'comunidad']);

  const allowed = Object.keys(values).filter((key) => values[key] !== undefined);
  if (!allowed.length) return res.status(400).json({ error: 'No hay campos para actualizar.' });
  const sets = allowed.map((key, i) => `${key} = $${i + 2}`);
  if (allowed.some((key) => ['post_type', 'pillar', 'pillar_detail', 'theme_title', 'objective', 'forced_product_id', 'forced_product_ids'].includes(key))) {
    sets.push('reel_brief = NULL', 'reel_brief_updated_at = NULL');
    sets.push("origin = 'manual'");
  }
  const params = [id, ...allowed.map((key) => values[key])];
  const { rows } = await pool.query(
    `UPDATE content_calendar SET ${sets.join(', ')} WHERE id = $1 RETURNING *`,
    params
  );
  if (!rows[0]) return res.status(404).json({ error: 'No existe ese slot de calendario.' });
  // Pausar el slot (skipped) cancela cualquier publicación pendiente de sus piezas.
  if (values.status === 'skipped') await cancelQueuedForCalendar(id).catch(() => {});
  res.json({ ok: true, slot: rows[0] });
}));

// Google Analytics de la tienda (cache 1 h: GA no hace falta consultarlo en cada carga).
let gaCache = { data: null, at: 0 };
app.get('/api/analytics/summary', wrap(async (req, res) => {
  const { topViewedWithRealSales, isEnabled } = require('./analytics');
  if (!isEnabled()) return res.json({ enabled: false });
  if (!gaCache.data || Date.now() - gaCache.at > 60 * 60 * 1000) {
    gaCache = { data: await topViewedWithRealSales(pool), at: Date.now() };
  }
  res.json({ enabled: true, ...gaCache.data });
}));

// Vistas de producto (Google Analytics) desglosadas Mayorista vs Minorista, para
// comparar qué mira el público en cada sección de la tienda. Cache 1h como el resto.
let segmentViewsCache = { data: null, at: 0 };
app.get('/api/analytics/views-by-segment', wrap(async (req, res) => {
  const { productViewsBySegment, isEnabled } = require('./analytics');
  if (!isEnabled()) return res.json({ enabled: false });
  if (!segmentViewsCache.data || Date.now() - segmentViewsCache.at > 60 * 60 * 1000) {
    segmentViewsCache = { data: await productViewsBySegment(pool), at: Date.now() };
  }
  if (!segmentViewsCache.data) return res.json({ enabled: false });
  res.json({ enabled: true, ...segmentViewsCache.data });
}));

/* ===================== ESTADÍSTICAS DE LA TIENDA =====================
 * La sección completa: visitas, pedidos reales, conversión, embudo, productos y
 * clientes, por el rango de fechas que se pida y comparado contra el período
 * anterior. Ver src/storeMetrics.js (de dónde sale cada número) y
 * src/storeReportHtml.js (el informe descargable).
 * ==================================================================== */

app.get('/api/store/metrics', wrap(async (req, res) => {
  const { cachedStoreReport } = require('./storeMetrics');
  res.json(await cachedStoreReport({
    preset: req.query.preset,
    from: req.query.from,
    to: req.query.to,
    compare: req.query.compare,
    force: req.query.force === '1',
  }));
}));

// Informe descargable: un solo HTML, sin nada externo, listo para mandar o imprimir a PDF.
app.get('/api/store/metrics/export', wrap(async (req, res) => {
  const { cachedStoreReport } = require('./storeMetrics');
  const { buildStoreReportHtml } = require('./storeReportHtml');
  const rep = await cachedStoreReport(req.query);
  const nombre = `estadisticas-tienda-${rep.rango.from}_${rep.rango.to}.html`;
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${nombre}"`);
  res.send(buildStoreReportHtml(rep, { todos: req.query.todos === '1' }));
}));

// De dónde salió cada consulta de WhatsApp del período: qué botón se tocó, en qué
// página estaba, qué producto miraba, de qué campaña vino y a qué hora. Lo abre el
// modal de las tarjetas "Consultas mayoristas/minoristas".
app.get('/api/store/leads', wrap(async (req, res) => {
  const { leadDetail } = require('./storeMetrics');
  res.json(await leadDetail({
    from: req.query.from,
    to: req.query.to,
    preset: req.query.preset,
    tipo: req.query.tipo,
    compare: req.query.compare,
  }));
}));

// Traer los pedidos nuevos de Tiendanube (botón "Actualizar" de la sección).
app.post('/api/store/sync-orders', wrap(async (req, res) => {
  const { syncOrders } = require('../scripts/sync-orders');
  const dias = Number((req.body || {}).dias);
  const r = await syncOrders({ dias: Number.isFinite(dias) && dias > 0 ? dias : null });
  require('./storeMetrics').invalidate(); // el informe cacheado quedó viejo
  res.json({ ok: true, ...r });
}));

app.post('/api/cron/sync-orders', authCron, wrap(async (req, res) => {
  const { syncOrders } = require('../scripts/sync-orders');
  const r = await syncOrders({});
  require('./storeMetrics').invalidate();
  res.json({ ok: true, ...r });
}));

// Ventas pagas que entraron por Google → Google Ads (src/googleConversiones.js).
// Corre después del sync de pedidos de la mañana. Si falta el permiso de la Data
// Manager API responde 200 con ok:false y el motivo, para que el cron no se marque
// como roto por algo que se arregla autorizando una vez.
app.post('/api/cron/google-conversiones', authCron, wrap(async (req, res) => {
  const gc = require('./googleConversiones');
  try {
    res.json(await gc.subirVentas({ dias: Number((req.body || {}).dias) || 90 }));
  } catch (e) {
    res.json({ ok: false, motivo: e.message, codigo: e.code || null });
  }
}));

// Consumo de imágenes IA del mes (estimado en USD) + proyección a fin de mes.
/* Modelo de imagen elegido desde el panel (calidad vs. costo por pieza). */
/* Mejorar con IA lo que el dueño escribió para una pieza: lo pasa de "carrusel de la
   remera y el jean con flechas" a un brief ejecutable, sin inventar nada. Ver
   improvePieceBrief en src/ai.js. Es texto: no gasta en imágenes. */
app.post('/api/ai/improve-brief', wrap(async (req, res) => {
  const { improvePieceBrief } = require('./ai');
  const b = req.body || {};
  const ids = idListParam(b.product_ids, b.product_id);
  let productos = [];
  if (ids.length) {
    const { rows } = await pool.query(
      `SELECT id, name, description FROM products_cache WHERE id = ANY($1::bigint[])`, [ids]
    );
    // En el orden en que los eligió, que es el orden en que van a salir en la pieza.
    productos = ids.map((id) => rows.find((r) => Number(r.id) === id)).filter(Boolean);
  }
  const out = await improvePieceBrief({
    texto: String(b.texto || ''),
    productos,
    pillar: textOrNull(b.pillar) || 'producto',
    format: b.format === 'story' ? 'story' : 'feed',
    postType: textOrNull(b.post_type) || 'feed',
    carousel: Boolean(b.carousel),
  });
  res.json(out);
}));


/* PIEZA A PARTIR DE UN TEXTO. Una frase entra, un slot listo sale — sin escribir nada.
 *
 * Devuelve una PROPUESTA, no crea nada: el panel la muestra (con los productos que
 * encontró en el catálogo y la forma que eligió) y recién si el dueño la acepta se crea el
 * slot con POST /api/calendar y se genera. Así un producto mal matcheado se corrige antes
 * de gastar en la imagen, no después.
 *
 * Es texto: no gasta en imágenes. Ver planPieceFromText en src/ai.js. */
/* VIDEO A PARTIR DE UNA IDEA: una frase ("quiero un video del ripstop") y sale el guion
   grabable completo, con el producto real buscado en el catálogo. Sólo texto: no gasta
   en imágenes ni guarda nada hasta que se manda al calendario. Ver src/reelBrief.js. */
app.post('/api/ai/reel-from-idea', wrap(async (req, res) => {
  const b = req.body || {};
  res.json(await require('./reelBrief').briefFromIdea({
    idea: String(b.idea || ''),
    productIds: Array.isArray(b.product_ids) ? b.product_ids : [],
    fecha: b.fecha || null,
  }));
}));

app.post('/api/ai/reel-from-idea/create', wrap(async (req, res) => {
  const b = req.body || {};
  const slot = await require('./reelBrief').createReelFromIdea({
    brief: b.brief,
    fecha: b.fecha,
    hora: b.hora || '18:00',
    productIds: Array.isArray(b.product_ids) ? b.product_ids : [],
    idea: String(b.idea || ''),
  });
  res.json({ ok: true, slot });
}));

app.post('/api/ai/piece-from-text', wrap(async (req, res) => {
  const { planPieceFromText } = require('./ai');
  const texto = String((req.body || {}).texto || '').trim().slice(0, 1200);
  if (texto.length < 8) return res.status(400).json({ error: 'Contame en una frase de qué querés que sea la publicación.' });

  const { companyFactsContext, getCompanyFacts } = require('./companyInfo');
  const companyFacts = await getCompanyFacts().then(companyFactsContext).catch(() => '');
  const plan = await planPieceFromText({ texto, companyFacts });

  /*
   * LOS PRODUCTOS LOS ELIGE EL CATÁLOGO, NO LA IA. La IA sólo dijo qué buscar ("chomba");
   * acá se busca de verdad y se prioriza lo que sirve para una pieza: con foto, publicado
   * y con stock, y de ésos el que más vendió. Un término que no matchea nada se informa
   * como tal en vez de inventar un producto.
   */
  /*
   * De los candidatos que devuelve el término, gana el que más se parece a lo que el dueño
   * ESCRIBIÓ, no el que más vendió. Buscando "chomba" para el pedido "el pack por 2 de
   * chombas", el orden por ventas traía "CHOMBA PAMPERO DAMA" y dejaba afuera el "Pack X2
   * Chomba Micropique" — que es literalmente lo que había pedido. Contar cuántas palabras
   * del pedido aparecen en el nombre lo resuelve sin IA y sin sorpresas; las ventas quedan
   * de desempate, que es para lo que sirven.
   */
  // Palabras que hablan de la PIEZA, no del producto: si no se sacan, "carrusel" y "foto"
  // suman puntos parejo a todos los candidatos y el puntaje deja de distinguir.
  const RUIDO = new Set(['carrusel', 'continuo', 'continua', 'historia', 'imagen', 'imagenes', 'foto', 'fotos',
    'publicacion', 'posteo', 'post', 'slide', 'slides', 'cuadro', 'cuadros', 'crear', 'hacer', 'quiero',
    'que', 'con', 'los', 'las', 'del', 'para', 'una', 'uno', 'sea', 'vea', 'vean', 'sobre', 'trate', 'muestre']);
  const normalizar = (t) => String(t || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  // Raíz de 5 letras: así "chombas" encuentra "Chomba" y "colores" encuentra "color".
  // Sin esto, el plural del pedido no matchea el singular del catálogo y el puntaje da 0
  // justo en la palabra que importa (pasó con "pack x2 de chombas").
  const raiz = (w) => (w.length > 5 ? w.slice(0, 5) : w);
  const palabrasPedido = [...new Set(normalizar(texto).split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && !RUIDO.has(w)))];
  const parecido = (nombre) => {
    const n = normalizar(nombre);
    return palabrasPedido.reduce((acc, w) => acc + (n.includes(raiz(w)) ? 1 : 0), 0);
  };

  const productos = [];
  const vistos = new Set();
  const noEncontrados = [];
  for (const termino of plan.buscar) {
    const { rows } = await pool.query(
      `SELECT id, name, brand, category, price, stock, image_url, COALESCE(sales_30d, 0) AS sales_30d
         FROM products_cache
        WHERE published IS NOT FALSE AND image_url IS NOT NULL AND name ILIKE $1
        ORDER BY (stock > 0) DESC, COALESCE(sales_30d, 0) DESC, synced_at DESC
        LIMIT 12`,
      [`%${termino}%`]
    );
    const ordenados = rows
      .map((r, i) => ({ r, score: parecido(r.name), orden: i }))
      .sort((a, b) => (b.score - a.score) || (a.orden - b.orden))
      .map((x) => x.r);
    const elegido = ordenados.find((r) => !vistos.has(Number(r.id)));
    if (!elegido) { noEncontrados.push(termino); continue; }
    vistos.add(Number(elegido.id));
    productos.push({
      ...elegido,
      buscado: termino,
      alternativas: ordenados.filter((r) => Number(r.id) !== Number(elegido.id)).slice(0, 5),
    });
  }

  /*
   * CUÁNDO. El modelo no sabe qué días están ocupados, así que la fecha la propone el
   * calendario: el primer día desde mañana que no tenga ya una pieza de feed. Mañana y no
   * hoy porque una pieza recién creada hay que mirarla y aprobarla antes de que salga.
   */
  const { rows: ocupados } = await pool.query(
    `SELECT to_char(scheduled_date, 'YYYY-MM-DD') AS d FROM content_calendar
      WHERE scheduled_date >= current_date AND status <> 'skipped'`
  );
  const tomados = new Set(ocupados.map((r) => r.d));
  const dia = new Date();
  dia.setDate(dia.getDate() + 1);
  for (let i = 0; i < 30 && tomados.has(dia.toISOString().slice(0, 10)); i += 1) dia.setDate(dia.getDate() + 1);

  res.json({
    ...plan,
    productos,
    no_encontrados: noEncontrados,
    fecha: dia.toISOString().slice(0, 10),
    hora: plan.slot.post_type === 'story' ? '12:00' : '18:00',
  });
}));

app.get('/api/settings/image-model', wrap(async (req, res) => {
  const { IMAGE_MODEL_OPTIONS } = require('./settings');
  res.json({ current: config.gemini.imageModel, options: IMAGE_MODEL_OPTIONS });
}));

app.post('/api/settings/image-model', wrap(async (req, res) => {
  const { setImageModel } = require('./settings');
  const model = await setImageModel((req.body || {}).model);
  res.json({ ok: true, current: model });
}));

app.get('/api/ai-usage', wrap(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT COUNT(*)::int AS images, COALESCE(SUM(est_cost_usd), 0)::numeric(10,2) AS usd,
            COALESCE(MIN(created_at), now()) AS since
     FROM ai_usage WHERE kind = 'image' AND created_at >= date_trunc('month', now())`
  );
  const { rows: byModel } = await pool.query(
    `SELECT model, COUNT(*)::int AS images, COALESCE(SUM(est_cost_usd), 0)::numeric(10,2) AS usd
     FROM ai_usage WHERE kind = 'image' AND created_at >= date_trunc('month', now())
     GROUP BY model ORDER BY usd DESC`
  );
  const now = new Date();
  const dayOfMonth = now.getDate();
  const daysInMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  const usd = Number(rows[0].usd);
  const projection = dayOfMonth >= 2 ? Number(((usd / dayOfMonth) * daysInMonth).toFixed(2)) : null;
  // Tope de gasto diario: cuánto va gastado HOY contra el techo configurado
  // (AI_IMAGE_DAILY_BUDGET_USD). Al llegar al tope, el pipeline sigue con plantilla.
  const { imageSpendTodayUsd } = require('./ai');
  const todayUsd = Number((await imageSpendTodayUsd().catch(() => 0)).toFixed(2));
  res.json({
    month: now.toISOString().slice(0, 7), images: rows[0].images, usd, projection, byModel,
    enabled: config.ai.useAiImages,
    today_usd: todayUsd,
    daily_budget_usd: Number(config.ai.imageDailyBudgetUsd) || null,
    budget_reached: Boolean(config.ai.imageDailyBudgetUsd) && todayUsd >= Number(config.ai.imageDailyBudgetUsd),
  });
}));

app.get('/api/commercial-dates', wrap(async (req, res) => {
  res.json(await listCommercialDates({ from: req.query.from, to: req.query.to }));
}));

/* ----------------------- Planner mensual IA ----------------------- */
app.get('/api/plan', wrap(async (req, res) => {
  const month = /^\d{4}-\d{2}$/.test(req.query.month || '') ? req.query.month : new Date().toISOString().slice(0, 7);
  const plan = await getPlan(month);
  res.json(plan || { month, plan: null });
}));

app.post('/api/plan/generate', wrap(async (req, res) => {
  const body = req.body || {};
  const month = /^\d{4}-\d{2}$/.test(body.month || '') ? body.month : await nextPlannableMonth();
  const reelsPerWeek = Number(body.reelsPerWeek ?? 2);
  if (!Number.isInteger(reelsPerWeek) || reelsPerWeek < 1 || reelsPerWeek > 4) {
    return res.status(400).json({ error: 'Elegí entre 1 y 4 reels por semana.' });
  }
  const summary = await generateMonthlyPlan({ month, reelsPerWeek });
  res.json({ ok: true, ...summary });
}));

app.post('/api/calendar/:id/regenerate-topic', wrap(async (req, res) => {
  const id = intParam(req.params.id);
  if (!id) return res.status(400).json({ error: 'id inválido' });
  res.json({ ok: true, slot: await regenerateSlotTopic(id) });
}));

/* ----------------------- Canal de WhatsApp ----------------------- */
app.get('/api/whatsapp-channel/summary', wrap(async (_req, res) => {
  res.json(await whatsappChannel.getSummary());
}));
app.get('/api/whatsapp-channel', wrap(async (req, res) => {
  const from = String(req.query.from || '');
  const to = String(req.query.to || '');
  res.json(await whatsappChannel.listPosts(from, to));
}));
app.get('/api/whatsapp-channel/:id/visual-data', wrap(async (req, res) => {
  const id = intParam(req.params.id);
  if (!id) return res.status(400).json({ error: 'id inválido' });
  res.setHeader('Cache-Control', 'no-store');
  res.json(await whatsappVisual.visualData(id));
}));
app.get('/api/whatsapp-channel/:id/visual-photo/:productIndex/:photoIndex', wrap(async (req, res) => {
  const id = intParam(req.params.id);
  if (!id) return res.status(400).json({ error: 'id inválido' });
  const { bytes, contentType } = await whatsappVisual.visualPhoto(id,
    Number(req.params.productIndex), Number(req.params.photoIndex), req.query.key);
  res.setHeader('Cache-Control', 'private, max-age=3600');
  res.type(contentType).send(bytes);
}));
app.post('/api/whatsapp-channel/:id/refresh-commerce', wrap(async (req, res) => {
  const id = intParam(req.params.id);
  if (!id) return res.status(400).json({ error: 'id inválido' });
  res.json({ ok: true, post: await whatsappVisual.refreshCommerce(id) });
}));
app.post('/api/whatsapp-channel/generate', wrap(async (req, res) => {
  const body = req.body || {};
  const count = Number(body.count);
  const posts = await whatsappChannel.generatePosts({ start: body.start, count });
  res.json({ ok: true, generated: posts.length, posts });
}));
app.post('/api/whatsapp-channel/from-idea', wrap(async (req, res) => {
  const body = req.body || {};
  const posts = await whatsappChannel.generateFromIdea({
    idea: body.idea, productIds: body.productIds, count: Number(body.count), scheduledAt: body.scheduledAt,
    audience: body.audience,
  });
  res.json({ ok: true, generated: posts.length, posts });
}));
app.patch('/api/whatsapp-channel/:id/status', wrap(async (req, res) => {
  const id = intParam(req.params.id);
  if (!id) return res.status(400).json({ error: 'id inválido' });
  res.json({ ok: true, post: await whatsappChannel.setPostStatus(id, req.body?.status) });
}));
app.patch('/api/whatsapp-channel/:id', wrap(async (req, res) => {
  const id = intParam(req.params.id);
  if (!id) return res.status(400).json({ error: 'id inválido' });
  res.json({ ok: true, post: await whatsappChannel.updatePost(id, req.body || {}) });
}));
app.delete('/api/whatsapp-channel/:id', wrap(async (req, res) => {
  const id = intParam(req.params.id);
  if (!id) return res.status(400).json({ error: 'id inválido' });
  res.json({ ok: true, deleted: await whatsappChannel.deletePost(id) });
}));

// Cron mensual (día 25): deja armado el plan del mes siguiente.
app.post('/api/cron/generate-plan', authCron, wrap(async (req, res) => {
  const month = await nextPlannableMonth();
  res.json({ ok: true, ...(await generateMonthlyPlan({ month })) });
}));

/* ----------------------- Insights / Productos ----------------------- */
app.get('/api/insights/report', wrap(async (req, res) => {
  res.json(await analyzePerformance());
}));

/* ----------------------- Análisis de sección (rutas del sitio) -----------------------
 * Un informe comparado de UNA sección (/mayorista, /eshop…) entre dos períodos, con el
 * diagnóstico opcional de la IA. Nació de una pregunta que el panel no podía contestar:
 * julio tuvo el doble de visitas en /mayorista y menos consultas — ¿por qué?
 * Cache de 10 min por combinación: son ~17 consultas a Analytics por informe. */
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const sectionCache = new Map();

function sectionParams(q) {
  const prefix = String(q.prefix || '/mayorista').trim();
  if (!/^\/[a-z0-9\-/_]*$/i.test(prefix)) throw new Error('La ruta de la sección no es válida (ej: /mayorista).');
  const dates = ['from', 'to', 'cmpFrom', 'cmpTo'].map((k) => String(q[k] || '').trim());
  if (!dates.every((d) => DATE_RE.test(d))) throw new Error('Faltan fechas (formato AAAA-MM-DD): from, to, cmpFrom, cmpTo.');
  const [from, to, cmpFrom, cmpTo] = dates;
  if (from > to || cmpFrom > cmpTo) throw new Error('El período termina antes de empezar.');
  return {
    prefix,
    current: { start: from, end: to, label: String(q.label || '').slice(0, 40) || undefined },
    previous: { start: cmpFrom, end: cmpTo, label: String(q.cmpLabel || '').slice(0, 40) || undefined },
  };
}

async function cachedSectionReport(q) {
  const params = sectionParams(q);
  const key = JSON.stringify(params);
  const hit = sectionCache.get(key);
  if (hit && Date.now() - hit.at < 10 * 60 * 1000) return hit.data;
  const data = await sectionReport(params);
  sectionCache.set(key, { data, at: Date.now() });
  if (sectionCache.size > 20) sectionCache.delete(sectionCache.keys().next().value);
  return data;
}

app.get('/api/analysis/section', wrap(async (req, res) => {
  res.json(await cachedSectionReport(req.query));
}));

/* EMBUDOS: el recorrido completo, mayorista y minorista, con la caída de cada paso.
 * Comparte los mismos parámetros de fecha que el informe de sección. */
app.get('/api/analysis/embudo', wrap(async (req, res) => {
  const { siteFunnels } = require('./funnelAnalysis');
  const params = sectionParams(req.query);
  res.json(await siteFunnels({ ...params }));
}));

/* Qué se está midiendo, qué está llegando AHORA y qué significa cada evento.
 * Existe porque los eventos nuevos tardan hasta 48 h en aparecer en los informes
 * normales de GA4: sin la vista en tiempo real parece que no funcionan cuando en
 * realidad ya están entrando. */
app.get('/api/analysis/eventos', wrap(async (req, res) => {
  const { runRealtimeReport, runReport, isEnabled: gaOn } = require('./analytics');
  const { EVENT_CATALOG, OWN_EVENTS, CUSTOM_DIMENSIONS } = require('./eventCatalog');
  if (!gaOn()) return res.json({ enabled: false, reason: 'Google Analytics no está configurado.' });

  const days = Math.min(30, Math.max(1, Number(req.query.days) || 7));
  const hoy = new Date().toISOString().slice(0, 10);
  const desde = new Date(Date.now() - days * 864e5).toISOString().slice(0, 10);
  const count = (rep) => {
    const out = {};
    for (const r of (rep && rep.rows) || []) out[r.dimensionValues[0].value] = Number(r.metricValues[0].value);
    return out;
  };

  const [rt, hist] = await Promise.all([
    runRealtimeReport({ dimensions: [{ name: 'eventName' }], metrics: [{ name: 'eventCount' }], limit: 50 })
      .then(count).catch(() => null),
    runReport({
      dateRanges: [{ startDate: desde, endDate: hoy }],
      dimensions: [{ name: 'eventName' }], metrics: [{ name: 'eventCount' }], limit: 50,
    }).then(count).catch(() => ({})),
  ]);

  // ¿Están declaradas las dimensiones personalizadas? Se prueba una: si GA no la
  // conoce, responde con error y sabemos que falta registrarlas todas.
  let dimensionsReady = true;
  let dimensionsError = null;
  try {
    await runReport({
      dateRanges: [{ startDate: desde, endDate: hoy }],
      dimensions: [{ name: 'customEvent:lead_type' }], metrics: [{ name: 'eventCount' }], limit: 1,
    });
  } catch (e) { dimensionsReady = false; dimensionsError = e.message; }

  const eventos = EVENT_CATALOG.map((e) => ({
    ...e,
    ahora: rt ? (rt[e.event] || 0) : null,
    periodo: hist[e.event] || 0,
  }));
  const propiosAhora = OWN_EVENTS.filter((n) => rt && rt[n]).length;
  const propiosPeriodo = OWN_EVENTS.filter((n) => hist[n]).length;

  res.json({
    enabled: true,
    realtimeOk: Boolean(rt),
    ventana: { desde, hasta: hoy, dias: days },
    eventos,
    resumen: {
      propios: OWN_EVENTS.length,
      llegandoAhora: propiosAhora,
      consolidados: propiosPeriodo,
      // El caso típico al día siguiente de publicar: entran en vivo pero los
      // informes todavía no los muestran.
      esperandoConsolidacion: propiosAhora > 0 && propiosPeriodo === 0,
    },
    dimensiones: {
      ok: dimensionsReady,
      error: dimensionsError,
      lista: CUSTOM_DIMENSIONS,
      comoRegistrar: 'GA4 > Administrar > Definiciones personalizadas > Crear dimensión personalizada. Ámbito: Evento. El "nombre del parámetro" tiene que escribirse exactamente igual que en la lista. GA4 sólo procesa desde el momento en que se crean: no es retroactivo.',
    },
  });
}));

// Estado de las tres fuentes del informe, en castellano y con el paso que falta.
// Sirve para no tener que adivinar por qué un panel aparece vacío.
app.get('/api/analysis/conexiones', wrap(async (req, res) => {
  const { isEnabled: gaOn, runReport } = require('./analytics');
  const { searchReport } = require('./searchConsole');
  const { adsReport } = require('./googleAds');
  const hoy = new Date().toISOString().slice(0, 10);
  const hace7 = new Date(Date.now() - 7 * 864e5).toISOString().slice(0, 10);
  const rango = { start: hace7, end: hoy };

  const analytics = gaOn()
    ? await runReport({ dateRanges: [{ startDate: hace7, endDate: hoy }], metrics: [{ name: 'sessions' }] })
      .then((r) => ({ ok: true, detalle: `${((r.rows || [])[0] || { metricValues: [{ value: 0 }] }).metricValues[0].value} sesiones en los últimos 7 días` }))
      .catch((e) => ({ ok: false, detalle: e.message }))
    : { ok: false, detalle: 'Falta GA_PROPERTY_ID o GA_CREDENTIALS_B64.' };

  const gsc = await searchReport({ prefix: '/', current: rango, previous: rango })
    .then((r) => (r.enabled
      ? { ok: true, detalle: `${r.totals.current.impressions} apariciones en Google en los últimos 7 días` }
      : { ok: false, detalle: r.reason }))
    .catch((e) => ({ ok: false, detalle: e.message }));

  const ads = await adsReport({ current: rango, previous: rango })
    .then((r) => (r.enabled
      ? { ok: true, detalle: `${r.campaigns.length} campañas con actividad · gastó ${r.currency} ${r.totals.cost} en 7 días` }
      : { ok: false, detalle: r.reason }))
    .catch((e) => ({ ok: false, detalle: e.message }));

  res.json({ analytics, searchConsole: gsc, googleAds: ads });
}));

// El diagnóstico se pide aparte (cuesta una llamada al modelo y tarda ~15 s): el informe
// con los números se ve al instante y la explicación se pide cuando hace falta.
app.post('/api/analysis/section/ai', wrap(async (req, res) => {
  const report = await cachedSectionReport({ ...req.query, ...req.body });
  const businessContext = typeof req.body?.businessContext === 'string' ? req.body.businessContext : '';
  const analysis = await analyzeSectionFunnel({ report, businessContext });
  res.json({ ok: true, analysis });
}));

// Informe descargable (HTML autocontenido, para mandar al equipo o imprimir en PDF).
app.get('/api/analysis/section/export', wrap(async (req, res) => {
  const report = await cachedSectionReport(req.query);
  let analysis = null;
  if (req.query.ai === '1') {
    analysis = await analyzeSectionFunnel({ report, businessContext: String(req.query.context || '') }).catch(() => null);
  }
  const name = `informe-${report.prefix.replace(/\W+/g, '-').replace(/^-|-$/g, '') || 'sitio'}-${report.current.start}_${report.current.end}.html`;
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
  res.send(buildSectionReportHtml(report, analysis));
}));

/* ----------------------- Meta Ads (pauta) ----------------------- */
// Gasto, compras y ROAS de la cuenta publicitaria (últimos 30 días). Cache 1 h.
// Best-effort: sin META_AD_ACCOUNT_ID o sin permiso ads_read devuelve enabled:false
// y el panel simplemente no muestra la sección.
let adsCache = { data: null, at: 0 };
app.get('/api/metrics/ads', wrap(async (req, res) => {
  const { adAccountId, adsAccessToken, apiVersion } = config.meta;
  if (!adAccountId || !adsAccessToken) return res.json({ enabled: false });
  if (adsCache.data && Date.now() - adsCache.at < 60 * 60 * 1000) return res.json(adsCache.data);

  const url = `https://graph.facebook.com/${apiVersion}/${adAccountId}/insights` +
    `?fields=spend,impressions,clicks,actions,action_values,account_name,account_currency` +
    `&date_preset=last_30d&access_token=${encodeURIComponent(adsAccessToken)}`;
  const r = await fetch(url);
  const data = await r.json().catch(() => ({}));
  if (!r.ok || data.error) {
    console.warn('[server] Meta Ads insights falló:', data.error ? data.error.message : r.status);
    return res.json({ enabled: false, error: data.error ? data.error.message : `HTTP ${r.status}` });
  }

  const row = (data.data && data.data[0]) || null;
  const act = (arr, type) => {
    const f = (arr || []).find((a) => a.action_type === type);
    return f ? Number(f.value) : 0;
  };
  // omni_purchase agrega todas las compras (pixel + tienda); si no está, caemos al pixel.
  const purchases = row ? (act(row.actions, 'omni_purchase') || act(row.actions, 'offsite_conversion.fb_pixel_purchase')) : 0;
  const revenue = row ? (act(row.action_values, 'omni_purchase') || act(row.action_values, 'offsite_conversion.fb_pixel_purchase')) : 0;
  const spend = row ? Number(row.spend || 0) : 0;
  const clicks = row ? Number(row.clicks || 0) : 0;

  const out = {
    enabled: true,
    days: 30,
    account: (row && row.account_name) || adAccountId,
    currency: (row && row.account_currency) || 'ARS',
    spend,
    impressions: row ? Number(row.impressions || 0) : 0,
    clicks,
    purchases,
    revenue,
    roas: spend > 0 && revenue > 0 ? Number((revenue / spend).toFixed(2)) : null,
    cac: purchases > 0 ? Math.round(spend / purchases) : null, // costo por compra
    cpc: clicks > 0 ? Math.round(spend / clicks) : null,
    empty: !row,
  };
  adsCache = { data: out, at: Date.now() };
  res.json(out);
}));

// Auditoría de la pauta con IA: datos duros de campañas/anuncios/catálogos (cruzados
// con el stock real de Tiendanube) + diagnóstico de Gemini. Tarda ~30-60 s, así que
// se corre a demanda (POST) y el resultado queda cacheado en memoria (GET).
let adsAuditCache = null;
/* ----------------------- CONSULTAS DE WHATSAPP -----------------------
 * La tienda avisa cada clic al botón de WhatsApp con la campaña de la que vino
 * esa persona. Sirve para lo que Analytics no puede: mirar un chat concreto y
 * saber de dónde salió, sin escribirle ningún código al cliente en su mensaje.
 * Lo llama el navegador del visitante desde OTRO dominio (la tienda), así que
 * va sin sesión y con CORS abierto — sólo escribe una fila de analítica.
 * --------------------------------------------------------------------- */
const leadCors = (req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
};

/* ----------------------- TERMÓMETRO DE INTERÉS -----------------------
 * Vistas y carritos (GA4) + ventas reales (Tiendanube) + gasto de pauta (Meta),
 * por producto, para separar "no se vende porque nadie lo ve" de "lo ven y no
 * les convence". Pega contra tres APIs externas y tarda ~2,5 s, así que se
 * cachea media hora; ?force=1 lo recalcula.
 * --------------------------------------------------------------------- */
let interestCache = { data: null, at: 0, days: null };
const INTEREST_TTL_MS = 30 * 60 * 1000;

app.get('/api/products/interest', wrap(async (req, res) => {
  const days = Math.min(Math.max(Number(req.query.days) || 28, 7), 90);
  const fresco = interestCache.data && interestCache.days === days
    && Date.now() - interestCache.at < INTEREST_TTL_MS;
  if (fresco && req.query.force !== '1') return res.json(interestCache.data);
  const data = await buildInterest({ days });
  interestCache = { data, at: Date.now(), days };
  res.json(data);
}));

/* ----------------------- RIELES DEL HOME -----------------------
 * Lo que reemplaza al scraping: la tienda pide UNA vez esta lista (~10 KB) en
 * vez de bajarse 12 páginas de producto completas (2.095 KB). Devuelve los
 * productos ya elegidos por regla —ventas, stock, curva de talles— así que el
 * home se actualiza solo y nunca muestra algo agotado.
 * Sólo lectura, sin sesión, desde otro dominio. Ver src/homeRails.js.
 * --------------------------------------------------------------- */
const publicGetCors = (req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
};

// Un GET simple no dispara preflight, así que hoy no hace falta; se registra
// igual para que agregar un header en el futuro no rompa la llamada en silencio.
app.options('/api/home/rails', publicGetCors);
app.options('/api/home/products', publicGetCors);
app.options('/api/nav/style', publicGetCors);

/* Foto, nombre y precio de productos elegidos a mano en el panel de DISEÑO de
   Tiendanube (los ocho layouts viejos del theme, que se configuran pegando la
   URL del producto). Hasta ago-2026 el navegador se bajaba la página HTML
   completa de cada uno para sacarles eso: 175 KB por producto contra 2 KB de
   esta respuesta para todos juntos. Sólo lectura y sólo datos que ya están en
   la vidriera pública. */
app.get('/api/home/products', publicGetCors, wrap(async (req, res) => {
  const handles = String(req.query.handles || '').split(',').map((h) => h.trim()).filter(Boolean);
  if (!handles.length) return res.json({ products: {} });
  res.setHeader('Cache-Control', 'public, max-age=300, stale-while-revalidate=1800');
  res.json({ products: await homeBlocks.productsByHandle(handles) });
}));

/* QUÉ BUSCA LA GENTE. Sale de GA4 (cada búsqueda es una visita a /search/?q=…),
   así que no hay que instrumentar nada en la tienda. Ver src/searchAnalytics.js. */
app.get('/api/search/terms', wrap(async (req, res) => {
  res.json(await searchAnalytics.buscadas({ force: req.query.force === '1' }));
}));

/* Los chips de "Búsquedas frecuentes" del buscador del theme. Público y sólo de
   lectura: son las palabras más buscadas QUE DEVUELVEN productos con stock. */
/* Buscador predictivo del sitio. Público y de sólo lectura.
   Reemplaza al scraping: el panel se bajaba la página de resultados COMPLETA en
   cada tecla (2,28 MB medidos para "grafa"). Acá van unos pocos KB, con el
   stock real y el orden que decidimos: relevancia primero, stock después. */
app.options('/api/search', publicGetCors);
app.get('/api/search', publicGetCors, wrap(async (req, res) => {
  res.setHeader('Cache-Control', 'public, max-age=120, stale-while-revalidate=600');
  res.json({ products: await searchAnalytics.buscarProductos(req.query.q, 8) });
}));

app.options('/api/search/chips', publicGetCors);
app.get('/api/search/chips', publicGetCors, wrap(async (req, res) => {
  res.setHeader('Cache-Control', 'public, max-age=1800, stale-while-revalidate=86400');
  res.json({ chips: await searchAnalytics.chips(8) });
}));

app.get('/api/home/rails', publicGetCors, wrap(async (req, res) => {
  // Rieles + bloque de ofertas flash en la MISMA respuesta: el theme hace un
  // solo fetch para todo el home (ver home-dynamic-rail.tpl y home-flash-sale.tpl).
  const [payload, flash, bloques] = await Promise.all([
    getRails({ force: req.query.force === '1' }),
    flashSale.getBlock().catch((e) => { console.error('[flash] getBlock:', e.message); return { active: false }; }),
    // Bloques de contenido del home (portadas, videos, informativos). Viajan
    // acá y no en su propio endpoint para que la tienda siga haciendo UN SOLO
    // pedido para todo el home. Ver src/homeBlocks.js.
    homeBlocks.getBlocks({ force: req.query.force === '1' })
      .catch((e) => { console.error('[bloques] getBlocks:', e.message); return { blocks: {} }; }),
  ]);
  // El CDN/navegador puede servirlo hasta 5 min sin preguntar, y hasta 30 min
  // más mientras revalida atrás: ninguna visita espera por esto.
  // 30s de caché fuerte + revalidación en 2ª plano: los cambios del panel se ven
  // en ~30s y las visitas nunca esperan (SWR sirve lo viejo mientras refresca).
  res.setHeader('Cache-Control', 'public, max-age=30, stale-while-revalidate=300');
  res.json({ ...payload, flash, blocks: bloques.blocks || {} });
}));

/* Página "Más vendidos" de la tienda (/mas-vendidos/, primer ítem del menú):
   lo más vendido de los últimos 30 días, con stock y talles. Ver
   getMasVendidos en src/homeRails.js. Las ventas cambian una vez por día
   (cron de las 06:45): 5 min de caché fuerte y 1 h de revalidación atrás. */
app.options('/api/mas-vendidos', publicGetCors);
app.get('/api/mas-vendidos', publicGetCors, wrap(async (req, res) => {
  res.setHeader('Cache-Control', 'public, max-age=300, stale-while-revalidate=3600');
  res.json(await getMasVendidos({ force: req.query.force === '1' }));
}));

// Catálogo de reglas disponibles + la config actual. Lo consume la pestaña
// "Home" del panel para armar los desplegables.
app.get('/api/home/rules', wrap(async (req, res) => {
  const describe = (obj) => Object.entries(obj).map(([id, r]) => ({ id, label: r.label, help: r.help }));
  // Antigüedad del catálogo: los rieles muestran el precio que está en
  // products_cache, no el que está en Tiendanube en este segundo. Si el sync
  // quedó viejo, la tarjeta miente y hay que poder verlo desde el panel.
  const { rows } = await pool.query('SELECT max(synced_at) AS ultimo FROM products_cache');
  const ultimo = rows[0] && rows[0].ultimo;
  res.json({
    rules: [...describe(RULES), ...describe(SPECIAL_RULES)],
    slots: SLOT_IDS,
    layouts: LAYOUTS,
    config: await getRailsConfig(),
    catalogo: {
      sincronizado: ultimo,
      minutos: ultimo ? Math.round((Date.now() - new Date(ultimo).getTime()) / 60000) : null,
    },
  });
}));

/* --------------------- FOTOS DE PRODUCTO (Tiendanube) ------------------- *
 * Copiar fotos de una publicación a otra sin descargarlas, y asignar la foto
 * principal de cada variante (la que se ve al clickear el color). Ver
 * src/productMedia.js. Los tres endpoints que escriben lo hacen en la TIENDA
 * EN VIVO, así que el panel pide confirmación antes de llamarlos.               */
app.get('/api/media/search', wrap(async (req, res) => {
  const { searchProducts } = require('./productMedia');
  res.json(await searchProducts(req.query.q));
}));

app.get('/api/media/product/:id', wrap(async (req, res) => {
  const { getImages, getVariantGroups } = require('./productMedia');
  const [imagenes, grupos] = await Promise.all([
    getImages(req.params.id),
    getVariantGroups(req.params.id).catch(() => []),
  ]);
  res.json({ imagenes, grupos });
}));

app.post('/api/media/copy', wrap(async (req, res) => {
  const { copyImages } = require('./productMedia');
  const b = req.body || {};
  res.json(await copyImages({ fromId: b.fromId, toIds: b.toIds, imageIds: b.imageIds }));
}));

// REEMPLAZO: sustituye las fotos del destino por las del origen. Sube primero, re-vincula
// las variantes y recién entonces borra las viejas (ver src/productMedia.js).
app.post('/api/media/replace', wrap(async (req, res) => {
  const { replaceImages } = require('./productMedia');
  const b = req.body || {};
  res.json(await replaceImages({ fromId: b.fromId, toId: b.toId, imageIds: b.imageIds }));
}));

app.post('/api/media/variant-images', wrap(async (req, res) => {
  const { setVariantImages } = require('./productMedia');
  const b = req.body || {};
  res.json(await setVariantImages({ productId: b.productId, asignaciones: b.asignaciones }));
}));

/* ------------------------- BANNERS DEL HOME ---------------------------- *
 * Recomienda qué banners poner en el carrusel de arriba y en la grilla del
 * cuerpo, con el número real que justifica cada uno, y los renderiza listos
 * para subir. NO publica: el panel de diseño de Tiendanube no tiene API.     */
app.get('/api/home/banners', wrap(async (req, res) => {
  const { recommendBanners } = require('./homeBanners');
  res.json(await recommendBanners());
}));

// Renderiza UNA recomendación y la sube a Supabase para poder verla y bajarla.
app.post('/api/home/banners/render', wrap(async (req, res) => {
  const { recommendBanners, renderBanner } = require('./homeBanners');
  const { uploadAsset } = require('./storage');
  const idx = Number((req.body || {}).index);
  const { recomendaciones } = await recommendBanners();
  const rec = recomendaciones[idx];
  if (!rec) return res.status(400).json({ error: 'No existe esa recomendación de banner.' });
  const { buffer, width, height } = await renderBanner(rec);
  const url = await uploadAsset({
    buffer,
    filename: `banner-${rec.superficie}-${rec.posicion}-${Date.now()}.jpg`,
    contentType: 'image/jpeg',
  });
  res.json({ url, width, height, recomendacion: rec });
}));

// Vista previa: arma los rieles con una config que TODAVÍA NO se guardó, para
// poder ver qué productos van a salir antes de publicar el cambio en la tienda.
app.post('/api/home/preview', wrap(async (req, res) => {
  const cfg = validateConfig(req.body);
  // withHidden: el panel necesita el nombre y la foto de lo que está oculto para
  // poder devolverlo al riel. Eso NO se sirve en /api/home/rails (la tienda).
  res.json(await buildPayload(cfg, { withHidden: true }));
}));

// Publicar: valida, guarda e invalida la caché. A partir de acá la tienda ya
// sirve los rieles nuevos.
app.post('/api/home/config', wrap(async (req, res) => {
  const cfg = await saveRailsConfig(req.body);
  res.json({ ok: true, config: cfg, rails: (await getRails({ force: true })).rails });
}));

/* ------------------- BLOQUES DE CONTENIDO DEL HOME --------------------- *
 * Portadas, videos, informativos, editoriales… Lo que antes eran los "layouts
 * modernos" del theme, que sólo sabían mostrar productos y se bajaban la página
 * completa de cada uno para sacarles la foto.
 *
 * El HTML lo arma el motor (src/homeBlocksRender.js) y es EL MISMO que devuelve
 * la vista previa, así que lo que se ve en el panel es lo que ve el cliente.
 * Ver src/homeBlocks.js.                                                      */

// Catálogo de tipos + campos + la config guardada. Con esto el panel arma los
// formularios solo: no hay HTML de formulario escrito por tipo de bloque.
app.get('/api/home/blocks', wrap(async (req, res) => {
  res.json(await homeBlocks.getCatalog());
}));

// Vista previa de una config que TODAVÍA NO se guardó. Devuelve el HTML de cada
// bloque más el CSS y el JS, que es lo que el panel mete en el iframe.
app.post('/api/home/blocks/preview', wrap(async (req, res) => {
  // Tolerante a propósito: un bloque a medio cargar se dibuja igual y lo que
  // le falta viaja en `faltantes`, para no dejar al dueño sin previa de los
  // otros mientras completa uno.
  const cfg = homeBlocks.validateConfig(req.body, { lenient: true });
  const payload = await homeBlocks.buildPayload(cfg, { incluirApagados: true });
  const sinEstilo = await homeBlocks.tiposSinEstiloEnLaTienda(req.body);
  sinEstilo.forEach((t) => payload.avisos.push(`La tienda todavía no tiene el diseño de "${t}": falta subir el theme (snipplets/home/home-content-blocks-assets.tpl). Hasta entonces no te voy a dejar publicarlo prendido.`));
  res.json({ ...payload, faltantes: cfg.faltantes, css: homeBlocksAssets.CSS, js: homeBlocksAssets.JS });
}));

// Publicar: valida, guarda e invalida la caché. A partir de acá la tienda ya
// sirve los bloques nuevos (hasta 30 s de caché de CDN).
app.post('/api/home/blocks', wrap(async (req, res) => {
  // Se lee la tienda en el momento (force): recién subido el theme, la copia de
  // hace 20 minutos todavía diría que no.
  const sinEstilo = await homeBlocks.tiposSinEstiloEnLaTienda(req.body, { force: true });
  if (sinEstilo.length) {
    return res.status(409).json({ error: `La tienda todavía no tiene el diseño de "${sinEstilo.join('", "')}": se vería sin estilo. Subí el theme (snipplets/home/home-content-blocks-assets.tpl) y volvé a publicar. Mientras tanto podés dejar ese bloque apagado como borrador y publicar el resto.` });
  }
  const config = await homeBlocks.saveBlocksConfig(req.body);
  const payload = await homeBlocks.getBlocks({ force: true });
  res.json({ ok: true, config, avisos: payload.avisos || [] });
}));

/* ------------------- PERSONALIZADOR DEL MENÚ (src/navMenu.js) -------------
 * La capa estética de los ítems de navegación: globitos, colores, fondo
 * destacado, una imagen o GIF en lugar del texto. El menú en sí lo sigue
 * armando Tiendanube; acá sólo se le pone algo encima.                      */

// La pide la TIENDA, en todas sus páginas. Cacheada 5 min en memoria y una vez
// por sesión en el navegador (ver snipplets/navigation/nav-estilos.tpl).
app.get('/api/nav/style', publicGetCors, wrap(async (req, res) => {
  res.set('Cache-Control', 'public, max-age=60');
  /* La franja de beneficios viaja ACÁ y no en su propio endpoint: la tienda ya
     pide esto una vez por sesión en todas las páginas, así que sumarla sale
     gratis, mientras que un endpoint aparte sería un pedido más por visita. */
  const [style, beneficios] = await Promise.all([navMenu.getStyle(), benefits.getBenefits()]);
  res.json({ ...style, beneficios });
}));

// El panel: catálogo de campos, config guardada y las categorías reales para
// el desplegable (así el dueño elige de una lista en vez de tipear una URL).
app.get('/api/nav/menu', wrap(async (req, res) => {
  /* ?force=1 vuelve a leer las categorías de Tiendanube salteando el caché.
     Hace falta porque ese caché dura SEIS HORAS: sin esto, una categoría recién
     creada no aparecía en el buscador del panel hasta la tarde, y no había
     forma de apurarlo. */
  if (req.query.force === '1') storeCategories.invalidate();
  const [config, items] = await Promise.all([navMenu.getConfig(), navMenu.opcionesDeItem()]);
  res.json({ ...navMenu.getCatalog(), config, items });
}));

app.post('/api/nav/menu', wrap(async (req, res) => {
  const config = await navMenu.saveConfig(req.body);
  res.json({ ok: true, config, style: await navMenu.getStyle({ force: true }) });
}));

/* Lee el menú de la tienda EN VIVO y devuelve las reglas que reproducirían lo
   que ya está configurado a mano en el theme (mega_menu_cat_1..4 y
   subcat_visual_1..8). No guarda nada: el dueño revisa y publica si le cierra.
   Es lo que hace seguro apagar los sistemas viejos. */
app.get('/api/nav/menu/importar', wrap(async (req, res) => {
  res.json(await navMenu.importarDelTheme());
}));

/* El menú REAL de la tienda + el CSS y el JS que corren en ella, para que la
   vista previa del panel sea la misma cosa y no una maqueta parecida. Pesa
   (medio mega de CSS inline del theme), por eso va cacheado 10 min. */
app.get('/api/nav/menu/tienda', wrap(async (req, res) => {
  const menu = await navMenu.menuDeLaTienda({ force: req.query.force === '1' });
  res.json({ ...menu, css_fx: navAssets.CSS, js_fx: navAssets.JS });
}));

/* ------------------ FRANJA DE BENEFICIOS (src/benefits.js) ---------------
 * La tira de "envío gratis / cuotas / cambios" arriba de las categorías. Se
 * publica igual que el menú; la lee la tienda dentro de /api/nav/style.      */
app.get('/api/nav/benefits', wrap(async (req, res) => {
  if (req.query.force === '1') storeCategories.invalidate();
  const [config, rutas] = await Promise.all([
    benefits.getConfig(),
    benefits.getConfig().then((c) => benefits.rutasDe(c)).catch(() => []),
  ]);
  res.json({ ...benefits.getCatalog(), config, rutas, iconos: navMenu.getCatalog().iconos });
}));

app.post('/api/nav/benefits', wrap(async (req, res) => {
  const config = await benefits.saveConfig(req.body);
  res.json({ ok: true, config, payload: await benefits.getBenefits({ force: true }) });
}));

app.post('/api/nav/benefits/preview', wrap(async (req, res) => {
  const cfg = benefits.validateConfig(req.body, { lenient: true });
  res.json({ payload: await benefits.buildPayload(cfg), faltantes: cfg.faltantes });
}));

/* Prompt para que Gemini o ChatGPT genere la "palabra hecha imagen" de un ítem.
   No usa IA: es una plantilla. Lo que aporta son las restricciones que hacen
   que la pieza SIRVA en un menú (fondo transparente, trazo grueso, sólo esa
   palabra) y que un prompt escrito a mano casi siempre olvida. */
app.post('/api/nav/menu/prompt', wrap(async (req, res) => {
  const b = req.body || {};
  res.json({ prompt: navMenu.promptDeImagen(b) });
}));

// Vista previa de una config sin guardar: tolerante, junta los problemas en
// `faltantes` en vez de tirar, igual que los bloques del home.
app.post('/api/nav/menu/preview', wrap(async (req, res) => {
  const cfg = navMenu.validateConfig(req.body, { lenient: true });
  res.json({ style: navMenu.buildPayload(cfg), faltantes: cfg.faltantes });
}));

// Buscador de productos para el bloque "Productos elegidos" y los carruseles
// "Elegidos a mano". Con ?ids=1,2,3 devuelve esas fichas (nombre y foto de las
// pastillas al abrir una config ya guardada) en vez de buscar.
app.get('/api/home/blocks/search', wrap(async (req, res) => {
  if (req.query.ids) return res.json(await homeBlocks.productCards(String(req.query.ids).split(',')));
  res.json(await homeBlocks.searchProducts(req.query.q));
}));

/* Subida de la foto o el video de un bloque. Desde el 21-oct-2026 va achicada
   al Worker de Cloudflare y no a Supabase, cuyo plan gratis corta todo al pasar
   los 5 GB de tráfico del mes (ver src/storeMedia.js). El límite grande
   (uploadVideo) es para los MP4; al Worker entran hasta 24 MB. */
app.post('/api/home/blocks/upload', uploadVideo.single('file'), wrap(async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No llegó ningún archivo.' });
  const tipo = String(req.file.mimetype || '');
  const esImagen = tipo.startsWith('image/');
  const esVideo = tipo.startsWith('video/');
  if (!esImagen && !esVideo) {
    return res.status(400).json({ error: 'Sólo se pueden subir imágenes (JPG, PNG, WEBP) o videos MP4.' });
  }
  if (esImagen && req.file.size > 10 * 1024 * 1024) {
    return res.status(400).json({ error: 'La imagen pesa más de 10 MB. Achicala antes de subirla.' });
  }
  const { url, bytes } = await storeMedia.subirParaLaTienda({
    buffer: req.file.buffer,
    contentType: req.file.mimetype,
    nombre: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
  });
  res.json({ url, kind: esVideo ? 'video' : 'imagen', size: bytes });
}));

/* Muda a Cloudflare las fotos de los bloques que siguen en Supabase. Sin
   archivo: las baja de Supabase (si contesta). Con `file` + `original`: usa ese
   archivo para reemplazar esa dirección (sirve con Supabase cortado, si se
   tiene el original a mano). La mudanza también corre sola al armar el home. */
app.post('/api/home/media/mudar', uploadVideo.single('file'), wrap(async (req, res) => {
  const r = req.file
    ? { hechas: [await storeMedia.mudarArchivo({ original: req.body.original, buffer: req.file.buffer, contentType: req.file.mimetype })], fallidas: [] }
    : await storeMedia.mudarPendientes();
  homeBlocks.invalidate();
  res.json(r);
}));

/* -------------------- PLAN DEL HOME (esquema ideal) -------------------- *
 * Cruza cómo está el home HOY (leído del HTML de la tienda en vivo, porque el
 * panel de diseño de Tiendanube no tiene API) con el catálogo, las ventas de
 * 30 días, las consultas por WhatsApp y la temporada. Devuelve un orden
 * propuesto posición por posición y la lista de movimientos para hacerlo.
 * Ver src/homePlan.js, src/storeHome.js y src/storeCategories.js.            */

app.get('/api/home/plan', wrap(async (req, res) => {
  if (req.query.force === '1') { storeHome.invalidate(); storeCategories.invalidate(); }
  res.json(await homePlan.buildPlan());
}));

/* Escribe los textos de UN bloque con IA, atados a datos reales: las URLs salen
   de la API de Tiendanube y los números del catálogo (ver src/homeCopy.js).
   Devuelve además la indicación de qué foto o video conseguir. */
/* Prompt de foto o video para UN campo de un bloque que el dueño está armando
   a mano. Distinto de /plan/copy: acá el bloque ya está escrito y sólo falta la
   pieza. Ver promptDeCampo() en src/homeCopy.js. */
app.post('/api/home/blocks/prompt', wrap(async (req, res) => {
  const b = req.body || {};
  res.json(await homeCopy.promptDeCampo({
    tipo: b.tipo,
    data: b.data || {},
    campo: b.campo,
    instrucciones: b.instrucciones || '',
  }));
}));

/* ------------------ VIDRIERA DE FOTOS: ideas y fotos con IA -------------
 * Ideas de foto para las prendas de una placa, con el prompt armado a partir
 * de los datos reales (tipo, tela, colores con stock, rasgos de la ficha) y las
 * fotos de catálogo del color elegido para adjuntar. Ver src/photoIdeas.js.
 * `ia: true` pide además escenas nuevas a la IA de texto (Gemini o Groq).    */
app.post('/api/home/blocks/ideas', wrap(async (req, res) => {
  const b = req.body || {};
  const opciones = {
    productIds: Array.isArray(b.product_ids) ? b.product_ids : [],
    ratio: String(b.ratio || '3-4'),
    estilo: String(b.estilo || 'etiqueta'),
    seed: Number(b.seed) || 0,
    color: String(b.color || '').slice(0, 40),
    idea: String(b.idea || '').slice(0, 400),
  };
  if (b.ia) {
    const r = await photoIdeas.ideasDeFotoConIA({ ...opciones, recientes: Array.isArray(b.recientes) ? b.recientes.map(String) : [] });
    res.json({ ...r, precioImagenUsd: require('./ai').currentImagePriceUsd() });
    return;
  }
  res.json({ ...(await photoIdeas.ideasDeFoto(opciones)), precioImagenUsd: require('./ai').currentImagePriceUsd() });
}));

/* Genera la foto de una idea con Gemini, adjuntando las fotos REALES de la
   prenda. Las referencias se aceptan sólo si son fotos de catálogo de esas
   mismas prendas: el prompt viene del navegador y no se le deja al panel
   mandarle al modelo una imagen cualquiera de internet. */
app.post('/api/home/blocks/generate', wrap(async (req, res) => {
  const { generateImageFromPrompt } = require('./ai');
  const b = req.body || {};
  const { filas, urls } = await photoIdeas.fotosPermitidas(Array.isArray(b.product_ids) ? b.product_ids : []);
  if (!filas.length) return res.status(400).json({ error: 'Elegí la prenda de esta foto: sin sus fotos de referencia la IA inventa la prenda.' });
  const referencias = (Array.isArray(b.referencias) ? b.referencias : []).map(String).filter((u) => urls.has(u)).slice(0, 4);
  if (!referencias.length) referencias.push(...[...urls].slice(0, 2));
  const aspectRatio = photoIdeas.RATIOS[String(b.ratio || '3-4')] || '3:4';

  const img = await generateImageFromPrompt({
    prompt: String(b.prompt || ''),
    referenceUrls: referencias,
    aspectRatio,
    purpose: 'vidriera del home',
  });
  const { url } = await storeMedia.subirParaLaTienda({
    buffer: img.buffer,
    contentType: img.mimeType || 'image/jpeg',
    nombre: `ia-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
  });
  res.json({ url, costUsd: img.costUsd || 0, referencias: img.referencias || 0 });
}));

app.post('/api/home/plan/copy', wrap(async (req, res) => {
  const b = req.body || {};
  res.json(await homeCopy.sugerirBloque({
    tipo: String(b.tipo || ''),
    rol: b.rol || {},
    extra: b.extra || {},
  }));
}));

// Categorías reales con ventas y stock. Las usa el panel para mostrar a dónde
// puede apuntar cada botón sin caer en un 404.
app.get('/api/home/categories', wrap(async (req, res) => {
  res.json(await storeCategories.categorias({ force: req.query.force === '1' }));
}));

// ---- OFERTAS FLASH (sección de ofertas con contador) --------------------
// Descuento REAL: al activar, el motor escribe el promotional_price nativo en
// las variantes de los productos elegidos (ver src/flashSale.js). Todo detrás
// de la sesión del panel, salvo el bloque de lectura que viaja en /api/home/rails.

app.get('/api/flash', wrap(async (req, res) => {
  res.json(await flashSale.getConfigDetailed());
}));

// Buscador predictivo SÓLO minoristas para elegir los productos a mano.
app.get('/api/flash/search', wrap(async (req, res) => {
  res.json(await flashSale.search(req.query.q));
}));

// Guarda la configuración (productos, %, fecha de fin) SIN aplicar precios.
app.post('/api/flash', wrap(async (req, res) => {
  res.json({ ok: true, config: await flashSale.saveConfig(req.body) });
}));

// Aplica el descuento real en Tiendanube. Puede tardar (una escritura por variante).
app.post('/api/flash/activate', wrap(async (req, res) => {
  res.json(await flashSale.activate());
}));

// Suma productos a la oferta YA prendida: escribe sólo el precio de los nuevos
// y los anota en la libreta para restaurarlos al terminar (src/flashSale.js).
app.post('/api/flash/add', wrap(async (req, res) => {
  res.json(await flashSale.addItems(req.body || {}));
}));

// Cambia el precio o el % de UN producto con la oferta prendida (src/flashSale.js editItem).
app.post('/api/flash/edit', wrap(async (req, res) => {
  res.json(await flashSale.editItem(req.body || {}));
}));

// Restaura los precios anteriores y apaga la sección.
app.post('/api/flash/end', wrap(async (req, res) => {
  res.json(await flashSale.end());
}));

// ---- % DEL "COMBO FRECUENTE" --------------------------------------------
// El motor sólo hace de pasamanos hacia el Worker de descuentos de Cloudflare,
// que es quien lo aplica en el checkout y lo muestra en el modal de la ficha.
// Ver src/comboDiscount.js. Sin sección en el portal del equipo, a propósito:
// cambia un descuento real, igual que Ofertas flash.
app.get('/api/combo-discount', wrap(async (req, res) => {
  res.json(await comboDiscount.getState());
}));

app.post('/api/combo-discount', wrap(async (req, res) => {
  res.json(await comboDiscount.setPercent((req.body || {}).percent));
}));

// ---- CARRITOS ABANDONADOS (avisos por WhatsApp) --------------------------
// Pasamanos hacia el Worker de Cloudflare, que manda los avisos y guarda el
// registro. Ver src/cartRecovery.js. Sin sección en el portal del equipo:
// trae nombres y teléfonos de clientes, y el modo prende envíos reales.
app.get('/api/carritos/stats', wrap(async (req, res) => {
  res.json(await cartRecovery.getStats({ desde: req.query.desde, hasta: req.query.hasta }));
}));

app.post('/api/carritos/modo', wrap(async (req, res) => {
  res.json(await cartRecovery.setModo((req.body || {}).modo));
}));

app.post('/api/carritos/config', wrap(async (req, res) => {
  res.json(await cartRecovery.setConfig(req.body || {}));
}));

app.post('/api/carritos/plantillas', wrap(async (req, res) => {
  res.json(await cartRecovery.crearPlantilla((req.body || {}).cual));
}));

app.post('/api/carritos/lecturas', wrap(async (req, res) => {
  res.json(await cartRecovery.conectarLecturas());
}));

// ---- ASISTENTE IA DE LA TIENDA (el globito ✦) -----------------------------
// Las charlas las guarda el cotizador (cotizador-blacks, /api/ia-web) en
// Supabase; acá se leen y se cambian los ajustes. Ver src/asistenteWeb.js. Sin
// sección en el portal del equipo: las charlas pueden traer datos de clientes.
app.get('/api/asistente/charlas', wrap(async (req, res) => {
  res.json(await asistenteWeb.listar({ desde: req.query.desde, hasta: req.query.hasta, filtro: req.query.filtro, q: req.query.q }));
}));

app.get('/api/asistente/charla/:id', wrap(async (req, res) => {
  res.json(await asistenteWeb.detalle(req.params.id));
}));

app.post('/api/asistente/charla/:id/revisada', wrap(async (req, res) => {
  res.json(await asistenteWeb.marcarRevisada(req.params.id, (req.body || {}).revisada !== false));
}));

app.get('/api/asistente/ajustes', wrap(async (req, res) => {
  res.json(await asistenteWeb.getAjustes());
}));

app.post('/api/asistente/ajustes', wrap(async (req, res) => {
  res.json(await asistenteWeb.saveAjustes(req.body || {}));
}));

/* ======================= TRABAJOS REALIZADOS (bordados) ===================
 * Biblioteca de fotos de prendas ya personalizadas, para mostrarlas en la ficha
 * MAYORISTA ("así queda tu logo en esta prenda"). Se sube una vez y se engancha
 * a los productos donde aplica. Ver src/works.js y, en el theme,
 * snipplets/product/product-works.tpl.
 *
 * Todo pide sesión del panel salvo GET /api/works/product/:id, que lo llama la
 * tienda desde otro dominio (sólo lectura).                                   */

app.get('/api/works', wrap(async (req, res) => {
  res.json({ works: await works.list(), techniques: works.TECHNIQUES });
}));

app.get('/api/works/search', wrap(async (req, res) => {
  res.json(await works.searchProducts(req.query.q));
}));

// La foto viaja como multipart; el resto de los campos, como texto en el mismo form.
app.post('/api/works', upload.single('file'), wrap(async (req, res) => {
  const b = req.body || {};
  let products = [];
  try { products = JSON.parse(b.products || '[]'); } catch (_) { products = []; }
  res.json(await works.create({
    file: req.file,
    technique: b.technique,
    client: b.client,
    garment: b.garment,
    caption: b.caption,
    products,
  }));
}));

app.patch('/api/works/:id', wrap(async (req, res) => {
  res.json(await works.update(req.params.id, req.body || {}));
}));

app.post('/api/works/reorder', wrap(async (req, res) => {
  res.json(await works.reorder((req.body || {}).ids));
}));

app.delete('/api/works/:id', wrap(async (req, res) => {
  res.json(await works.remove(req.params.id));
}));

// PÚBLICO: lo consume la ficha de producto de la tienda.
app.options('/api/works/product/:id', publicGetCors);
app.get('/api/works/product/:id', publicGetCors, wrap(async (req, res) => {
  const items = await works.forProduct(req.params.id).catch((e) => {
    console.error('[works] forProduct:', e.message);
    return [];
  });
  // Las fotos casi no cambian: caché largo y revalidación en 2º plano, para que
  // ninguna ficha espere por esto y el motor no reciba una consulta por visita.
  res.setHeader('Cache-Control', 'public, max-age=300, stale-while-revalidate=3600');
  res.json({ items });
}));

/* PRECIOS A LA VISTA, SIN COMPRA (nov-2026). El precio que se MUESTRA en los
   mayoristas de las categorías elegidas; en Tiendanube siguen sin precio, así
   que no se pueden comprar. Ver src/precioVista.js. */
app.options('/api/precio-vista', publicGetCors);
app.get('/api/precio-vista', publicGetCors, wrap(async (req, res) => {
  const data = await precioVista.publico().catch((e) => {
    console.error('[precio-vista] publico:', e.message);
    return { productos: {} };
  });
  // Sin stale-while-revalidate largo: con 600 s el navegador seguía mostrando la
  // lista vieja hasta 10 min después de cargar un precio (19-nov).
  res.setHeader('Cache-Control', 'public, max-age=30');
  res.json(data);
}));

/* CORTES DEL ENVÍO FLEX (dic-2026). Qué días sale y hasta qué hora: con esto la
   tienda corrige el "Llega hoy" que calcula Tiendanube. Ver src/envioFlex.js.
   30 s de caché: un cambio de horario se tiene que ver enseguida. */
app.options('/api/envio-flex', publicGetCors);
app.get('/api/envio-flex', publicGetCors, wrap(async (req, res) => {
  res.setHeader('Cache-Control', 'public, max-age=30');
  res.json(await envioFlex.publico());
}));

// Panel del dueño. ⚠️ Guarda en /panel: el control de sesión mira sólo la ruta.
app.get('/api/envio-flex/panel', wrap(async (req, res) => {
  res.json(await envioFlex.panel());
}));
app.post('/api/envio-flex/panel', wrap(async (req, res) => {
  res.json({ ok: true, ...(await envioFlex.guardar(req.body || {})) });
}));

/* EQUIVALENTE MINORISTA (nov-2026): la ficha mayorista pregunta si la tienda
   vende ese producto por unidad, para ofrecer el link. Por palabras del nombre,
   con reglas conservadoras. Ver src/equivalenteMinorista.js. */
app.options('/api/minorista', publicGetCors);
app.get('/api/minorista', publicGetCors, wrap(async (req, res) => {
  const data = await equivalenteMinorista.buscar(String(req.query.nombre || '').slice(0, 200)).catch((e) => {
    console.error('[minorista]', e.message);
    return { producto: null };
  });
  res.setHeader('Cache-Control', 'public, max-age=600, stale-while-revalidate=3600');
  res.json(data);
}));

/* ARCHIVO DE PRODUCTOS PARA CHATGPT (dic-2026). La dirección se pega una vez en
   ChatGPT → Productos → "Usar una URL alojada". Si no hay datos confiables
   contesta 503, NUNCA un archivo vacío: cada lectura reemplaza el catálogo
   entero. Ver src/feedChatgpt.js. */
app.get('/feeds/chatgpt-productos.csv', wrap(async (req, res) => {
  let feed;
  try {
    feed = await feedChatgpt.obtener();
  } catch (e) {
    console.error('[feed-chatgpt]', e.message);
    res.setHeader('Retry-After', '600');
    res.setHeader('Cache-Control', 'no-store');
    return res.status(503).type('text/plain').send('Archivo no disponible por el momento.');
  }
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'inline; filename="chatgpt-productos.csv"');
  res.setHeader('Cache-Control', 'public, max-age=600');
  res.setHeader('Last-Modified', new Date(feed.at).toUTCString());
  res.send(feed.csv);
}));

// Panel del dueño: categorías, opciones y precio de cada producto.
app.get('/api/precio-vista/panel', wrap(async (req, res) => {
  res.json(await precioVista.panel({ force: req.query.force === '1' }));
}));

// ⚠️ Guarda en /panel y NO en /api/precio-vista: esa ruta está en la lista de
// abiertas del control de sesión, que mira sólo la ruta y no el método.
app.post('/api/precio-vista/panel', wrap(async (req, res) => {
  res.json({ ok: true, ...(await precioVista.guardar(req.body || {})) });
}));

// Crea el campo personalizado "Precio a la vista" en Tiendanube (botón del panel),
// para cargar el precio desde allá sin volver comprable el producto.
app.post('/api/precio-vista/panel/campo', wrap(async (req, res) => {
  res.json({ ok: true, ...(await precioVista.crearCampo()) });
}));

/* ========================= PORTAL DEL EQUIPO =============================
 * Una entrada aparte para que alguien cargue contenido sin ver el panel entero.
 * La config (activado / contraseña / secciones) la maneja el DUEÑO desde
 * /api/team, que queda detrás de su propia sesión. Ver src/teamPortal.js.     */

app.get('/api/team', wrap(async (req, res) => {
  res.json(await teamPortal.getConfig());
}));

app.post('/api/team', sameOrigin, wrap(async (req, res) => {
  const b = req.body || {};
  res.json(await teamPortal.saveConfig({
    enabled: b.enabled,
    sections: b.sections,
    password: b.password,
  }));
}));

function sameOrigin(req, res, next) {
  const origin = req.get('origin');
  if (origin) {
    try {
      if (new URL(origin).host !== req.get('host')) return res.status(403).json({ error: 'Origen no permitido.' });
    } catch (_) { return res.status(403).json({ error: 'Origen no permitido.' }); }
  }
  return next();
}

app.get('/api/team/users', wrap(async (req, res) => {
  res.json({ users: await teamUsers.listUsers(), catalog: teamUsers.catalog() });
}));

app.post('/api/team/users', sameOrigin, wrap(async (req, res) => {
  res.status(201).json(await teamUsers.createUser(req.body?.email, req.body?.sections));
}));

app.patch('/api/team/users/:id', sameOrigin, wrap(async (req, res) => {
  res.json(await teamUsers.updateUser(req.params.id, req.body || {}));
}));

app.post('/api/team/users/:id/reset-password', sameOrigin, wrap(async (req, res) => {
  res.json(await teamUsers.resetPassword(req.params.id));
}));

/* Login del equipo. Es la única ruta del portal abierta sin sesión, así que
   lleva un freno de fuerza bruta simple en memoria: la comparación con scrypt
   ya es lenta a propósito, pero sin límite igual se puede probar en loop. */
const intentos = new Map(); // ip -> { n, hasta }
const MAX_INTENTOS = 8;
const BLOQUEO_MS = 10 * 60_000;

app.post('/api/team/login', wrap(async (req, res) => {
  const ip = req.socket.remoteAddress || 'desconocida';
  const ahora = Date.now();
  const reg = intentos.get(ip);
  if (reg && reg.hasta > ahora && reg.n >= MAX_INTENTOS) {
    const min = Math.ceil((reg.hasta - ahora) / 60000);
    return res.status(429).json({ error: `Demasiados intentos. Probá de nuevo en ${min} min.` });
  }

  const r = await teamPortal.login((req.body || {}).password);
  if (!r.ok) {
    const n = (reg && reg.hasta > ahora ? reg.n : 0) + 1;
    intentos.set(ip, { n, hasta: ahora + BLOQUEO_MS });
    return res.status(401).json({ error: r.error });
  }

  intentos.delete(ip);
  res.setHeader('Set-Cookie', [r.cookie, ownerSession.clearCookie(), teamUsers.clearCookie()]);
  res.json({ ok: true, sections: r.sections });
}));

app.post('/api/team/user-login', sameOrigin, wrap(async (req, res) => {
  let account = 'invalid';
  try { account = teamUsers.normalizeEmail(req.body?.email); } catch (_) {}
  const ip = `user:${account}:${req.socket.remoteAddress || 'desconocida'}`;
  const ahora = Date.now();
  const reg = intentos.get(ip);
  if (reg && reg.hasta > ahora && reg.n >= MAX_INTENTOS) {
    const min = Math.ceil((reg.hasta - ahora) / 60000);
    return res.status(429).json({ error: `Demasiados intentos. Probá de nuevo en ${min} min.` });
  }
  const result = await teamUsers.login(req.body?.email, req.body?.password);
  if (!result) {
    const n = (reg && reg.hasta > ahora ? reg.n : 0) + 1;
    intentos.set(ip, { n, hasta: ahora + BLOQUEO_MS });
    return res.status(401).json({ error: 'Mail o contraseña incorrectos.' });
  }
  intentos.delete(ip);
  res.setHeader('Set-Cookie', [result.cookie, ownerSession.clearCookie(), teamPortal.cookieDeSalida()]);
  res.json({ ok: true, ...result.user });
}));

app.post('/api/team/logout', wrap(async (req, res) => {
  res.setHeader('Set-Cookie', [teamPortal.cookieDeSalida(), await teamUsers.logout(req), ownerSession.clearCookie()]);
  res.json({ ok: true });
}));

app.post('/api/team/password', sameOrigin, wrap(async (req, res) => {
  const user = await teamUsers.sessionFor(req);
  if (!user) return res.status(401).json({ error: 'Sesión requerida.' });
  res.json(await teamUsers.changePassword(user, req.body?.currentPassword, req.body?.newPassword));
}));

/* Qué secciones tiene habilitadas la sesión que está mirando. Lo llama
   equipo.js al cargar para dibujar sólo lo que corresponde. */
app.get('/api/team/session', wrap(async (req, res) => {
  const user = await teamUsers.sessionFor(req);
  if (user) return res.json({ ok: true, mode: 'user', email: user.email, sections: user.sections,
    mustChangePassword: user.must_change_password });
  const team = await teamPortal.sessionFor(req).catch(() => null);
  if (!team) return res.status(401).json({ error: 'Sesión requerida.', needLogin: true });
  res.json({ ok: true, mode: 'shared', sections: team.sections });
}));

app.get('/api/team/calendar', wrap(async (req, res) => {
  const days = Math.min(Math.max(Number(req.query.days) || 30, 1), 60);
  const { rows } = await pool.query(`SELECT c.id, c.scheduled_date, c.scheduled_time, c.platform,
      c.post_type, c.pillar, c.pillar_detail, c.theme_title, c.status, c.objective, c.reel_brief,
      a.caption, a.hashtags, a.status AS asset_status
    FROM content_calendar c
    LEFT JOIN LATERAL (SELECT caption, hashtags, status FROM generated_assets
      WHERE calendar_id = c.id AND status <> 'discarded' ORDER BY id DESC LIMIT 1) a ON true
    WHERE c.scheduled_date BETWEEN (now() AT TIME ZONE 'America/Argentina/Buenos_Aires')::date - 7
      AND (now() AT TIME ZONE 'America/Argentina/Buenos_Aires')::date + $1::int
    ORDER BY c.scheduled_date, c.scheduled_time NULLS LAST, c.id`, [days]);
  res.json({ items: rows });
}));

/* =========================================================================
 * AUTORIZACIÓN OAuth de la app de Tiendanube (Partners)
 *
 * Se usa UNA sola vez para conseguir el access_token de la app registrada en
 * Partners (TIENDANUBE_APP_ID + TIENDANUBE_APP_CLIENT_SECRET). Ese token, a
 * diferencia del de Google, NO vence nunca por sí solo (confirmado en la doc
 * oficial de Tiendanube): sólo se invalida si se genera uno nuevo para la
 * misma app o si se desinstala la app del panel de la tienda. O sea que este
 * flujo se corre una vez y no hace falta repetirlo — si el token empieza a
 * fallar más adelante, la causa es una de esas dos, no una expiración.
 *
 * Requiere que en Partners, dentro de la configuración de la app, la
 * "Redirect URL" apunte exactamente a
 * ${PUBLIC_BASE_URL}/api/tiendanube/oauth/callback
 * ========================================================================= */
let tnOauthState = null; // { value, expira } — de un solo uso, vive 5 min (lo que dura el code de Tiendanube)

// Sólo para estas dos páginas HTML de diagnóstico: no hay un esc() global en
// el server (el del dashboard vive en el navegador, en dashboard.js).
const escHtml = (s) => String(s == null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

app.get('/api/tiendanube/oauth/start', wrap(async (req, res) => {
  const appId = process.env.TIENDANUBE_APP_ID;
  if (!appId) {
    return res.status(400).send('Falta TIENDANUBE_APP_ID en las variables de entorno.');
  }
  tnOauthState = { value: crypto.randomBytes(16).toString('hex'), expira: Date.now() + 5 * 60_000 };
  const url = `https://www.tiendanube.com/apps/${appId}/authorize?state=${tnOauthState.value}`;
  res.redirect(url);
}));

app.get('/api/tiendanube/oauth/callback', wrap(async (req, res) => {
  const { code, state, error } = req.query;
  const fail = (msg) => res.status(400).send(`<!doctype html><meta charset="utf-8">
    <body style="font-family:system-ui;background:#111;color:#eee;padding:40px;max-width:640px;margin:0 auto">
    <h2>No se pudo autorizar</h2><p>${msg}</p>
    <p><a href="/api/tiendanube/oauth/start" style="color:#e85d1b">Volver a intentar</a></p>`);

  if (error) return fail(`Tiendanube devolvió: ${error}`);
  if (!code) return fail('Faltó el código de autorización.');
  if (!tnOauthState || state !== tnOauthState.value) {
    return fail('El "state" no coincide o ya se usó. Volvé a arrancar el proceso desde el botón.');
  }
  if (Date.now() > tnOauthState.expira) return fail('Se venció el tiempo (5 min). Volvé a arrancar.');
  tnOauthState = null; // de un solo uso

  const appId = process.env.TIENDANUBE_APP_ID;
  const secret = process.env.TIENDANUBE_APP_CLIENT_SECRET;
  if (!appId || !secret) return fail('Faltan TIENDANUBE_APP_ID o TIENDANUBE_APP_CLIENT_SECRET en el servidor.');

  const tokenRes = await fetch('https://www.tiendanube.com/apps/authorize/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ client_id: appId, client_secret: secret, grant_type: 'authorization_code', code }),
  });
  const data = await tokenRes.json().catch(() => ({}));
  if (!tokenRes.ok || !data.access_token) {
    return fail(`Tiendanube respondió: ${escHtml(JSON.stringify(data))}`);
  }

  // El token se MUESTRA una sola vez acá. No se guarda solo en ningún lado:
  // hay que copiarlo a mano a TIENDANUBE_ACCESS_TOKEN (.env local y variables
  // de Render) y reiniciar el servicio. Así queda igual que hoy: una única
  // variable de entorno, sin que el motor tenga que administrar el secreto.
  res.send(`<!doctype html><meta charset="utf-8">
    <body style="font-family:system-ui;background:#111;color:#eee;padding:40px;max-width:640px;margin:0 auto;line-height:1.6">
    <h2>✔ Autorizado</h2>
    <p>Copiá este valor a <code>TIENDANUBE_ACCESS_TOKEN</code> en tu <code>.env</code> local y en las variables de
    entorno de Render, y reiniciá el servicio. Esta pantalla no vuelve a mostrarlo.</p>
    <textarea readonly onclick="this.select()" style="width:100%;height:70px;background:#000;color:#0f0;
      font-family:monospace;font-size:13px;padding:10px;border-radius:8px;border:1px solid #333">${escHtml(data.access_token)}</textarea>
    <p style="color:#999;font-size:13px">Tienda (user_id): ${escHtml(String(data.user_id || ''))} ·
    Permisos otorgados: ${escHtml(String(data.scope || ''))}</p>
    <p style="color:#999;font-size:13px">Este token de Tiendanube NO vence solo. Sólo se invalida si volvés a correr
    esta autorización (genera uno nuevo) o si desinstalás la app desde el panel de la tienda.</p>`);
}));

// sendBeacon manda text/plain para evitar el preflight: se parsea a mano.
app.post('/api/leads/click', leadCors, express.text({ type: '*/*', limit: '16kb' }), wrap(async (req, res) => {
  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch (_) { body = null; } }
  if (!body || typeof body !== 'object') return res.status(400).json({ error: 'payload inválido' });

  const cut = (v, n = 200) => (v == null ? null : String(v).slice(0, n));
  await pool.query(
    `INSERT INTO lead_clicks (lead_type, contact_channel, item_name, page_type, page_path, campaign, source, click_id, ref)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [cut(body.lead_type, 20), cut(body.contact_channel, 60), cut(body.item_name), cut(body.page_type, 40),
      cut(body.page_path, 300), cut(body.campaign, 150), cut(body.source, 40), cut(body.click_id, 200), cut(body.ref, 20)]
  );
  res.json({ ok: true });
}));

// Últimas consultas, para cruzarlas por hora con los chats que entraron.
app.get('/api/leads/recent', wrap(async (req, res) => {
  const days = Math.min(Math.max(Number(req.query.days) || 14, 1), 90);
  const { rows } = await pool.query(
    `SELECT id, lead_type, contact_channel, item_name, page_type, page_path, campaign, source, ref,
            created_at AT TIME ZONE $2 AS hora_local, created_at
     FROM lead_clicks
     WHERE created_at >= now() - ($1 || ' days')::interval
     ORDER BY created_at DESC LIMIT 200`,
    [String(days), config.timezone]
  );
  res.json({ days, items: rows });
}));

/* ----------------------- PAUTA COMPARADA (Meta vs Google) -----------------------
 * Ver src/adsPerformance.js: los dos canales medidos con la MISMA vara para
 * poder decidir a dónde va el presupuesto. Cache de 10 minutos porque son
 * varias llamadas a Analytics + Meta y el panel lo pide seguido.
 * ------------------------------------------------------------------------------ */
const perfCache = new Map();
const PERF_TTL_MS = 10 * 60 * 1000;

async function paidReport(days, { fresh = false } = {}) {
  const { getLeadValue } = require('./settings');
  const valorConsulta = await getLeadValue();
  const key = `d${days}v${valorConsulta}`;
  const hit = perfCache.get(key);
  if (!fresh && hit && Date.now() - hit.at < PERF_TTL_MS) return hit.data;
  const { paidPerformance } = require('./adsPerformance');
  const data = await paidPerformance({ days, valorConsulta });
  perfCache.set(key, { data, at: Date.now() });
  return data;
}

app.get('/api/ads/performance', wrap(async (req, res) => {
  const { getLeadValueDetail } = require('./settings');
  const days = [7, 14, 30, 60, 90].includes(Number(req.query.days)) ? Number(req.query.days) : 30;
  const [data, lead] = await Promise.all([
    paidReport(days, { fresh: req.query.fresh === '1' }),
    getLeadValueDetail(),
  ]);
  res.json({ ...data, leadValue: lead });
}));

/* Cuánto vale una consulta mayorista: sin esto, las campañas que van a la
 * sección sin carrito no se pueden poner en la misma escala que las de venta. */
app.post('/api/ads/lead-value', wrap(async (req, res) => {
  const { setLeadValue, getLeadValueDetail } = require('./settings');
  const b = req.body || {};
  await setLeadValue({ ticket: Number(b.ticket) || 0, cierrePct: Number(b.cierrePct) || 0, valor: Number(b.valor) || 0 });
  perfCache.clear(); // el valor entra en el cálculo: hay que recalcular
  res.json({ ok: true, ...(await getLeadValueDetail()) });
}));

// Diagnóstico narrativo con IA sobre ese mismo informe (texto: sin costo de imagen).
app.post('/api/ads/performance/ai', wrap(async (req, res) => {
  const { analyzePaidPerformance } = require('./adsPerformance');
  const body = req.body || {};
  const days = [7, 14, 30, 60, 90].includes(Number(body.days)) ? Number(body.days) : 30;
  const report = await paidReport(days);
  if (!report.ok) return res.status(400).json({ error: report.error });
  res.json(await analyzePaidPerformance(report, { contexto: textOrNull(body.contexto) || '' }));
}));

app.get('/api/ads/audit', wrap(async (req, res) => {
  res.json(adsAuditCache || { available: false });
}));

app.post('/api/ads/audit', wrap(async (req, res) => {
  const { runAdsAudit } = require('./adsAudit');
  adsAuditCache = { available: true, ...(await runAdsAudit()) };
  res.json(adsAuditCache);
}));

// Sincroniza la disponibilidad del catálogo de Meta con el stock real de Tiendanube.
// apply=false (default): dry-run, sólo informa. apply=true: corrige por API.
// only: array de retailer_id (id de variante) — corrige SÓLO esos talles y deja el
// resto del catálogo intacto. Es lo que manda el panel cuando el dueño destilda
// alguna fila; sin `only` se corrige todo lo desalineado (lo que hace el cron).
app.post('/api/catalog/sync', wrap(async (req, res) => {
  const { syncCatalogAvailability } = require('./catalogSync');
  const body = req.body || {};
  const only = Array.isArray(body.only) ? body.only.map(String).filter(Boolean) : null;
  const aplicar = Boolean(body.apply);
  // La PREVIA (apply:false) sigue andando aunque esté pausado: sólo lee, y es
  // lo que deja ver qué haría si se volviera a prender. Se frena la escritura.
  if (aplicar && await metaPausa.estaPausado('sync')) {
    return res.json(metaPausa.respuestaPausada('sync'));
  }
  res.json(await syncCatalogAvailability({ apply: aplicar, only }));
}));

// Versión cron: corre todos los días después del sync de productos (06:45 ARG),
// así el catálogo de anuncios amanece alineado con el stock del día.
app.post('/api/cron/sync-catalog', authCron, wrap(async (req, res) => {
  if (await metaPausa.estaPausado('sync')) return res.json(metaPausa.respuestaPausada('sync'));
  const { syncCatalogAvailability, syncCatalogPrices } = require('./catalogSync');
  const disponibilidad = await syncCatalogAvailability({ apply: true });
  // Precios también (16-nov-2026): la integración nativa los dejaba viejos y el
  // remarketing de catálogo mostraba precios que la tienda ya no cobraba. Si
  // falla no frena lo de stock, que ya se aplicó.
  let precios;
  try { precios = await syncCatalogPrices({ apply: true }); } catch (err) { precios = { error: err.message }; }
  res.json({ ok: true, ...disponibilidad, precios });
}));

/* --------------------- CONJUNTO CURADO DE ANUNCIOS ---------------------- *
 * Arma el product set con el que conviene anunciar (sin mayorista, sin curva
 * rota, en temporada, un item por producto). NO toca el catálogo: sólo
 * escribe la lista del conjunto. apply=false es un dry-run completo.        */
app.post('/api/catalog/ad-set', wrap(async (req, res) => {
  const aplicar = Boolean(req.body && req.body.apply);
  if (aplicar && await metaPausa.estaPausado('ad_set')) {
    return res.json(metaPausa.respuestaPausada('ad_set'));
  }
  const { buildAdSet } = require('./adCatalogSet');
  res.json(await buildAdSet({ apply: aplicar }));
}));

// Último cálculo guardado, para abrir el panel sin esperar los 20-40 s que
// tarda recalcular (catálogo de Meta + GA4 + Meta Ads + Google Ads).
app.get('/api/catalog/ad-set', wrap(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT m.product_id, m.retailer_id, m.in_set, m.score, m.tier, m.season, m.reason,
            m.fail_streak, m.entered_at, m.updated_at,
            p.name, p.brand, p.image_url, p.stock, p.sizes_in_stock, p.sizes_total,
            p.price, p.promo_price, p.sales_30d
       FROM ad_set_members m JOIN products_cache p ON p.id = m.product_id
      ORDER BY m.in_set DESC, m.score DESC NULLS LAST`
  );
  const calculado = rows.length ? rows.reduce((a, r) => (r.updated_at > a ? r.updated_at : a), rows[0].updated_at) : null;
  res.json({
    calculado_at: calculado,
    en_el_conjunto: rows.filter((r) => r.in_set).length,
    productos: rows.filter((r) => r.in_set),
    fuera: rows.filter((r) => !r.in_set),
  });
}));

// Versión cron: cada 6 h. El stock se mueve en el día, pero el elenco de los
// anuncios no debe cambiar cada hora — con la histéresis del módulo, rotar
// cuatro veces por día es suficiente y no desordena la entrega de Meta.
app.post('/api/cron/ad-set', authCron, wrap(async (req, res) => {
  if (await metaPausa.estaPausado('ad_set')) return res.json(metaPausa.respuestaPausada('ad_set'));
  const { buildAdSet } = require('./adCatalogSet');
  res.json({ ok: true, ...(await buildAdSet({ apply: true })) });
}));

/* Prender y apagar lo automático hacia Meta. Es una PAUSA, no un borrado: el
   código de los dos módulos queda intacto y volver a prenderlos es un clic. */
app.get('/api/meta/pausa', wrap(async (req, res) => {
  res.json(await metaPausa.estado({ force: true }));
}));

app.post('/api/meta/pausa', wrap(async (req, res) => {
  const b = req.body || {};
  res.json({ ok: true, ...(await metaPausa.guardar(b.pausados)) });
}));

// Atribución por pieza: sesiones/compras de Google Analytics cuyas campañas empiezan
// con engine_ (los links con UTM que arma el motor llevan engine_<calendarId>).
let attributionCache = { data: null, at: 0 };
app.get('/api/metrics/attribution', wrap(async (req, res) => {
  const { runReport, isEnabled } = require('./analytics');
  if (!isEnabled()) return res.json({ enabled: false });
  // 15 min: Analytics ya tarda horas en procesar las campañas; no sumarle una hora más.
  if (attributionCache.data && Date.now() - attributionCache.at < 15 * 60 * 1000) {
    return res.json(attributionCache.data);
  }

  // Por campaña (= pieza del calendario) Y por utm_content: en una cadena de historias el
  // contenido dice qué historia fue ('p<id del producto>' o 'portada').
  const report = await runReport({
    dateRanges: [{ startDate: '28daysAgo', endDate: 'today' }],
    // + la página de llegada: los links de las cadenas armadas antes del 27-nov dicen todos
    // utm_content=cadena, pero cada uno lleva a la ficha de SU producto, así que la página
    // de llegada igual dice qué historia fue.
    dimensions: [{ name: 'sessionCampaignName' }, { name: 'sessionManualAdContent' }, { name: 'landingPage' }],
    metrics: [{ name: 'sessions' }, { name: 'ecommercePurchases' }, { name: 'purchaseRevenue' }],
    dimensionFilter: {
      filter: { fieldName: 'sessionCampaignName', stringFilter: { matchType: 'BEGINS_WITH', value: 'engine_' } },
    },
    limit: 1000,
  }).catch((err) => { console.warn('[server] Atribución GA falló:', err.message); return null; });

  // Handle de la ficha → id del producto, para las llegadas sin utm_content propio.
  const handles = [...new Set(((report && report.rows) || [])
    .map((r) => (r.dimensionValues[2].value.match(/^\/productos\/([^/?#]+)/) || [])[1]).filter(Boolean))];
  const porHandle = new Map();
  if (handles.length) {
    const { rows: hr } = await pool.query(
      `SELECT id, COALESCE(permalink, raw->'handle'->>'es') AS handle FROM products_cache
        WHERE COALESCE(permalink, raw->'handle'->>'es') = ANY($1)`, [handles]
    );
    hr.forEach((r) => porHandle.set(r.handle, Number(r.id)));
  }

  const porCampana = new Map();
  for (const r of (report && report.rows) || []) {
    const campaign = r.dimensionValues[0].value;
    const contenido = r.dimensionValues[1].value;
    const m = { sessions: Number(r.metricValues[0].value), purchases: Number(r.metricValues[1].value), revenue: Number(r.metricValues[2].value) };
    if (!porCampana.has(campaign)) {
      porCampana.set(campaign, {
        campaign,
        calendarId: Number((campaign.match(/^engine_(\d+)$/) || [])[1]) || null,
        sessions: 0, purchases: 0, revenue: 0, historias: [],
      });
    }
    const it = porCampana.get(campaign);
    it.sessions += m.sessions; it.purchases += m.purchases; it.revenue += m.revenue;
    const landing = r.dimensionValues[2].value;
    let prod = contenido.match(/^p(\d+)$/);
    let clave = prod || contenido === 'portada' ? contenido : null;
    if (!clave && contenido === 'cadena') {
      const handle = (landing.match(/^\/productos\/([^/?#]+)/) || [])[1];
      if (handle && porHandle.has(handle)) { prod = [null, porHandle.get(handle)]; clave = `p${porHandle.get(handle)}`; }
      else if (landing === '/' || landing === '') clave = 'portada';
    }
    if (clave) {
      const ya = it.historias.find((h) => h.contenido === clave);
      if (ya) { ya.sessions += m.sessions; ya.purchases += m.purchases; ya.revenue += m.revenue; }
      else it.historias.push({ contenido: clave, product_id: prod ? Number(prod[1]) : null, ...m });
    }
  }
  const parsed = [...porCampana.values()];

  // Cruce con el calendario para mostrar QUÉ pieza era (tema, pilar, fecha) y, en las
  // cadenas, el nombre del producto de cada historia.
  const ids = parsed.map((p) => p.calendarId).filter(Boolean);
  let slots = new Map();
  if (ids.length) {
    const { rows: slotRows } = await pool.query(
      `SELECT id, theme_title, pillar_detail, pillar, post_type, scheduled_date, story_chain IS NOT NULL AS cadena
       FROM content_calendar WHERE id = ANY($1)`, [ids]
    ).catch(() => pool.query(
      `SELECT id, theme_title, pillar_detail, pillar, post_type, scheduled_date FROM content_calendar WHERE id = ANY($1)`, [ids]
    ));
    slots = new Map(slotRows.map((s) => [s.id, s]));
  }
  const prodIds = [...new Set(parsed.flatMap((p) => p.historias.map((h) => h.product_id)).filter(Boolean))];
  const nombres = new Map();
  if (prodIds.length) {
    const { rows: pr } = await pool.query('SELECT id, name FROM products_cache WHERE id = ANY($1::bigint[])', [prodIds]);
    pr.forEach((r) => nombres.set(Number(r.id), r.name));
  }
  const items = parsed
    .map((p) => ({
      ...p,
      historias: p.historias
        .map((h) => ({ ...h, name: h.contenido === 'portada' ? 'Portada' : (nombres.get(h.product_id) || `Producto ${h.product_id}`) }))
        .sort((a, b) => b.sessions - a.sessions),
      slot: slots.get(p.calendarId) || null,
    }))
    .sort((a, b) => b.sessions - a.sessions);

  const out = { enabled: true, days: 28, items };
  attributionCache = { data: out, at: Date.now() };
  res.json(out);
}));

// Serie semanal de alcance (para el gráfico del panel): suma el reach de las piezas
// publicadas agrupado por semana de publicación programada (últimas 12 semanas).
app.get('/api/insights/weekly-reach', wrap(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT to_char(date_trunc('week', c.scheduled_date), 'YYYY-MM-DD') AS week,
            SUM(COALESCE(i.reach, 0))::int AS reach,
            SUM(COALESCE(i.impressions, 0))::int AS impressions,
            COUNT(*)::int AS posts
     FROM post_insights i
     JOIN generated_assets a ON a.id = i.asset_id
     JOIN content_calendar c ON c.id = a.calendar_id
     WHERE c.scheduled_date >= CURRENT_DATE - 84
     GROUP BY 1 ORDER BY 1`
  );
  res.json(rows);
}));

// Sincroniza el catálogo COMPLETO con Tiendanube a demanda (el cron diario ya lo
// hace solo a las 06:45 ARG; este endpoint es para no esperar esa corrida cuando
// hay un producto nuevo y todavía no aparece en el buscador del panel).
app.post('/api/products/sync', wrap(async (req, res) => {
  const { syncProducts } = require('../scripts/sync-products');
  const result = await syncProducts();
  // El catálogo cambió: los rieles del home tienen que rearmarse con el stock
  // nuevo en vez de esperar a que venza la caché de 15 minutos.
  invalidateRails();
  res.json({ ok: true, ...result });
}));

app.get('/api/products', wrap(async (req, res) => {
  const raw = String(req.query.q || '').trim().slice(0, 120);
  // Si pegan la URL pública, buscamos por el último tramo (el permalink) en vez de
  // exigir que palabras del dominio como "https", "com" o "productos" existan en
  // la ficha. En URLs del administrador también rescatamos un id numérico largo.
  let searchSource = raw;
  let urlNumericId = 0;
  if (/^https?:\/\//i.test(raw)) {
    try {
      const parsed = new URL(raw);
      const segments = parsed.pathname.split('/').map((s) => decodeURIComponent(s).trim()).filter(Boolean);
      const slug = [...segments].reverse().find((s) => !['productos', 'products', 'admin'].includes(s.toLowerCase()));
      if (slug) searchSource = slug;
      const numericSegment = [...segments].reverse().find((s) => /^\d{5,}$/.test(s));
      if (numericSegment) urlNumericId = Number(numericSegment);
    } catch (_) { /* una URL mal formada sigue funcionando como búsqueda de texto */ }
  }
  const normalized = searchSource.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ').trim();
  const words = normalized.split(/\s+/).filter((w) => w.length >= 2).slice(0, 8);
  const patterns = words.length ? words.map((w) => `%${w}%`) : ['%'];
  const numericId = urlNumericId || (/^\d+$/.test(searchSource) ? Number(searchSource) : 0);
  // Busca como escribe una persona: sin importar tildes, por varias palabras, marca,
  // categoría, handle/URL o id de Tiendanube. Antes era un único ILIKE sobre `name`:
  // "chomba micropique" no encontraba una ficha si el catálogo tenía otra puntuación,
  // y pegar la URL de Tiendanube no servía para nada.
  const haystack = `translate(lower(concat_ws(' ', name, COALESCE(brand,''), COALESCE(category,''), COALESCE(permalink,''), id::text)), 'áéíóúñü', 'aeiounu')`;
  const nameNorm = `translate(lower(name), 'áéíóúñü', 'aeiounu')`;
  const { rows } = await pool.query(
    `SELECT id, name, brand, category, price, promo_price, stock, image_url, permalink, synced_at
       FROM products_cache
      WHERE published IS NOT FALSE
        AND ($2::bigint > 0 AND id = $2 OR ${haystack} LIKE ALL($1::text[]))
      ORDER BY CASE
        WHEN $2::bigint > 0 AND id = $2 THEN 0
        WHEN ${nameNorm} = $3 THEN 1
        WHEN ${nameNorm} LIKE ($3 || '%') THEN 2
        ELSE 3 END,
        COALESCE(stock, 0) DESC, synced_at DESC
      LIMIT 50`,
    [patterns, numericId, normalized]
  );
  res.json(rows);
}));

// Análisis de productos: ventas (30d) + stock + si califica para protagonizar contenido.
app.get('/api/products/analytics', wrap(async (req, res) => {
  const { contentEligibility } = require('./productScore');
  const sizeCols = 'sizes_total, sizes_in_stock, size_coverage';
  const [winners, needVisibility, retail, totals] = await Promise.all([
    pool.query(`SELECT id, name, brand, price, promo_price, stock, sales_30d, image_url, ${sizeCols}
                FROM products_cache WHERE sales_30d > 0 ORDER BY sales_30d DESC LIMIT 15`),
    pool.query(`SELECT id, name, brand, price, stock, sales_30d, image_url, ${sizeCols}
                FROM products_cache WHERE stock >= 10 AND COALESCE(sales_30d,0) = 0 AND price > 0
                ORDER BY stock DESC LIMIT 15`),
    // Minoristas: precio > 0 y stock finito > 0. Todos, para chequear sincronización.
    pool.query(`SELECT id, name, brand, price, promo_price, stock, sales_30d, image_url, ${sizeCols}
                FROM products_cache WHERE price > 0 AND stock > 0 ORDER BY name ASC LIMIT 100`),
    pool.query(`SELECT count(*)::int total,
                       count(*) FILTER (WHERE stock > 0)::int con_stock,
                       count(*) FILTER (WHERE sales_30d > 0)::int con_ventas,
                       count(*) FILTER (WHERE price > 0 AND stock > 0)::int retail,
                       count(*) FILTER (WHERE stock IS NULL OR price IS NULL OR price <= 0)::int mayorista,
                       COALESCE(sum(sales_30d),0)::int unidades
                FROM products_cache`),
  ]);
  // content: {ok, reason} — si el producto puede protagonizar piezas de producto/promo.
  const withEligibility = (rows) => rows.map((p) => ({ ...p, content: contentEligibility(p) }));
  res.json({
    winners: withEligibility(winners.rows),
    needVisibility: withEligibility(needVisibility.rows),
    retail: withEligibility(retail.rows),
    totals: totals.rows[0],
  });
}));

// Condiciones mayoristas (editables) que entran al copy de las piezas mayoristas.
app.get('/api/wholesale', wrap(async (req, res) => {
  res.json(await getWholesaleSettings());
}));
app.post('/api/wholesale', wrap(async (req, res) => {
  const { min_qty, conditions, discount_note, contact } = req.body || {};
  res.json(await saveWholesaleSettings({ min_qty: min_qty ? Number(min_qty) : null, conditions, discount_note, contact }));
}));

// Datos verificados de la empresa (de la web oficial): se inyectan a TODOS los copys
// como fuente de verdad para que la IA no invente trayectoria/envíos/plazos/cuotas.
app.get('/api/company-info', wrap(async (req, res) => {
  const cf = await getCompanyFacts();
  let noData = cf.no_data;
  if (typeof noData === 'string') { try { noData = JSON.parse(noData); } catch (_) { noData = null; } }
  res.json({ facts_summary: cf.facts_summary, no_data: noData, updated_at: cf.updated_at });
}));
app.post('/api/company-info/sync', wrap(async (req, res) => {
  res.json(await syncCompanyInfo());
}));

/* ----------------------- Generación / Assets ----------------------- */
// Slots generándose AHORA (en memoria): la generación con el director de arte + varias
// escenas de IA puede tardar 1-3 min, así que corre en segundo plano y el panel poolea
// este estado en vez de quedar bloqueado. Se limpia solo al terminar (o por timeout).
const generatingSlots = new Map(); // calendarId -> { startedAt, error }
const GENERATION_TIMEOUT_MS = 6 * 60 * 1000;

app.get('/api/generating', wrap(async (req, res) => {
  // Limpieza defensiva de trabajos "colgados" (ej. si el proceso reinició a mitad).
  const now = Date.now();
  for (const [gid, info] of generatingSlots) {
    if (!info.error && now - info.startedAt > GENERATION_TIMEOUT_MS) generatingSlots.delete(gid);
  }
  const ids = [];
  const errors = {};
  for (const [gid, info] of generatingSlots) {
    if (info.error) { errors[gid] = info.error; } else { ids.push(gid); }
  }
  res.json({ ids, errors });
}));

app.post('/api/generate/:calendarId', wrap(async (req, res) => {
  const id = intParam(req.params.calendarId);
  if (!id) return res.status(400).json({ error: 'calendarId inválido' });

  const { rows } = await pool.query('SELECT * FROM content_calendar WHERE id = $1', [id]);
  let slot = rows[0];
  if (!slot) return res.status(404).json({ error: 'No existe ese slot de calendario' });
  if (slot.pillar === 'repost') return res.status(400).json({ error: 'Los slots de repost/descanso no se generan.' });
  if (generatingSlots.has(id) && !generatingSlots.get(id).error) {
    return res.status(409).json({ error: 'Esta pieza ya se está generando.' });
  }

  // Regenerar cambiando el tema/ángulo: se persiste en el slot y se usa al generar.
  const body = req.body || {};
  const newDetail = typeof body.pillarDetail === 'string' ? body.pillarDetail.trim() : null;
  const newTheme = typeof body.theme === 'string' ? body.theme.trim() : null;
  // En una cadena de historias los productos se cambian desde "Editar cadena" (hasta 15);
  // acá la lista tiene tope de 4 y la recortaría.
  const hasProductSelection = !slot.story_chain && (body.productIds !== undefined || body.product_ids !== undefined || body.product_id !== undefined);
  const selectedProductIds = hasProductSelection
    ? idListParam(body.productIds ?? body.product_ids, body.product_id)
    : null;
  if (newDetail || newTheme) {
    await pool.query(
      `UPDATE content_calendar SET pillar_detail = COALESCE($2, pillar_detail), theme_title = COALESCE($3, theme_title) WHERE id = $1`,
      [id, newDetail, newTheme]
    );
  }
  // El modal de regeneración también permite corregir el producto. Se persiste ANTES
  // de disparar el trabajo para que la generación use exactamente la ficha elegida y
  // no vuelva a pasar por el matcheo automático. Una lista vacía vuelve a automático.
  if (hasProductSelection) {
    await pool.query(
      `UPDATE content_calendar SET forced_product_id = $2, forced_product_ids = $3::jsonb WHERE id = $1`,
      [id, selectedProductIds[0] || null, JSON.stringify(selectedProductIds)]
    );
  }
  if (newDetail || newTheme || hasProductSelection) {
    const { rows: r2 } = await pool.query('SELECT * FROM content_calendar WHERE id = $1', [id]);
    slot = r2[0];
  }

  const template = VALID_TEMPLATES.includes(body.template) ? body.template : null;
  // Dirección de arte elegida a mano: cómo tiene que resolverse la imagen de la pieza.
  const artMode = ['generativa', 'foto', 'tipografica'].includes(body.artMode) ? body.artMode : null;
  const artBrief = typeof body.artBrief === 'string' ? body.artBrief.trim().slice(0, 400) : null;
  // Estructura del carrusel: 'continuo' = una sola tira cortada en cuadros, 'clasico' =
  // una imagen por slide. Sólo aplica si el slot es carrusel; si no, se ignora sola.
  const carouselStyle = ['continuo', 'clasico'].includes(body.carouselStyle) ? body.carouselStyle : null;

  await generateInBackground(slot, { pillarDetail: newDetail || slot.pillar_detail, template, artMode, artBrief, carouselStyle });
  res.json({ ok: true, generating: true });
}));

/**
 * Genera la pieza de un slot en segundo plano: se responde ya y el panel muestra
 * "generando" y poolea /api/generating. Lo usan "Generar/Rehacer" y la cadena de historias.
 */
async function generateInBackground(slot, overrides = {}) {
  const id = slot.id;
  // Guardamos qué versiones había ANTES: recién las descartamos si la nueva sale bien.
  // (Antes se descartaba primero y, si la generación en segundo plano fallaba, la pieza
  // quedaba "descartada" sin reemplazo y no se podía aprobar — bug real jul-2026.)
  const { rows: prevRows } = await pool.query(
    `SELECT id FROM generated_assets WHERE calendar_id = $1 AND status IN ('draft', 'approved')`, [id]
  );
  const prevIds = prevRows.map((r) => r.id);

  generatingSlots.set(id, { startedAt: Date.now(), error: null });
  (async () => {
    try {
      await generateForSlot(slot, overrides);
      // La nueva se creó OK → recién ahora descartamos las viejas y limpiamos su cola.
      if (prevIds.length) {
        await pool.query(`UPDATE generated_assets SET status = 'discarded', updated_at = now() WHERE id = ANY($1)`, [prevIds]);
      }
      await cancelQueuedForCalendar(id).catch(() => {});
      generatingSlots.delete(id);
    } catch (err) {
      console.error(`[server] Generación en segundo plano del slot #${id} falló (la versión anterior queda intacta):`, err.message);
      // La versión vieja NO se tocó: la pieza sigue aprobable como estaba.
      generatingSlots.set(id, { startedAt: Date.now(), error: err.message });
      setTimeout(() => { const cur = generatingSlots.get(id); if (cur && cur.error) generatingSlots.delete(id); }, 30000);
    }
  })();
}

/* ---------------- CADENA DE HISTORIAS (ver src/storyChain.js) ----------------
   Varias historias seguidas, una por producto (por ej. los de la categoría Black
   Friday), con la foto real, el % OFF y el precio. Ocupa la historia del día. */
app.get('/api/story-chain/categories', wrap(async (req, res) => {
  res.json(await storyChain.categorias());
}));

app.get('/api/story-chain/products', wrap(async (req, res) => {
  if (req.query.ids) {
    return res.json({ productos: await storyChain.productosPorId(String(req.query.ids).split(',')) });
  }
  res.json({ productos: await storyChain.productosDeCategoria(req.query.category) });
}));

// "Corregir esta historia": rehace UNA historia de la cadena (composición, otra foto del
// producto, otro titular o escena con IA). Responde cuando está lista (segundos; con IA,
// hasta ~30 s).
app.post('/api/assets/:assetId/chain-story', wrap(async (req, res) => {
  const id = intParam(req.params.assetId);
  if (!id) return res.status(400).json({ error: 'assetId inválido' });
  const body = req.body || {};
  try {
    const r = await storyChain.corregirHistoria({ assetId: id, index: body.index, ajustes: body });
    res.json({ ok: true, ...r });
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    throw err;
  }
}));

// Qué composiciones admite una foto del producto (el modal apaga las que no van).
app.get('/api/story-chain/composiciones', wrap(async (req, res) => {
  const productId = intParam(req.query.product);
  if (!productId) return res.status(400).json({ error: 'Falta el producto.' });
  try {
    res.json(await storyChain.composicionesDeFoto(productId, typeof req.query.url === 'string' ? req.query.url : null));
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    throw err;
  }
}));

app.post('/api/story-chain', wrap(async (req, res) => {
  const body = req.body || {};
  const slotId = Number(body.slot_id) > 0 ? Number(body.slot_id) : null;
  if (slotId && generatingSlots.has(slotId) && !generatingSlots.get(slotId).error) {
    return res.status(409).json({ error: 'Esta cadena ya se está generando.' });
  }
  let r;
  try {
    r = await storyChain.crearSlot(body);
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    throw err;
  }
  // El día ya tiene una historia: el panel pregunta si se reemplaza.
  if (r.conflicto) return res.status(409).json({ error: 'Ese día ya tiene una historia.', conflicto: r.conflicto });
  await generateInBackground(r.slot);
  res.json({ ok: true, slot: r.slot, generating: true });
}));

/**
 * Cuántos borradores conviene actualizar y por qué. 'stale' = piezas hechas con el
 * código viejo (sin gen_model): no tienen objetivo, control de calidad ni la
 * selección de producto por talles. Sólo cuenta borradores de hoy en adelante.
 */
app.get('/api/regenerate-drafts/preview', wrap(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT
       COUNT(*) FILTER (WHERE a.gen_model IS NULL)::int AS stale,
       COUNT(*)::int AS total
     FROM content_calendar c
     JOIN LATERAL (SELECT * FROM generated_assets WHERE calendar_id = c.id ORDER BY id DESC LIMIT 1) a ON true
     WHERE a.status = 'draft' AND c.scheduled_date >= CURRENT_DATE AND c.pillar != 'repost'`
  );
  res.json(rows[0]);
}));

/**
 * Regenera EN LOTE los borradores con la lógica actual (objetivo, QA de copy,
 * selección por talles, imágenes didácticas). Nunca toca aprobados/publicados.
 * scope 'stale' (default) = sólo los del código viejo; 'all' = todos los borradores.
 * El borrador anterior de cada slot se descarta para no acumular.
 */
app.post('/api/regenerate-drafts', wrap(async (req, res) => {
  const scope = (req.body && req.body.scope) === 'all' ? 'all' : 'stale';
  const { rows: slots } = await pool.query(
    `SELECT c.* FROM content_calendar c
     JOIN LATERAL (SELECT * FROM generated_assets WHERE calendar_id = c.id ORDER BY id DESC LIMIT 1) a ON true
     WHERE a.status = 'draft' AND c.scheduled_date >= CURRENT_DATE AND c.pillar != 'repost'
       ${scope === 'stale' ? 'AND a.gen_model IS NULL' : ''}
     ORDER BY c.scheduled_date, c.id`
  );

  let regenerated = 0;
  const failed = [];
  for (const slot of slots) {
    try {
      // Descartamos el borrador viejo ANTES de rehacer: así el nuevo queda como
      // única versión vigente y no se acumulan piezas huérfanas.
      await pool.query(
        `UPDATE generated_assets SET status = 'discarded', updated_at = now()
         WHERE calendar_id = $1 AND status = 'draft'`, [slot.id]
      );
      await generateForSlot(slot);
      regenerated += 1;
    } catch (err) {
      console.error(`[regenerate-drafts] Slot #${slot.id} falló:`, err.message);
      failed.push({ id: slot.id, date: slot.scheduled_date, error: err.message });
    }
  }
  res.json({ ok: true, regenerated, failed: failed.length, total: slots.length, errors: failed.slice(0, 5) });
}));

// Regenera UN SOLO slide del carrusel con correcciones (texto exacto y/o instrucción
// para la imagen). No toca los demás slides. Corre en segundo plano por si tarda.
app.post('/api/assets/:assetId/regenerate-slide', wrap(async (req, res) => {
  const id = intParam(req.params.assetId);
  if (!id) return res.status(400).json({ error: 'assetId inválido' });
  const body = req.body || {};
  const index = Number(body.index);
  if (!Number.isInteger(index) || index < 0) return res.status(400).json({ error: 'index inválido' });
  const result = await regenerateSlide({
    assetId: id,
    index,
    overlay: typeof body.overlay === 'string' ? body.overlay : undefined,
    instructions: typeof body.instructions === 'string' ? body.instructions : undefined,
    // 'misma' | 'nueva' | 'real' — qué hacer con la FOTO de ese cuadro. Explícito desde
    // el panel: corregir un texto no tiene por qué devolver otra foto.
    photo: ['misma', 'nueva', 'real'].includes(body.photo) ? body.photo : undefined,
  });
  res.json({ ok: true, ...result });
}));

/* ============ HISTORIAL DE IMÁGENES DE UNA PIEZA ============
 * Cada corrección guarda el estado anterior (ver src/assetVersions.js). Estos dos
 * endpoints son el "volver atrás" del panel: listar qué versiones hay y restaurar una.
 * No regeneran ni pagan nada — las imágenes viejas siguen publicadas en Storage. */
app.get('/api/assets/:assetId/versions', wrap(async (req, res) => {
  const id = intParam(req.params.assetId);
  if (!id) return res.status(400).json({ error: 'assetId inválido' });
  const versions = await require('./assetVersions').listVersions(id);
  res.json({ ok: true, versions });
}));

app.post('/api/assets/:assetId/restore-version', wrap(async (req, res) => {
  const id = intParam(req.params.assetId);
  if (!id) return res.status(400).json({ error: 'assetId inválido' });
  // Sin versionId se vuelve a la última guardada (el "deshacer" de un clic).
  const versionId = req.body && req.body.versionId ? intParam(req.body.versionId) : null;
  const restored = await require('./assetVersions').restoreVersion(id, versionId);
  await storyChain.sincronizarAjustes(id).catch(() => {}); // cadena: ajustes = los de la versión vuelta
  res.json({ ok: true, ...restored });
}));

// "Corregir la historia": para piezas SIMPLES (no carrusel). El usuario describe qué
// corregir y se aplica SÓLO ese cambio sobre los textos, reusando la misma escena ya
// generada (cero gasto de IA, la foto no se toca). Requiere receta guardada (piezas
// nuevas); las viejas hay que regenerarlas una vez.
app.post('/api/assets/:assetId/correct', wrap(async (req, res) => {
  const id = intParam(req.params.assetId);
  if (!id) return res.status(400).json({ error: 'assetId inválido' });
  const instruction = typeof req.body?.instruction === 'string' ? req.body.instruction : '';
  // Se puede corregir sólo el texto, sólo la imagen (artMode), o las dos cosas.
  const artMode = ['generativa', 'foto', 'tipografica'].includes(req.body?.artMode) ? req.body.artMode : null;
  const artBrief = typeof req.body?.artBrief === 'string' ? req.body.artBrief.trim().slice(0, 400) : null;
  if (!instruction.trim() && !artMode) return res.status(400).json({ error: 'Escribí qué hay que corregir o elegí una imagen distinta.' });
  const result = await correctPiece({ assetId: id, instruction, artMode, artBrief });
  res.json({ ok: true, ...result });
}));

app.post('/api/assets/:assetId/approve', wrap(async (req, res) => {
  const id = intParam(req.params.assetId);
  if (!id) return res.status(400).json({ error: 'assetId inválido' });
  await pool.query(`UPDATE generated_assets SET status = 'approved', updated_at = now() WHERE id = $1`, [id]);
  res.json({ ok: true });
}));

// Revierte una aprobación accidental. Primero vuelve la pieza a borrador para que
// cualquier worker que la alcance deje de considerarla publicable; después elimina
// su entrada pendiente de la cola. Una pieza ya publicada no se puede "despublicar"
// desde acá porque eso requeriría borrar contenido real en Meta.
app.post('/api/assets/:assetId/unapprove', wrap(async (req, res) => {
  const id = intParam(req.params.assetId);
  if (!id) return res.status(400).json({ error: 'assetId inválido' });
  const { rows } = await pool.query(
    `UPDATE generated_assets
        SET status = 'draft', updated_at = now()
      WHERE id = $1 AND status = 'approved'
      RETURNING calendar_id`,
    [id]
  );
  if (!rows.length) {
    const current = await pool.query(`SELECT status FROM generated_assets WHERE id = $1`, [id]);
    if (!current.rows.length) return res.status(404).json({ error: 'No existe esa pieza.' });
    return res.status(409).json({ error: `Sólo se puede deshacer una pieza aprobada. Estado actual: ${current.rows[0].status}.` });
  }

  await cancelQueuedForAsset(id).catch(() => {});
  await pool.query(
    `UPDATE content_calendar
        SET status = 'draft'
      WHERE id = $1 AND status = 'approved'
        AND NOT EXISTS (
          SELECT 1 FROM generated_assets a
           WHERE a.calendar_id = $1 AND a.id <> $2 AND a.status IN ('approved', 'published')
        )`,
    [rows[0].calendar_id, id]
  );
  res.json({ ok: true, status: 'draft' });
}));

app.post('/api/assets/:assetId/edit', wrap(async (req, res) => {
  const id = intParam(req.params.assetId);
  if (!id) return res.status(400).json({ error: 'assetId inválido' });
  const { caption, hashtags, cta } = req.body || {};
  // Estado ANTES de la edición: el diff con la corrección manual es la mejor señal
  // de aprendizaje que existe (el dueño marcando exactamente qué estaba mal).
  const { rows: prevRows } = await pool.query(
    `SELECT a.caption, c.pillar FROM generated_assets a
     JOIN content_calendar c ON c.id = a.calendar_id WHERE a.id = $1`, [id]
  );
  await pool.query(
    `UPDATE generated_assets SET caption = COALESCE($2, caption), hashtags = COALESCE($3, hashtags),
       cta = COALESCE($4, cta), updated_at = now() WHERE id = $1`,
    [id, caption, hashtags, cta]
  );
  res.json({ ok: true });
  // MEMORIA DE ERRORES: derivar la regla general del diff, en segundo plano
  // (ya respondimos; best-effort — si la IA no está, no pasa nada).
  const prev = prevRows[0];
  if (prev && typeof caption === 'string' && caption.trim() && prev.caption
      && caption.trim() !== String(prev.caption).trim()) {
    const { deriveLessonFromEdit } = require('./learning');
    deriveLessonFromEdit({ before: prev.caption, after: caption, pillar: prev.pillar }).catch(() => {});
  }
}));

/**
 * 3 versiones alternativas del caption para la MISMA imagen. Es texto: sale gratis
 * y no vuelve a pagar la escena de IA (que es lo caro de "Regenerar").
 */
app.post('/api/assets/:assetId/copy-variants', wrap(async (req, res) => {
  const { generateCopyVariants } = require('./ai');
  const { companyFactsContext, getCompanyFacts } = require('./companyInfo');
  const { lessonsContext } = require('./learning');
  const { recentOpeners } = require('./artDirection');
  const id = intParam(req.params.assetId);
  if (!id) return res.status(400).json({ error: 'assetId inválido' });
  const { rows } = await pool.query(
    `SELECT a.caption, c.pillar, c.objective, c.format, c.post_type, c.scheduled_date,
            p.name, p.description, p.price, p.promo_price
     FROM generated_assets a JOIN content_calendar c ON c.id = a.calendar_id
     LEFT JOIN products_cache p ON p.id = a.product_id WHERE a.id = $1`,
    [id]
  );
  const r = rows[0];
  if (!r) return res.status(404).json({ error: 'No existe el asset' });
  const direction = ['mix', 'beneficio', 'situacion', 'objecion', 'prueba', 'comunidad', 'b2b'].includes(req.body?.direction)
    ? req.body.direction : 'mix';
  const instruction = typeof req.body?.instruction === 'string' ? req.body.instruction.trim().slice(0, 240) : '';
  const [companyFacts, lessons, openers, recentRows] = await Promise.all([
    getCompanyFacts().then(companyFactsContext).catch(() => ''),
    lessonsContext({ pillar: r.pillar }).catch(() => ''),
    recentOpeners(30),
    pool.query(
      `SELECT c.scheduled_date, c.pillar, c.pillar_detail, a.caption
         FROM generated_assets a JOIN content_calendar c ON c.id = a.calendar_id
        WHERE a.id <> $1 AND a.status <> 'discarded' AND a.caption IS NOT NULL
          AND c.scheduled_date <= $2
        ORDER BY c.scheduled_date DESC, a.id DESC LIMIT 10`, [id, r.scheduled_date]
    ).then((x) => x.rows).catch(() => []),
  ]);
  const variants = await generateCopyVariants({
    caption: r.caption,
    product: r.name ? { name: r.name, description: r.description, price: r.price, promo_price: r.promo_price } : null,
    pillar: r.pillar,
    objective: r.objective || 'venta',
    format: r.format || 'feed',
    postType: r.post_type || 'feed',
    companyFacts,
    lessons,
    direction,
    instruction,
    usedOpeners: openers,
    recentPieces: recentRows.map((x) => `${String(x.scheduled_date).slice(0, 10)} · ${x.pillar}: ${String(x.caption || x.pillar_detail || '').slice(0, 220)}`),
  });
  if (!variants.length) return res.status(502).json({ error: 'No pude generar variantes ahora. Probá de nuevo en un minuto.' });
  res.json({ variants });
}));

app.post('/api/assets/:assetId/discard', wrap(async (req, res) => {
  const id = intParam(req.params.assetId);
  if (!id) return res.status(400).json({ error: 'assetId inválido' });
  await pool.query(`UPDATE generated_assets SET status = 'discarded', updated_at = now() WHERE id = $1`, [id]);
  // Si estaba encolada para publicarse, se cancela: descartada = no sale.
  await cancelQueuedForAsset(id).catch(() => {});
  res.json({ ok: true });
  // MEMORIA DE ERRORES: si el dueño contó POR QUÉ la descarta, eso queda como
  // lección para el director creativo y el copy (en segundo plano, best-effort).
  const reason = req.body && typeof req.body.reason === 'string' ? req.body.reason.trim() : '';
  if (reason) {
    (async () => {
      const { rows } = await pool.query(
        `SELECT c.pillar, c.theme_title FROM generated_assets a
         JOIN content_calendar c ON c.id = a.calendar_id WHERE a.id = $1`, [id]
      );
      const { recordLesson } = require('./learning');
      await recordLesson({
        source: 'user_discard',
        scope: (rows[0] && rows[0].pillar) || 'global',
        lesson: `El dueño descartó una pieza por esto: ${reason}. No repetirlo.`,
        detail: rows[0] && rows[0].theme_title ? `pieza: "${rows[0].theme_title}"` : null,
      });
    })().catch((err) => console.warn(`[server] No pude registrar la lección del descarte: ${err.message}`));
  }
}));

// MEMORIA DE ERRORES: lecciones aprendidas (de QA automático y del propio usuario).
// El panel las lista y permite apagar las que quedaron viejas (sin borrarlas).
app.get('/api/lessons', wrap(async (req, res) => {
  const { listLessons } = require('./learning');
  res.json({ lessons: await listLessons({ limit: Number(req.query.limit) || 100 }) });
}));

app.post('/api/lessons/:id/toggle', wrap(async (req, res) => {
  const id = intParam(req.params.id);
  if (!id) return res.status(400).json({ error: 'id inválido' });
  const { setLessonActive } = require('./learning');
  const ok = await setLessonActive(id, Boolean(req.body && req.body.active));
  res.json({ ok });
}));

// Vuelve a dejar una pieza YA PUBLICADA como aprobada, para republicarla — por si el
// usuario la borró de Instagram a mano o simplemente quiere que salga de nuevo.
// Limpia el meta_post_id viejo (una nueva publicación va a tener un ID distinto).
app.post('/api/assets/:assetId/republish', wrap(async (req, res) => {
  const id = intParam(req.params.assetId);
  if (!id) return res.status(400).json({ error: 'assetId inválido' });
  const { rows } = await pool.query(
    // Cadena de historias: se borran las marcas de "ya publicada" de cada historia (sirven
    // para que un reintento no duplique); si no, republicar no subiría ninguna.
    `UPDATE generated_assets SET status = 'approved', meta_post_id = NULL, updated_at = now(),
            slides_meta = CASE WHEN slides_meta->>'mode' = 'cadena'
              THEN jsonb_set(slides_meta, '{shots}', COALESCE((SELECT jsonb_agg(sh - 'published_id' ORDER BY n)
                     FROM jsonb_array_elements(slides_meta->'shots') WITH ORDINALITY AS t(sh, n)), '[]'::jsonb))
              ELSE slides_meta END
     WHERE id = $1 AND status = 'published' RETURNING calendar_id`,
    [id]
  );
  if (!rows[0]) return res.status(400).json({ error: 'Esa pieza no está publicada; no hace falta republicarla.' });
  await pool.query(`UPDATE content_calendar SET status = 'approved' WHERE id = $1`, [rows[0].calendar_id]);
  // Por si había quedado una fila vieja en la cola de publicación, la limpiamos para
  // que la próxima pasada la vuelva a encolar en limpio.
  await pool.query(`DELETE FROM publish_queue WHERE asset_id = $1`, [id]);
  res.json({ ok: true });
}));

// Súper-prompt para generar una escena de video a mano en Gemini/Veo.
app.get('/api/assets/:assetId/video-prompt', wrap(async (req, res) => {
  const id = intParam(req.params.assetId);
  if (!id) return res.status(400).json({ error: 'assetId inválido' });
  const { rows } = await pool.query(
    `SELECT a.caption, a.image_path, c.pillar_detail, c.theme_title, c.format, c.pillar,
            p.name as product_name, p.description as product_description,
            p.image_url as product_image_url, p.images as product_images
     FROM generated_assets a JOIN content_calendar c ON c.id = a.calendar_id
     LEFT JOIN products_cache p ON p.id = a.product_id WHERE a.id = $1`,
    [id]
  );
  const r = rows[0];
  if (!r) return res.status(404).json({ error: 'No existe el asset' });
  const productImages = Array.isArray(r.product_images) && r.product_images.length
    ? r.product_images : [r.product_image_url || r.image_path].filter(Boolean);
  res.json(buildVideoPromptSet({
    productName: r.product_name,
    productDescription: r.product_description,
    productImages,
    theme: r.pillar_detail || r.theme_title,
    format: r.format,
    caption: r.caption,
    pillar: r.pillar,
  }));
}));

/* ----------------------- Video con IA (Veo 3.1) -----------------------
 * Antes el video era 100% manual: copiabas el prompt, lo pegabas en Gemini/Veo,
 * bajabas el mp4 y lo volvías a subir. Estos endpoints lo generan solos desde el
 * panel: arrancan la operación, la siguen en segundo plano y dejan el video
 * enganchado a la pieza (o en la biblioteca del Estudio). Ver src/videoAi.js.
 * ------------------------------------------------------------------------ */

/** Fotogramas candidatos para arrancar el video (image-to-video). */
async function videoStartFrames(assetId) {
  const { rows } = await pool.query(
    `SELECT a.image_path, a.slides_meta, p.name AS product_name, p.description AS product_description,
            p.image_url AS product_image_url, p.images AS product_images
     FROM generated_assets a LEFT JOIN products_cache p ON p.id = a.product_id WHERE a.id = $1`,
    [assetId]
  );
  const r = rows[0];
  if (!r) return null;
  let meta = r.slides_meta;
  if (typeof meta === 'string') { try { meta = JSON.parse(meta); } catch (_) { meta = null; } }
  const frames = [];
  // La escena limpia (sin textos quemados) es el mejor primer fotograma: ya tiene
  // la luz y el ambiente de la pieza. La foto de catálogo es la más fiel al producto.
  if (meta && meta.sceneUrl) frames.push({ id: 'escena', label: 'Escena de la pieza', url: meta.sceneUrl });
  const photos = Array.isArray(r.product_images) && r.product_images.length
    ? r.product_images : [r.product_image_url].filter(Boolean);
  photos.slice(0, 4).forEach((url, i) => frames.push({ id: `foto${i}`, label: `Foto real ${i + 1}`, url }));
  // Ojo: la imagen de la pieza NO sirve de primer fotograma — tiene los textos
  // quemados encima y el video los deformaría. Sin foto limpia, va sólo texto.
  return { frames, product: r };
}

// Qué se puede generar y cuánto sale (el panel lo muestra ANTES de gastar).
app.get('/api/video/options', wrap(async (req, res) => {
  const { listVideoQualities, listApiVideoStyles, hasVeo, videoSpendTodayUsd } = require('./videoAi');
  const duration = Number(req.query.duration) || 8;
  const assetId = intParam(req.query.assetId);
  const frames = assetId ? await videoStartFrames(assetId) : null;
  res.json({
    available: hasVeo(),
    qualities: listVideoQualities(duration),
    styles: listApiVideoStyles(),
    durations: [4, 6, 8],
    spentTodayUsd: Number((await videoSpendTodayUsd()).toFixed(2)),
    budgetUsd: config.ai.videoDailyBudgetUsd,
    frames: frames ? frames.frames : [],
    productName: frames && frames.product ? frames.product.product_name : null,
  });
}));

app.post('/api/assets/:assetId/generate-video', wrap(async (req, res) => {
  const { createVideoJob, buildVeoApiPrompt, listVideoJobs } = require('./videoAi');
  const id = intParam(req.params.assetId);
  if (!id) return res.status(400).json({ error: 'assetId inválido' });

  // Una pieza a la vez: si ya hay uno corriendo, se devuelve ese (evita pagar dos).
  const jobs = await listVideoJobs({ assetId: id, limit: 1 });
  if (jobs[0] && jobs[0].status === 'running') return res.json({ ok: true, job: jobs[0], already: true });

  const info = await videoStartFrames(id);
  if (!info) return res.status(404).json({ error: 'No existe el asset' });
  const { rows: crows } = await pool.query(
    `SELECT c.pillar, c.format, c.pillar_detail, c.theme_title FROM generated_assets a
     JOIN content_calendar c ON c.id = a.calendar_id WHERE a.id = $1`, [id]
  );
  const slot = crows[0] || {};
  const body = req.body || {};
  const frame = info.frames.find((f) => f.id === body.frame) || info.frames[0] || null;
  const prompt = textOrNull(body.prompt) || buildVeoApiPrompt({
    productName: info.product.product_name,
    productDescription: info.product.product_description,
    style: body.style,
    theme: slot.pillar_detail || slot.theme_title,
    pillar: slot.pillar,
    hasStartImage: Boolean(frame),
  });

  const job = await createVideoJob({
    assetId: id,
    prompt,
    imageUrl: frame ? frame.url : null,
    quality: body.quality,
    duration: body.duration,
    aspectRatio: slot.format === 'feed' ? '9:16' : '9:16', // Reels e historias son verticales
    format: slot.format || 'story',
    productNames: info.product.product_name,
    style: body.style || 'secuencia',
  });
  res.json({ ok: true, job });
}));

app.get('/api/assets/:assetId/video-job', wrap(async (req, res) => {
  const { listVideoJobs } = require('./videoAi');
  const id = intParam(req.params.assetId);
  if (!id) return res.status(400).json({ error: 'assetId inválido' });
  const jobs = await listVideoJobs({ assetId: id, limit: 1 });
  res.json(jobs[0] || null);
}));

// Subir un video propio (ej: generado en Gemini/Veo) y dejarlo listo para publicar como Reel.
app.post('/api/assets/:assetId/upload-video', uploadVideo.single('file'), wrap(async (req, res) => {
  const id = intParam(req.params.assetId);
  if (!id) return res.status(400).json({ error: 'assetId inválido' });
  if (!req.file) return res.status(400).json({ error: 'No se subió ningún video.' });
  const ext = ((req.file.mimetype || 'video/mp4').split('/')[1] || 'mp4').replace(/[^a-z0-9]/gi, '');
  const url = await uploadAsset({
    buffer: req.file.buffer,
    filename: `reels/uploaded-${id}-${Date.now()}.${ext}`,
    contentType: req.file.mimetype || 'video/mp4',
  });
  await pool.query(`UPDATE generated_assets SET video_path = $2, updated_at = now() WHERE id = $1`, [id, url]);
  await require('./shippingBadge').queueForAsset(id);
  res.json({ ok: true, video_path: url });
}));

/* ----------------------- Editor de video ----------------------- */
function assetVideoUrl(row) {
  const { getPublicUrl } = require('./storage');
  return getPublicUrl(row.video_path);
}

// Transcribe el audio del video (Groq Whisper) y guarda las palabras con tiempos.
app.post('/api/assets/:assetId/transcribe', wrap(async (req, res) => {
  const id = intParam(req.params.assetId);
  if (!id) return res.status(400).json({ error: 'assetId inválido' });
  const { rows } = await pool.query('SELECT video_path, voiceover_path FROM generated_assets WHERE id = $1', [id]);
  if (!rows[0]) return res.status(404).json({ error: 'No existe el asset' });
  const { getPublicUrl } = require('./storage');
  // Si hay voz en off cargada, transcribimos ESA voz (para videos mudos/narrados).
  const isAudio = Boolean(rows[0].voiceover_path);
  const source = isAudio ? getPublicUrl(rows[0].voiceover_path) : assetVideoUrl(rows[0]);
  if (!source) return res.status(400).json({ error: 'No hay audio para transcribir. Subí un video con voz o una voz en off.' });
  const result = await transcribeVideo(source, { isAudio });
  await pool.query(`UPDATE generated_assets SET subtitles = $2, updated_at = now() WHERE id = $1`, [id, JSON.stringify(result.words)]);
  res.json({ ok: true, text: result.text, words: result.words });
}));

// Guarda los subtítulos editados + overlays + estilo.
app.post('/api/assets/:assetId/subtitles', wrap(async (req, res) => {
  const id = intParam(req.params.assetId);
  if (!id) return res.status(400).json({ error: 'assetId inválido' });
  const { words, overlays, style } = req.body || {};
  await pool.query(
    `UPDATE generated_assets SET subtitles = COALESCE($2, subtitles), overlays = COALESCE($3, overlays),
       edit_style = COALESCE($4, edit_style), updated_at = now() WHERE id = $1`,
    [id, words ? JSON.stringify(words) : null, overlays ? JSON.stringify(overlays) : null, style ? JSON.stringify(style) : null]
  );
  res.json({ ok: true });
}));

// Sube una pista de voz en off (audio) para el video.
app.post('/api/assets/:assetId/upload-voiceover', uploadVideo.single('file'), wrap(async (req, res) => {
  const id = intParam(req.params.assetId);
  if (!id) return res.status(400).json({ error: 'assetId inválido' });
  if (!req.file) return res.status(400).json({ error: 'No se subió audio.' });
  const ext = ((req.file.mimetype || 'audio/mpeg').split('/')[1] || 'mp3').replace(/[^a-z0-9]/gi, '');
  const url = await uploadAsset({ buffer: req.file.buffer, filename: `voiceover/${id}-${Date.now()}.${ext}`, contentType: req.file.mimetype || 'audio/mpeg' });
  await pool.query(`UPDATE generated_assets SET voiceover_path = $2, updated_at = now() WHERE id = $1`, [id, url]);
  res.json({ ok: true, voiceover_path: url });
}));

// Encola el renderizado del video editado (subtítulos + voz). Lo procesa GitHub Actions.
app.post('/api/assets/:assetId/render-edit', wrap(async (req, res) => {
  const id = intParam(req.params.assetId);
  if (!id) return res.status(400).json({ error: 'assetId inválido' });
  const { words, overlays, style } = req.body || {};
  await pool.query(
    `UPDATE generated_assets SET subtitles = COALESCE($2, subtitles), overlays = COALESCE($3, overlays),
       edit_style = COALESCE($4, edit_style), edit_status = 'queued', updated_at = now() WHERE id = $1`,
    [id, words ? JSON.stringify(words) : null, overlays ? JSON.stringify(overlays) : null, style ? JSON.stringify(style) : null]
  );
  res.json({ ok: true, edit_status: 'queued' });
}));

app.get('/api/assets/:assetId/edit-status', wrap(async (req, res) => {
  const id = intParam(req.params.assetId);
  if (!id) return res.status(400).json({ error: 'assetId inválido' });
  const { rows } = await pool.query('SELECT edit_status, edited_video_path FROM generated_assets WHERE id = $1', [id]);
  if (!rows[0]) return res.status(404).json({ error: 'No existe el asset' });
  res.json(rows[0]);
}));

app.post('/api/assets/:assetId/publish', wrap(async (req, res) => {
  const id = intParam(req.params.assetId);
  if (!id) return res.status(400).json({ error: 'assetId inválido' });
  const force = Boolean(req.body && req.body.force);
  res.json(await publishAssetById(id, { force }));
}));

/* ----------------------- Estudio creativo ----------------------- */
// Imágenes/videos de productos APARTE de las piezas del calendario: elegís un
// producto o un combo, generás la imagen con IA o te llevás el prompt de video
// para Gemini/Veo, y todo queda guardado en la biblioteca (studio_assets).

app.get('/api/studio/assets', wrap(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT * FROM studio_assets ORDER BY id DESC LIMIT 80`
  );
  res.json(rows);
}));

async function studioProducts(ids) {
  const clean = (ids || []).map(Number).filter(Boolean).slice(0, 4);
  if (!clean.length) return [];
  const { rows } = await pool.query(
    `SELECT id, name, description, image_url, images FROM products_cache WHERE id = ANY($1)`, [clean]
  );
  // Respetar el orden en que se eligieron.
  return clean.map((id) => rows.find((r) => Number(r.id) === id)).filter(Boolean)
    .map((r) => ({
      id: Number(r.id),
      name: r.name,
      description: r.description,
      imageUrl: r.image_url,
      images: Array.isArray(r.images) ? r.images : [],
    }));
}

app.post('/api/studio/image', wrap(async (req, res) => {
  const { generateStudioScene } = require('./ai');
  const body = req.body || {};
  const products = await studioProducts(body.productIds);
  if (!products.length) return res.status(400).json({ error: 'Elegí al menos un producto.' });
  const format = body.format === 'story' ? 'story' : 'feed';
  const goal = ['venta', 'catalogo', 'marca', 'educativo', 'mayorista'].includes(body.goal) ? body.goal : 'venta';
  const style = ['auto', 'hero', 'uso', 'tecnico', 'bodegon', 'industrial'].includes(body.style) ? body.style : 'auto';
  // Memoria visual del Estudio: alcanza con conservar las líneas que describen la
  // escena/dirección. Mandar los prompts enteros sería caro y no agrega información.
  const recentScenes = await pool.query(
    `SELECT prompt FROM studio_assets WHERE kind = 'image' AND prompt IS NOT NULL ORDER BY id DESC LIMIT 6`
  ).then(({ rows }) => rows.flatMap((r) => {
    const lines = String(r.prompt || '').split('\n').map((x) => x.trim());
    return lines.filter((x) => /^(CONTEXTO\/IDEA|LENGUAJE VISUAL|DIRECCIÓN DE VARIACIÓN)/i.test(x)).slice(0, 2);
  }).slice(0, 8)).catch(() => []);

  const img = await generateStudioScene({ products, theme: textOrNull(body.theme), format, goal, style, recentScenes });
  if (!img) return res.status(502).json({ error: 'No se pudo generar la imagen (cuota de IA agotada o Gemini no disponible). Probá de nuevo en unos minutos.' });

  const url = await uploadAsset({
    buffer: img.buffer,
    filename: `studio/img-${Date.now()}.${(img.mimeType || 'image/png').split('/')[1] || 'png'}`,
    contentType: img.mimeType || 'image/png',
  });
  const { rows } = await pool.query(
    `INSERT INTO studio_assets (kind, path, prompt, product_ids, product_names, format, est_cost_usd)
     VALUES ('image', $1, $2, $3, $4, $5, $6) RETURNING *`,
    [url, img.prompt || null, products.map((p) => p.id), products.map((p) => p.name).join(' + '), format, img.costUsd || 0]
  );
  res.json(rows[0]);
}));

app.post('/api/studio/video-prompt', wrap(async (req, res) => {
  const { buildStudioVideoPromptSet } = require('./ai');
  const body = req.body || {};
  const products = await studioProducts(body.productIds);
  if (!products.length) return res.status(400).json({ error: 'Elegí al menos un producto.' });
  const goalPillar = { venta: 'producto', catalogo: 'producto', marca: 'marca', educativo: 'educativo', mayorista: 'mayorista' };
  res.json(buildStudioVideoPromptSet({
    products,
    theme: textOrNull(body.theme),
    format: body.format === 'feed' ? 'feed' : 'story',
    duration: Math.min(Math.max(Number(body.duration) || 8, 5), 15),
    pillar: goalPillar[body.goal] || 'producto',
  }));
}));

// Sube a la biblioteca el resultado generado afuera (video de Veo/Gemini o una imagen).
// Video con IA (Veo) desde el Estudio: mismo motor que las piezas, pero el
// resultado va a la biblioteca en vez de engancharse a un slot del calendario.
app.post('/api/studio/video', wrap(async (req, res) => {
  const { createVideoJob, buildVeoApiPrompt } = require('./videoAi');
  const body = req.body || {};
  const products = await studioProducts(body.productIds);
  if (!products.length) return res.status(400).json({ error: 'Elegí al menos un producto.' });
  const format = body.format === 'feed' ? 'feed' : 'story';
  const first = products[0];
  const prompt = textOrNull(body.prompt) || buildVeoApiPrompt({
    productName: products.map((p) => p.name).join(' + '),
    productDescription: products.length === 1 ? first.description : null,
    style: body.style,
    theme: textOrNull(body.theme),
    hasStartImage: true,
  });
  const job = await createVideoJob({
    studioProductIds: products.map((p) => p.id),
    prompt,
    imageUrl: (first.images && first.images[0]) || first.imageUrl || null,
    quality: body.quality,
    duration: body.duration,
    aspectRatio: '9:16',
    format,
    productNames: products.map((p) => p.name).join(' + '),
    style: body.style || 'secuencia',
  });
  res.json({ ok: true, job });
}));

// Estado de los videos del Estudio (los que no están atados a una pieza).
app.get('/api/studio/video-jobs', wrap(async (req, res) => {
  const { listVideoJobs } = require('./videoAi');
  const jobs = await listVideoJobs({ limit: 10 });
  res.json(jobs.filter((j) => !j.asset_id));
}));

app.post('/api/studio/upload', uploadVideo.single('file'), wrap(async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No se subió ningún archivo.' });
  const mime = req.file.mimetype || 'application/octet-stream';
  const kind = mime.startsWith('video/') ? 'video' : 'image';
  const ext = (mime.split('/')[1] || 'bin').replace(/[^a-z0-9]/gi, '');
  const url = await uploadAsset({
    buffer: req.file.buffer,
    filename: `studio/${kind}-${Date.now()}.${ext}`,
    contentType: mime,
  });
  let productIds = [];
  try { productIds = JSON.parse(req.body.productIds || '[]').map(Number).filter(Boolean); } catch (_) {}
  const { rows } = await pool.query(
    `INSERT INTO studio_assets (kind, path, prompt, product_ids, product_names, format)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
    [kind, url, textOrNull(req.body.prompt), productIds, textOrNull(req.body.productNames), textOrNull(req.body.format) || 'story']
  );
  res.json(rows[0]);
}));

app.delete('/api/studio/assets/:id', wrap(async (req, res) => {
  const id = intParam(req.params.id);
  if (!id) return res.status(400).json({ error: 'id inválido' });
  await pool.query(`DELETE FROM studio_assets WHERE id = $1`, [id]);
  res.json({ ok: true });
}));

/* ----------------------- Auditoría de conversión ----------------------- */
// ¿Por qué la gente no compra? Embudo GA + pauta Meta + ventas reales, con IA.
let convAuditCache = null;
app.get('/api/metrics/conversion-audit', wrap(async (req, res) => {
  res.json(convAuditCache || { available: false });
}));
app.post('/api/metrics/conversion-audit', wrap(async (req, res) => {
  const { runConversionAudit } = require('./adsAudit');
  convAuditCache = { available: true, ...(await runConversionAudit()) };
  res.json(convAuditCache);
}));

/* ----------------------- Estilo de marca ----------------------- */
app.get('/api/style', wrap(async (req, res) => {
  const [references, profile, folders] = await Promise.all([
    styleService.listReferences(), getBrandProfile(), styleService.foldersSummary(),
  ]);
  res.json({ references, profile, folders, geminiReady: hasGemini() });
}));

app.post('/api/style/upload', upload.array('files', 20), wrap(async (req, res) => {
  const files = req.files || [];
  if (!files.length) return res.status(400).json({ error: 'No se subió ningún archivo.' });
  const added = [];
  for (const f of files) {
    added.push(await styleService.addUpload({ buffer: f.buffer, mimetype: f.mimetype, originalname: f.originalname }));
  }
  res.json({ ok: true, added });
}));

app.post('/api/style/logo', upload.array('files', 5), wrap(async (req, res) => {
  const files = req.files || [];
  if (!files.length) return res.status(400).json({ error: 'No se subió ningún logo.' });
  const added = [];
  for (const f of files) {
    added.push(await styleService.addLogo({ buffer: f.buffer, mimetype: f.mimetype, originalname: f.originalname }));
  }
  res.json({ ok: true, added });
}));

app.post('/api/style/link', wrap(async (req, res) => {
  const { url, caption } = req.body || {};
  if (!url) return res.status(400).json({ error: 'Falta la URL.' });
  res.json({ ok: true, reference: await styleService.addLink({ url, caption }) });
}));

app.delete('/api/style/:id', wrap(async (req, res) => {
  const id = intParam(req.params.id);
  if (!id) return res.status(400).json({ error: 'id inválido' });
  await styleService.deleteReference(id);
  res.json({ ok: true });
}));

app.post('/api/style/analyze', wrap(async (req, res) => {
  const includeAccount = req.body ? req.body.includeAccount !== false : true;
  res.json(await styleService.runStyleAnalysis({ includeAccount }));
}));

// Importa imágenes de una carpeta PÚBLICA de Google Drive como referencias de estilo.
app.post('/api/style/drive-import', wrap(async (req, res) => {
  const { url, maxImages } = req.body || {};
  if (!url) return res.status(400).json({ error: 'Falta el link de la carpeta de Drive.' });
  res.json(await importDriveFolder(url, { maxImages: Math.min(Number(maxImages) || 250, 400) }));
}));

/* ----------------------- Análisis de cuenta (IG) ----------------------- */
app.get('/api/account/analysis', wrap(async (req, res) => {
  res.json(await analyzeAccountPerformance(Number(req.query.limit) || 60));
}));

// Campañas de mail programadas o a medio enviar (src/email/campanas.js).
app.post('/api/cron/email', authCron, wrap(async (req, res) => { res.json(await emailCampanas.procesar()); }));

/* ----------------------- Manejo de errores ----------------------- */
app.use((req, res) => res.status(404).json({ error: 'No encontrado' }));

app.use((err, req, res, next) => {
  console.error('[server] Error:', err && err.stack ? err.stack : err);
  if (res.headersSent) return next(err);
  if (err && err.code === '23505') {
    return res.status(409).json({ error: 'Ya existe un slot con esa fecha, plataforma y formato de publicación. Probá otro día o tipo (feed/reel/story).' });
  }
  res.status(err.status || 500).json({ error: err.message || 'Error interno del servidor' });
});

process.on('unhandledRejection', (reason) => console.error('[server] unhandledRejection:', reason));
process.on('uncaughtException', (err) => console.error('[server] uncaughtException:', err));

Promise.all([require('./reelBrief').ensureSchema(), teamUsers.ensureSchema()]).then(() => app.listen(config.port, () => {
  console.log(`[server] BLACKS content engine en puerto ${config.port} · IA: ${hasGemini() ? 'Gemini' : 'Groq'} · imágenes IA: ${config.ai.useAiImages}`);
  // Ajustes guardados desde el panel (ej. modelo de imagen elegido).
  require('./settings').loadSettings()
    .then((s) => console.log(`[server] Modelo de imagen: ${s.imageModel}`))
    .catch(() => {});
  // Retoma los videos de Veo que quedaron a medio generar (ya están pagados).
  require('./videoAi').resumeVideoJobs().catch(() => {});
  emailRutas.arrancar();
})).catch((err) => { console.error('[server] No pude preparar los guiones de Reel:', err); process.exitCode = 1; });

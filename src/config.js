require('dotenv').config();
const { API_VERSION } = require('./metaApi');

function required(name, fallback = undefined) {
  const value = process.env[name] ?? fallback;
  return value;
}

function bool(name, fallback = false) {
  const v = process.env[name];
  if (v === undefined || v === null || v === '') return fallback;
  return ['1', 'true', 'yes', 'si', 'sí', 'on'].includes(String(v).toLowerCase());
}

// Claves pegadas desde un panel web: suelen venir con un espacio o un salto de línea.
function trimmed(name) {
  return String(process.env[name] ?? '').trim();
}

// "pub-xxxx.r2.dev" sin https:// también vale; sin barra al final.
function httpsUrl(value) {
  if (!value) return '';
  return (/^https?:\/\//i.test(value) ? value : `https://${value}`).replace(/\/+$/, '');
}

const geminiKey = required('GEMINI_API_KEY', process.env.GOOGLE_API_KEY);
// Clave aparte para TEXTO y VISIÓN (gratis en Google AI Studio). Las imágenes
// y el video (pagos) siguen con GEMINI_API_KEY. Sin ella, todo usa GEMINI_API_KEY.
const geminiTextKey = required('GEMINI_TEXT_API_KEY', geminiKey);

module.exports = {
  port: process.env.PORT || 8080,

  // Zona horaria de referencia para todo el calendario/horarios.
  timezone: required('TZ_DISPLAY', 'America/Argentina/Buenos_Aires'),

  databaseUrl: required('DATABASE_URL'),

  // Vidriera pública. Se lee el HTML del home para saber en qué orden están
  // realmente las secciones: el panel de diseño de Tiendanube no tiene API, pero
  // el orden queda escrito en las clases del HTML. Ver src/storeHome.js.
  storeUrl: required('STORE_URL', 'https://blacksindumentaria.com.ar'),

  tiendanube: {
    storeId: required('TIENDANUBE_STORE_ID'),
    accessToken: required('TIENDANUBE_ACCESS_TOKEN'),
    userAgent: required('TIENDANUBE_USER_AGENT', 'BlacksContentEngine (contacto@blacksindumentaria.com.ar)'),
    authHeaderStyle: required('TIENDANUBE_AUTH_HEADER_STYLE', 'authorization'),
    apiBase: 'https://api.tiendanube.com/v1',
  },

  // Worker de Cloudflare que aplica los descuentos automáticos (combos del
  // lookbook + "Combo frecuente"). Vive en el repo del theme:
  // backend/lookbook-discounts/worker.js. La clave es la MISMA ADMIN_KEY que
  // tiene cargada el Worker en Cloudflare. Ver src/comboDiscount.js.
  discountsWorker: {
    url: required('DISCOUNTS_WORKER_URL', 'https://blacks-lookbook-discounts.sebaelmore.workers.dev'),
    adminKey: required('DISCOUNTS_WORKER_KEY', ''),
  },

  groq: {
    apiKey: required('GROQ_API_KEY'),
    model: required('GROQ_MODEL', 'openai/gpt-oss-120b'),
  },

  gemini: {
    apiKey: geminiKey,
    textApiKey: geminiTextKey,
    // gemini-3.5-flash: texto/visión GRATIS en el tier de Google AI Studio.
    // (gemini-2.5-flash ya no está disponible para claves nuevas: da 404, oct-2026.)
    textModel: required('GEMINI_TEXT_MODEL', 'gemini-3.5-flash'),
    // gemini-2.5-flash-image (Nano Banana): generación de imágenes. OJO: NO es gratis
    // (da 429 en el tier gratuito). Sólo se usa si AI_IMAGES=true y activaste facturación.
    imageModel: required('GEMINI_IMAGE_MODEL', 'gemini-2.5-flash-image'),
    visionModel: required('GEMINI_VISION_MODEL', 'gemini-3.5-flash'),
  },

  ai: {
    // 'gemini' usa Gemini si hay key y cae a Groq si falla; 'groq' fuerza Groq.
    provider: required('AI_PROVIDER', geminiKey || geminiTextKey ? 'gemini' : 'groq'),
    // Generar imágenes con IA (paga en Gemini). Por defecto APAGADO para no incurrir en costo:
    // las piezas se arman con la plantilla profesional (gratis). Activá AI_IMAGES=true sólo
    // si habilitaste facturación en Google y querés escenas generadas con IA.
    useAiImages: bool('AI_IMAGES', false),
    // TOPE DE GASTO DIARIO en imágenes IA (USD). Al llegar al tope, el resto del día
    // se generan piezas con plantilla (gratis) — nunca se corta la generación, sólo el
    // gasto. 0 = sin tope. Se mide contra la tabla ai_usage (día calendario argentino).
    imageDailyBudgetUsd: Number(process.env.AI_IMAGE_DAILY_BUDGET_USD) || 3,
    // TOPE DE GASTO DIARIO en VIDEO IA (Veo). El video se cobra por segundo y es
    // mucho más caro que una imagen (US$0.40 a US$3.20 por clip según calidad), así
    // que tiene su propio techo. A diferencia de las imágenes, acá no hay alternativa
    // gratis: al llegar al tope el botón avisa y no genera. 0 = sin tope.
    videoDailyBudgetUsd: Number(process.env.AI_VIDEO_DAILY_BUDGET_USD) || 5,
  },

  supabase: {
    url: required('SUPABASE_URL'),
    key: required('SUPABASE_SERVICE_ROLE_KEY', process.env.SUPABASE_ANON_KEY),
    bucket: required('SUPABASE_STORAGE_BUCKET', 'blacks-assets'),
  },

  // Cloudflare R2: donde se guardan las piezas, los reels, las referencias, los
  // logos y los trabajos (ver src/storage.js). Reemplaza a Supabase Storage, cuyo
  // plan gratis corta TODO al pasar 5 GB de tráfico en el mes (jul-2026 y
  // 20-oct-2026). Con las cinco variables, lo nuevo va a R2 y se lee directo de
  // la dirección pública del bucket (no pasa por el Worker). Sin ellas, Supabase.
  r2: {
    accountId: trimmed('R2_ACCOUNT_ID'),
    accessKeyId: trimmed('R2_ACCESS_KEY_ID'),
    secretAccessKey: trimmed('R2_SECRET_ACCESS_KEY'),
    bucket: trimmed('R2_BUCKET'),
    // "Public R2.dev Bucket URL" del bucket (https://pub-xxxx.r2.dev) o un dominio
    // propio conectado al bucket. Es la que se guarda en la base y la que baja Meta.
    publicUrl: httpsUrl(trimmed('R2_PUBLIC_URL')),
    // Opcional: sólo para un bucket en la jurisdicción europea o para pruebas.
    // Por defecto https://<R2_ACCOUNT_ID>.r2.cloudflarestorage.com
    endpoint: trimmed('R2_ENDPOINT').replace(/\/+$/, ''),
  },

  cronSecret: required('CRON_SECRET', 'secret-dev'),

  // Google Analytics 4 de la tienda (Tiendanube). Ver src/analytics.js.
  ga: {
    propertyId: required('GA_PROPERTY_ID', ''),
    credentialsB64: required('GA_CREDENTIALS_B64', ''),
    // Los dos WhatsApp de la tienda. Analytics no marca "consulta mayorista": lo único
    // que queda registrado es el CLIC saliente al link, y el número es lo que distingue
    // una consulta mayorista de una minorista. Por eso viven acá y no hardcodeados.
    whatsappMayorista: required('WA_MAYORISTA', '5491153248230'),
    whatsappMinorista: required('WA_MINORISTA', '5491151456431'),
  },

  // Google Ads: gasto por campaña para saber cuánto cuesta cada consulta.
  // NO usa la cuenta de servicio (Google Ads no las acepta): va con OAuth2 de
  // usuario. El refresh token se genera una vez con scripts/google-ads-token.js.
  googleAds: {
    developerToken: required('GOOGLE_ADS_DEVELOPER_TOKEN', ''),
    clientId: required('GOOGLE_ADS_CLIENT_ID', ''),
    clientSecret: required('GOOGLE_ADS_CLIENT_SECRET', ''),
    refreshToken: required('GOOGLE_ADS_REFRESH_TOKEN', ''),
    // Los 10 dígitos de la cuenta, SIN guiones.
    customerId: String(required('GOOGLE_ADS_CUSTOMER_ID', '')).replace(/\D/g, ''),
    // Sólo si la cuenta se administra desde una cuenta administradora (MCC).
    loginCustomerId: String(required('GOOGLE_ADS_LOGIN_CUSTOMER_ID', '')).replace(/\D/g, ''),
    currency: required('GOOGLE_ADS_CURRENCY', 'ARS'),
  },

  // Search Console: por qué búsquedas nos encuentran y en qué posición quedamos.
  // Usa la MISMA cuenta de servicio que Analytics (hay que darle acceso de lectura
  // a la propiedad). La URL tiene que ser igual a la de la propiedad, barra final
  // incluida; si la propiedad es de tipo dominio, va como 'sc-domain:midominio.com'.
  gsc: {
    siteUrl: required('GSC_SITE_URL', 'https://blacksindumentaria.com.ar/'),
  },

  // Notificaciones por Telegram (opcionales, gratis). Ver src/notifier.js para el paso a paso.
  telegram: {
    botToken: required('TELEGRAM_BOT_TOKEN', ''),
    chatId: required('TELEGRAM_CHAT_ID', ''),
  },

  // Contraseña del panel. Si está vacía, el panel queda SIN login (como antes) —
  // seteala en Render para cerrar el acceso público.
  dashboardPassword: required('DASHBOARD_PASSWORD', ''),

  meta: {
    pageAccessToken: required('META_PAGE_ACCESS_TOKEN'),
    igUserId: required('IG_USER_ID'),
    pageId: required('META_PAGE_ID'),
    apiVersion: API_VERSION, // se cambia en metaApi.js
    // Lectura de la cuenta publicitaria (gasto, ROAS, CAC). Token con scope ads_read;
    // si no hay uno específico, se intenta con el de página. Sin adAccountId, la
    // sección de pauta del panel simplemente no aparece (best-effort).
    adsAccessToken: process.env.META_ADS_ACCESS_TOKEN || process.env.META_PAGE_ACCESS_TOKEN || null,
    adAccountId: process.env.META_AD_ACCOUNT_ID || null,
    // Catálogo de Meta a mantener sincronizado con el stock real de Tiendanube
    // (el que usan los anuncios dinámicos). Sin esto, el sincronizador no corre.
    catalogId: process.env.META_CATALOG_ID || null,
    autoPublishPillars: (process.env.AUTO_PUBLISH_PILLARS || 'promo,producto').split(',').map((s) => s.trim()).filter(Boolean),
    // AUTO_APPROVE=true: las piezas de HOY que salieron limpias del control de calidad
    // (copy sin problemas, modelo principal, no reels sin video, slot automático) se
    // aprueban solas antes de encolar la publicación diaria. Apagado por defecto:
    // sin la variable seguís aprobando todo a mano desde el panel.
    autoApprove: bool('AUTO_APPROVE', false),
    // Historia de refuerzo automática cuando se publica un post de feed (STORY_BOOST=false para apagarla).
    // Nota: hoy queda apagada de fábrica porque la API no permite LINKEAR la historia al
    // post del feed (eso es sólo en la app), y una historia suelta no sirve de refuerzo.
    storyBoost: bool('STORY_BOOST', false),
    // Ventana de auto-publicación: si una pieza no se publicó dentro de X minutos de su
    // horario (por un error/retraso), NO se publica tarde (no sirve postear a las 21hs una
    // pieza de las 17:30). Queda 'failed' para republicar a mano. Manual no tiene este límite.
    maxPublishDelayMin: Number(process.env.PUBLISH_MAX_DELAY_MIN) || 120,
  },

  publicBaseUrl: required('PUBLIC_BASE_URL', 'http://localhost:8080'),

  brand: {
    name: 'BLACKS',
    instagram: '@blacks.indumentaria',
    site: 'www.blacksindumentaria.com.ar',
    // Dominios viejos que NO deben aparecer nunca en el copy generado.
    oldSites: ['blackshop.com.ar', 'blackshop.com', 'www.blackshop.com.ar', 'blackshop'],
    // Texto fijo del beneficio por transferencia (aparece en el bloque de precio).
    transferNote: required('BRAND_TRANSFER_NOTE', '10% de descuento pagando con transferencia'),
    // Slide de CIERRE (CTA) de los carruseles de feed: en vez de precio (que envejece)
    // va un llamado a la acción con los beneficios. Editables por variable de entorno.
    ctaHeadline: required('BRAND_CTA_HEADLINE', 'Conseguilas en la web'),
    // "Hasta": desde el 27-oct-2026 Pago Nube da 6 cuotas sólo en compras desde $65.000,
    // y el envío es gratis desde $45.000 (no en cualquier compra).
    ctaBenefits: required('BRAND_CTA_BENEFITS', 'Hasta 6 cuotas sin interés · Envío gratis desde $45.000')
      .split(/·|\|/).map((s) => s.trim()).filter(Boolean),
    colors: {
      black: '#0A0A0A',
      white: '#FFFFFF',
      darkOrange: '#C1440C',
    },
    /*
     * ¿VA EL LOGO ESTAMPADO EN LAS PIEZAS? No (pedido del dueño, 14-sep-2026):
     * "dejar de poner el logo todo el tiempo en las fotos… la página ya se trata de
     * Blacks Indumentaria, lo sacaría". El logo arriba a la izquierda competía con la
     * foto, y la barra con el dominio abajo ya dice de quién es la pieza — una sola
     * marca por imagen, que además es el criterio del propio archivo de plantillas.
     * Se vuelve a encender con BRAND_LOGO_ON_PIECES=1 sin tocar código.
     */
    logoOnPieces: bool('BRAND_LOGO_ON_PIECES', false),
    knownBrands: ['Pampero', 'Ombu', 'Ombú', 'Grafa 70', 'Grafa70', 'Gurre', 'Rueda'],
  },
};

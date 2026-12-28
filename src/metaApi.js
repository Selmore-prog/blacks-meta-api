/**
 * Lo que depende de la VERSIÓN de la API de Meta, en un solo lugar.
 *
 * Migrado de v21.0 a v26.0 el 28-dic-2026. Por qué v26.0 y no otra:
 *  · v21.0 se apaga el 21-ene-2027 (Graph). En pauta ya estaba vencida: Meta venía
 *    pasando esas llamadas solo a v25.0 (encabezado `facebook-api-version`).
 *  · v25.0 vence para pauta el 23-feb-2027: obligaba a migrar otra vez enseguida.
 *  · v27.0 (4-nov-2026) puede sumar productos del catálogo a los anuncios nuevos
 *    sin pedirlo (`product_extensions`). Si se sube a v27: apagar eso en los
 *    creativos y sacar `country` de `lookalike_spec` (publico-clientes-mayoristas.js).
 *
 * Fechas: https://developers.facebook.com/docs/graph-api/changelog/
 */
const API_VERSION = process.env.META_API_VERSION || 'v26.0';

/**
 * Desde v26.0 no existe la ubicación `explore` de Instagram: un conjunto que la
 * pida se rechaza. Los conjuntos creados antes la siguen teniendo guardada, así que
 * hay que sacarla cada vez que se copia o se reenvía la segmentación de uno.
 */
function sinExplore(targeting) {
  if (!targeting || !Array.isArray(targeting.instagram_positions)) return targeting;
  return { ...targeting, instagram_positions: targeting.instagram_positions.filter((p) => p !== 'explore') };
}

/**
 * Desde v26.0, si la marca tiene tienda de Facebook/Instagram, un creativo que no
 * diga nada puede mandar a la gente a esa tienda en vez de a la web. Va en todos los
 * creativos que llevan a la web (en los de WhatsApp y formulario no corresponde).
 */
const SOLO_SITIO = { destination_spec: { destination_type: 'WEBSITE_AND_SHOP_OPT_OUT' } };

module.exports = { API_VERSION, sinExplore, SOLO_SITIO };

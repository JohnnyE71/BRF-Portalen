/**
 * BRF-102 DEL 34/37 — centrala konstanter för mäklardiscovery.
 *
 * Allt som styr hur ofta vi hämtar, hur mycket vi hämtar och hur artigt vi
 * gör det bor HÄR, aldrig utspritt i tjänsterna.
 */

export const BJURFORS_BROKER_KEY = 'BJURFORS';

/**
 * DEL 34 — färskhet för ett kommunannonsindex: SEX TIMMAR.
 *
 * Valet är inte godtyckligt. Bjurfors sitemap visar att annonser i en enda
 * kommun ändras dagligen (Partille hade `lastmod` på fyra skilda datum inom
 * en vecka), så ett index som är ett dygn gammalt kan mycket väl sakna en
 * annons som lagts ut i morse. Samtidigt är en full omindexering ett
 * förhållandevis dyrt anrop mot en extern part, och flera Deep Checks för
 * samma kommun sker typiskt inom samma arbetspass.
 *
 * Sex timmar träffar båda kraven: en användare som kontrollerar tio
 * föreningar i Partille under en förmiddag betalar indexeringen EN gång, och
 * ingen körning presenterar ett index som är äldre än en arbetsdagshalva.
 * Behöver någon verkligen se marknaden just nu finns `forceRefresh` (DEL 36).
 */
export const BJURFORS_INVENTORY_TTL_MS = 6 * 60 * 60 * 1000;

/**
 * Minsta tid mellan två anrop mot samma värdnamn. Samma artighetsprincip som
 * redan gäller `SvenskBrfDocumentProvider` och `svenskbrf-population.provider`.
 */
export const BJURFORS_MIN_REQUEST_SPACING_MS = 500;

/** robots.txt hämtas om på nytt först när denna tid passerat. */
export const ROBOTS_CACHE_TTL_MS = 60 * 60 * 1000;

/**
 * Hur många annonssidor EN kommunkörning som mest hämtar när anroparen inte
 * anger något annat. Deep Check begränsas dessutom av sin egen
 * BROKER-budget (DEL 37) och kommer aldrig i närheten av taket.
 */
export const DEFAULT_MAX_LISTING_FETCHES = 25;

/** Tidsgräns per enskilt externt anrop. */
export const BJURFORS_REQUEST_TIMEOUT_MS = 20_000;

/** Sitemapen är ~6,5 MB; taket ger marginal utan att tillåta obegränsad hämtning. */
export const SITEMAP_MAX_BYTES = 32 * 1024 * 1024;
export const PAGE_MAX_BYTES = 4 * 1024 * 1024;

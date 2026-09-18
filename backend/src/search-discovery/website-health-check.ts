import {
  SafeFetchError,
  SafeHttpClient,
} from '../document-discovery/safe-fetch/safe-http-client';
import { parseAllowedUrl } from '../document-discovery/safe-fetch/url-guard';
import { fetchRobotsRules } from '../document-discovery/providers/robots-txt';

export type WebsiteHealthStatus =
  | 'LIVE'
  | 'REDIRECTED'
  | 'HTTP_404'
  | 'HTTP_OTHER_ERROR'
  | 'DNS_ERROR'
  | 'TIMEOUT'
  | 'ROBOTS_BLOCKED'
  | 'UNKNOWN';

export interface WebsiteHealthResult {
  status: WebsiteHealthStatus;
  finalUrl: string | null;
  detail: string | null;
}

/**
 * BRF-069 DEL 24: designbeslut ALTERNATIV A - INGEN persistens denna sprint.
 * En riktig, återkommande health-check-historik (websiteLastCheckedAt/
 * websiteHealthStatus m.fl., föreslaget i BRF-068 DEL 3) motiveras först av
 * ett schemalagt/upprepat kontrollbehov, som INTE byggs i denna sprint -
 * att lagra resultatet av en enda, on-demand-kontroll hade varit en generell
 * monitoring-arkitektur utan faktiskt behov (se sprintuppdragets egen
 * varning). Denna funktion körs därför LIVE, on-demand, ENDAST när en
 * människa öppnar en kandidats detaljvy (DEL 11) - ALDRIG per rad i den
 * potentiellt stora granskningskön (DEL 2), vilket hade inneburit ett
 * nätverksanrop per synlig rad.
 *
 * Samma klassificering (LIVE/REDIRECTED/HTTP_404/...) som BRF-068 DEL 2:s
 * kontrollerade hälsokontroll av samtliga registrerade webbplatser.
 */
export async function checkWebsiteHealth(
  safeHttp: SafeHttpClient,
  url: string,
): Promise<WebsiteHealthResult> {
  let parsed: URL;
  try {
    parsed = parseAllowedUrl(url);
  } catch (err) {
    return {
      status: 'UNKNOWN',
      finalUrl: null,
      detail: err instanceof Error ? err.message : String(err),
    };
  }

  try {
    const robots = await fetchRobotsRules(safeHttp, new URL(parsed.origin));
    if (!robots.isAllowed(parsed.pathname)) {
      return { status: 'ROBOTS_BLOCKED', finalUrl: null, detail: null };
    }

    const res = await safeHttp.fetch(url, {
      timeoutMs: 10_000,
      maxBytes: 2 * 1024 * 1024,
    });
    const finalHost = new URL(res.finalUrl).hostname.toLowerCase();
    const originalHost = parsed.hostname.toLowerCase();
    return {
      status: finalHost !== originalHost ? 'REDIRECTED' : 'LIVE',
      finalUrl: res.finalUrl,
      detail: null,
    };
  } catch (err) {
    if (err instanceof SafeFetchError) {
      const detail = err.message;
      if (err.reason === 'HTTP_ERROR' && err.httpStatus === 404) {
        return { status: 'HTTP_404', finalUrl: null, detail };
      }
      if (err.reason === 'HTTP_ERROR') {
        return { status: 'HTTP_OTHER_ERROR', finalUrl: null, detail };
      }
      if (err.reason === 'DNS_RESOLUTION_FAILED') {
        return { status: 'DNS_ERROR', finalUrl: null, detail };
      }
      if (err.reason === 'TIMEOUT') {
        return { status: 'TIMEOUT', finalUrl: null, detail };
      }
      return { status: 'UNKNOWN', finalUrl: null, detail };
    }
    return {
      status: 'UNKNOWN',
      finalUrl: null,
      detail: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Vilka origins backend accepterar CORS-anrop från.
 *
 * Bakgrund (2026-09-05): `CORS_ORIGIN` defaultade till EXAKT
 * `http://localhost:3100`. Öppnade man portalen via `http://127.0.0.1:3100`
 * i stället - samma server, samma port, men en annan origin-sträng för
 * webbläsaren - blockerades varje datahämtning, medan sidan i övrigt
 * renderades normalt. Resultatet var att t.ex. Översikt och Dashboard fastnade
 * på "Laddar översikt…" utan något synligt felmeddelande, samtidigt som alla
 * serverside-kontroller (HTTP 200, korrekt SSR-HTML, upplösbara chunkar,
 * backend-hälsa) var gröna. `localhost` och `127.0.0.1` är samma maskin men
 * ALDRIG samma origin enligt webbläsarens same-origin-regler.
 *
 * Därför tillåts båda skrivsätten som default. Listan är fortfarande en
 * uttrycklig allowlist - inte en wildcard - och kan ersättas helt via
 * `CORS_ORIGIN` (kommaseparerad) i en annan miljö.
 */

const DEFAULT_FRONTEND_PORT = 3100;

export function defaultDevOrigins(port = DEFAULT_FRONTEND_PORT): string[] {
  return [`http://localhost:${port}`, `http://127.0.0.1:${port}`];
}

/**
 * Tolkar `CORS_ORIGIN`. Tom eller ej satt variabel ger dev-defaulten ovan.
 * Flera origins anges kommaseparerat. Tomma element och extra mellanslag
 * ignoreras, så `"a, ,b "` ger `['a', 'b']`.
 */
export function parseCorsOrigins(
  rawValue: string | undefined,
  port = DEFAULT_FRONTEND_PORT,
): string[] {
  if (rawValue === undefined) return defaultDevOrigins(port);
  const parsed = rawValue
    .split(',')
    .map((value) => value.trim())
    .filter((value) => value.length > 0);
  return parsed.length > 0 ? parsed : defaultDevOrigins(port);
}

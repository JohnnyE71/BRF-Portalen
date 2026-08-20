import { SafeHttpClient } from '../safe-fetch/safe-http-client';

/**
 * robots.txt-tolkning för "User-agent: *"-gruppen, med Google/de-facto-
 * standardens utökade syntax: `*` matchar en godtycklig sekvens av tecken
 * i en regel, `$` ankrar slutet av regeln, och när flera regler matchar
 * samma sökväg vinner den LÄNGSTA regeln (mätt i tecken i själva mönstret,
 * inte i sökvägen) - vid oavgjort längd vinner `Allow` (samma prioritering
 * som Google/de flesta well-behaved crawlers använder).
 *
 * BRF-020A4 DEL 3: den tidigare implementationen behandlade ENDAST
 * `Disallow`-rader som bokstavliga PREFIX och ignorerade `Allow` helt. Det
 * gjorde att t.ex. `Disallow: /*` (en vanlig "blockera allt utom nedan"-
 * regel, verifierad på riktigt mot `hemma.sbc.se` i BRF-020A3) ALDRIG
 * matchade någon riktig sökväg (ingen sökväg börjar bokstavligen med
 * tecknen "/*") - dvs. bugg gjorde att en uttryckligt blockerad sökväg
 * felaktigt klassificerades som TILLÅTEN. Hämtningen är fortsatt
 * "best effort" - saknas/kan inte hämtas robots.txt antas allt tillåtet
 * (samma beteende som de flesta well-behaved crawlers har som fallback).
 */

interface RobotsRule {
  /** Originalvärdet från Allow:/Disallow: - ALDRIG tomt (tomma Disallow-värden hoppas över vid parsning, se nedan). */
  pattern: string;
  allow: boolean;
}

function escapeRegExpLiteral(segment: string): string {
  return segment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Bygger en regex från ett robots.txt-mönster: `*` -> godtycklig sekvens,
 * ett avslutande `$` -> ankrat slut, allt annat matchas bokstavligt
 * (prefix-matchning om inget `$` finns i slutet, precis som tidigare
 * beteende för enkla prefix-regler).
 */
function patternToRegExp(pattern: string): RegExp {
  const anchored = pattern.endsWith('$');
  const body = anchored ? pattern.slice(0, -1) : pattern;
  const parts = body.split('*').map(escapeRegExpLiteral);
  const source = '^' + parts.join('.*') + (anchored ? '$' : '');
  return new RegExp(source);
}

export class RobotsTxtRules {
  private readonly compiled: Array<{ rule: RobotsRule; regex: RegExp }>;

  constructor(rules: RobotsRule[]) {
    this.compiled = rules.map((rule) => ({
      rule,
      regex: patternToRegExp(rule.pattern),
    }));
  }

  isAllowed(pathname: string): boolean {
    let best: RobotsRule | null = null;
    for (const { rule, regex } of this.compiled) {
      if (!regex.test(pathname)) continue;
      if (
        !best ||
        rule.pattern.length > best.pattern.length ||
        (rule.pattern.length === best.pattern.length &&
          rule.allow &&
          !best.allow)
      ) {
        best = rule;
      }
    }
    // Ingen matchande regel alls -> tillåtet (samma default som tidigare).
    return best ? best.allow : true;
  }
}

/**
 * BRF-020A4 DEL 5: hjälpfunktion för att kontrollera EN specifik URL mot dess
 * egen värds robots.txt vid en enskild åtgärd (t.ex. ett importförsök) - inte
 * bara vid en sidcrawl. Hämtar robots.txt on demand (samma "best effort"-
 * princip: går inte robots.txt att hämta antas tillåtet).
 */
export async function isUrlAllowedByRobots(
  safeHttp: SafeHttpClient,
  url: string,
): Promise<boolean> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return true; // Ogiltig URL hanteras av annan validering, inte robots-kontrollen.
  }
  const rules = await fetchRobotsRules(safeHttp, new URL(parsed.origin));
  return rules.isAllowed(parsed.pathname);
}

export async function fetchRobotsRules(
  safeHttp: SafeHttpClient,
  origin: URL,
): Promise<RobotsTxtRules> {
  try {
    const robotsUrl = new URL('/robots.txt', origin);
    const res = await safeHttp.fetch(robotsUrl.toString(), {
      timeoutMs: 8_000,
      maxBytes: 200 * 1024,
    });
    if (res.statusCode !== 200) {
      return new RobotsTxtRules([]);
    }
    return new RobotsTxtRules(parseRobotsRules(res.body.toString('utf-8')));
  } catch {
    return new RobotsTxtRules([]);
  }
}

function parseRobotsRules(robotsTxt: string): RobotsRule[] {
  const lines = robotsTxt.split(/\r?\n/);
  const rules: RobotsRule[] = [];
  let inWildcardGroup = false;

  for (const rawLine of lines) {
    const line = rawLine.split('#')[0].trim();
    if (!line) continue;
    const [rawKey, ...rest] = line.split(':');
    const key = rawKey.trim().toLowerCase();
    const value = rest.join(':').trim();

    if (key === 'user-agent') {
      inWildcardGroup = value === '*';
      continue;
    }
    if (!inWildcardGroup || !value) continue;
    if (key === 'disallow') {
      rules.push({ pattern: value, allow: false });
    } else if (key === 'allow') {
      rules.push({ pattern: value, allow: true });
    }
  }
  return rules;
}

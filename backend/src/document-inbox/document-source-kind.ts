import type { DiscoveryMethod } from '../../generated/prisma/client';

/**
 * BRF-113 - vilken SORTS källa en dokumentreferens kommer från, härlett ur
 * discovery-metod och värdnamn. Rent, deterministiskt, ingen databas.
 *
 * `discoveryMethod` säger hur vi hittade referensen; `sourceKind` säger vad
 * källan ÄR. De skiljer sig när en "BRF-webbplats" i själva verket är en
 * förvaltarplattform (hsb.se/riksbyggen.se/sbc) - då är källan
 * MANAGER_HOSTED, inte WEBSITE, även om crawlen gick via `Brf.website`
 * (BRF-112 §45). Ingen källa döps om för att få högre WEBSITE-yield.
 */
export type DocumentSourceKind =
  | 'WEBSITE'
  | 'MANAGER_HOSTED'
  | 'BROKER'
  | 'SVENSKBRF'
  | 'SEARCH'
  | 'MANUAL'
  | 'OTHER';

/** Förvaltar-/plattformsdomäner där en förenings sida bara är en undersida. */
const MANAGER_HOSTS: readonly { host: string; provider: string }[] = [
  { host: 'hsb.se', provider: 'HSB' },
  { host: 'riksbyggen.se', provider: 'RIKSBYGGEN' },
  { host: 'sbc.se', provider: 'SBC' },
  { host: 'bostadsratterna.se', provider: 'BOSTADSRATTERNA' },
];

const BROKER_HOSTS: readonly { host: string; provider: string }[] = [
  { host: 'bjurfors.se', provider: 'BJURFORS' },
  { host: 'lundin.se', provider: 'LUNDIN' },
  { host: 'svenskfast.se', provider: 'SVENSK_FASTIGHETSFORMEDLING' },
  { host: 'fastighetsbyran.se', provider: 'FASTIGHETSBYRAN' },
  // BRF-140 (efter BRF-139): fastighetsbyran.se omdirigerar till .com, den
  // faktiska, live domänen - läggs till separat (hostMatches gör ingen
  // fuzzy/domän-alias-matchning). media.fastighetsbyran.se är den separata
  // värden för själva dokumentfilerna (BRF-139: "/Fil/{id}"-mönstret).
  { host: 'fastighetsbyran.com', provider: 'FASTIGHETSBYRAN' },
  { host: 'media.fastighetsbyran.se', provider: 'FASTIGHETSBYRAN' },
  { host: 'maklarhuset.se', provider: 'MAKLARHUSET' },
  { host: 'erikolsson.se', provider: 'ERIK_OLSSON' },
  { host: 'notar.se', provider: 'NOTAR' },
  { host: 'lansfast.se', provider: 'LANSFAST' },
  { host: 'maklarobjekt.se', provider: 'VITEC_MAKLAROBJEKT' },
  { host: 'hemnet.se', provider: 'HEMNET' },
  { host: 'booli.se', provider: 'BOOLI' },
];

function normalizeHost(domain: string | null | undefined): string {
  const h = (domain ?? '').trim().toLowerCase();
  return h.startsWith('www.') ? h.slice(4) : h;
}

function hostMatches(host: string, candidate: string): boolean {
  return host === candidate || host.endsWith(`.${candidate}`);
}

export interface DocumentSourceClassification {
  sourceKind: DocumentSourceKind;
  /** Stabil providerkod (t.ex. BJURFORS, HSB). null = föreningens egen domän/okänd. */
  provider: string | null;
}

export function classifyDocumentSource(params: {
  discoveryMethod: DiscoveryMethod;
  sourceDomain: string | null | undefined;
  /** Redan lagrad provider (t.ex. satt av mäklarkonnektorn) vinner alltid. */
  storedProvider?: string | null;
}): DocumentSourceClassification {
  const host = normalizeHost(params.sourceDomain);
  const manager = MANAGER_HOSTS.find((m) => hostMatches(host, m.host));
  const broker = BROKER_HOSTS.find((b) => hostMatches(host, b.host));
  const provider =
    params.storedProvider?.trim() ||
    manager?.provider ||
    broker?.provider ||
    null;

  switch (params.discoveryMethod) {
    case 'BROKER':
      return { sourceKind: 'BROKER', provider };
    case 'SVENSKBRF':
      return { sourceKind: 'SVENSKBRF', provider: provider ?? 'SVENSKBRF' };
    case 'HSB':
      return { sourceKind: 'MANAGER_HOSTED', provider: provider ?? 'HSB' };
    case 'RIKSBYGGEN':
      return {
        sourceKind: 'MANAGER_HOSTED',
        provider: provider ?? 'RIKSBYGGEN',
      };
    case 'SBC':
      return { sourceKind: 'MANAGER_HOSTED', provider: provider ?? 'SBC' };
    case 'MANUAL':
      return { sourceKind: 'MANUAL', provider };
    case 'SEARCH':
      // Ett sökresultat som landade på en mäklar-/förvaltardomän beskrivs
      // efter domänen - sökmotorn är inte källan, bara vägen dit.
      if (broker) return { sourceKind: 'BROKER', provider };
      if (manager) return { sourceKind: 'MANAGER_HOSTED', provider };
      return { sourceKind: 'SEARCH', provider };
    case 'BRF_WEBSITE':
      if (manager) return { sourceKind: 'MANAGER_HOSTED', provider };
      if (broker) return { sourceKind: 'BROKER', provider };
      return { sourceKind: 'WEBSITE', provider };
    case 'BOLAGSVERKET':
    case 'OTHER':
    default:
      return { sourceKind: 'OTHER', provider };
  }
}

/** Läsbar etikett för UI. */
export function providerLabel(provider: string | null): string | null {
  if (!provider) return null;
  const labels: Record<string, string> = {
    BJURFORS: 'Bjurfors',
    LUNDIN: 'Lundin',
    HSB: 'HSB',
    RIKSBYGGEN: 'Riksbyggen',
    SBC: 'SBC',
    BOSTADSRATTERNA: 'Bostadsrätterna',
    SVENSKBRF: 'SvenskBRF',
    SVENSK_FASTIGHETSFORMEDLING: 'Svensk Fastighetsförmedling',
    FASTIGHETSBYRAN: 'Fastighetsbyrån',
    MAKLARHUSET: 'Mäklarhuset',
    ERIK_OLSSON: 'Erik Olsson',
    NOTAR: 'Notar',
    LANSFAST: 'Länsförsäkringar Fastighetsförmedling',
    VITEC_MAKLAROBJEKT: 'Mäklarobjekt (Vitec)',
    HEMNET: 'Hemnet',
    BOOLI: 'Booli',
  };
  return labels[provider] ?? provider;
}

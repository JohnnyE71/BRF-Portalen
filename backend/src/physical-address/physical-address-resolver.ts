/**
 * BRF-117A — PhysicalPropertyResolver (ren kärna, inga Prisma-/Nest-beroenden).
 *
 * Skiljer strikt på:
 *   REGISTERED / POSTAL ADDRESS  (Brf.correspondence*, Bolagsverket-snapshot)
 *   PHYSICAL PROPERTY ADDRESS    (resultatet av denna resolver)
 *
 * Statusmodell (avsiktligt liten):
 *   UNRESOLVED      ingen adresskandidat av fysisk form finns
 *   CANDIDATE       exakt en (normaliserad) fysisk kandidat, INTE externt verifierad
 *   VERIFIED        Lantmäteriet har matchat kandidaten (objektidentitet finns)
 *   CONFLICT        två eller fler olika fysiska kandidater (eller Lantmäteriet ≠ kandidat)
 *   NOT_APPLICABLE  underlaget saknas helt (ingen adressrad alls)
 *
 * Provenance per kandidat: source, sourceReference, resolvedAt, resolutionMethod,
 * confidence. VALUE SHAPE ÄR INTE SOURCE VERIFICATION: en kandidat från
 * BOLAGSVERKET får aldrig VERIFIED bara för att den ser fysisk ut.
 *
 * Multi-building-säkert resultat (§17): `candidates`, `buildings` och
 * `properties` är listor; `primary` är bara en pekare för pilot-UI. Ingen
 * auto-apply: resolvern returnerar, den skriver aldrig.
 */
import {
  AddressShape,
  AdministrativeAddress,
  areSamePhysicalStreetAddress,
  classifyAddressShape,
  normalizePhysicalAddress,
  NormalizedStreetAddress,
} from './address-shape';
import {
  LantmaterietAddressLookup,
  LantmaterietLookupOutcome,
} from './lantmateriet-address-lookup';
import {
  NoopSharedAddressRiskLookup,
  SharedAddressRiskLookup,
} from './shared-address-risk';

export type PhysicalAddressStatus =
  'UNRESOLVED' | 'CANDIDATE' | 'VERIFIED' | 'CONFLICT' | 'NOT_APPLICABLE';

/**
 * Var kandidatvärdet kommer ifrån - aldrig sammanblandat med
 * verifieringsstatus. `DOCUMENT_EVIDENCE` (BRF-123 STEG 9) representerar en
 * FYSISK adress/byggnadsuppgift explicit läst ur ett redan importerat
 * dokument (t.ex. "Föreningens fastigheter är belägna på X" i en
 * årsredovisning) - INTE en kontakt-/postadress. Precis som BRF_RECORD/
 * BOLAGSVERKET är detta bara ett RÅTT kandidatvärde: `eligible`/`shape`
 * avgörs av SAMMA `classifyAddressShape()`, och VERIFIED kräver fortfarande
 * Lantmäteriets oberoende bekräftelse - svag/felaktig dokumentevidens kan
 * alltså aldrig ensam skapa VERIFIED (STEG 10).
 */
export type PhysicalAddressSource =
  'BRF_RECORD' | 'BOLAGSVERKET' | 'DOCUMENT_EVIDENCE' | 'LANTMATERIET';

export type ResolutionMethod =
  'VALUE_SHAPE_ONLY' | 'LANTMATERIET_FRITEXT' | 'NONE';

export type PhysicalAddressConfidence = 'NONE' | 'LOW' | 'MEDIUM' | 'HIGH';

export interface AddressInput {
  source: Exclude<PhysicalAddressSource, 'LANTMATERIET'>;
  /** Läsbar källpekare, t.ex. "Brf.correspondence* (uppdaterad 2026-09-06)" eller "BolagsverketOrganisation <id> hämtad 2026-09-06". */
  sourceReference: string;
  address: AdministrativeAddress;
}

export interface PhysicalAddressCandidate {
  source: PhysicalAddressSource;
  sourceReference: string;
  /** Råvärdet som det står i källan. */
  raw: AdministrativeAddress;
  shape: AddressShape;
  /** Endast satt för PHYSICAL_ADDRESS-form. */
  normalized: NormalizedStreetAddress | null;
  /** Sant om värdet får användas som fysisk kandidat (= PHYSICAL_ADDRESS-form). */
  eligible: boolean;
  rejectReason: string | null;
}

export interface LantmaterietMatch {
  /** Lantmäteriets adressidentifierare (`belagenhetsadressreferens.objektidentitet`). */
  objektidentitet: string;
  /** Lantmäteriets etikett (`adress`). */
  adress: string;
  /** Sant om etiketten normaliserar till samma gata + husnummer(+suffix) som kandidaten. */
  exactHouseNumber: boolean;
}

export interface PhysicalAddressResolution {
  brfId: string;
  status: PhysicalAddressStatus;
  resolvedAt: string;
  resolutionMethod: ResolutionMethod;
  confidence: PhysicalAddressConfidence;
  /** Kandidaten pilot-UI visar först. Aldrig ett "val" vid CONFLICT (då null). */
  primary: PhysicalAddressCandidate | null;
  candidates: PhysicalAddressCandidate[];
  /** Distinkta fysiska adresser (normaliserade) - fler än en ⇒ CONFLICT. */
  distinctPhysicalAddresses: string[];
  lantmateriet: {
    attempted: boolean;
    outcome: LantmaterietLookupOutcome['kind'] | null;
    note: string | null;
    requests: number;
    matches: LantmaterietMatch[];
  };
  /** 1..N-förberedda listor (§17) - fylls först när Lantmäteriet ger identifierare. */
  buildings: { objektidentitet: string; source: 'LANTMATERIET' }[];
  properties: {
    objektidentitet: string;
    beteckning: string | null;
    source: 'LANTMATERIET';
  }[];
  conflicts: string[];
  notes: string[];
  /** Resolvern skriver aldrig - alltid false, exponeras så att UI/tester kan bekräfta det. */
  applied: false;
}

const REJECT_LABEL: Record<AddressShape, string | null> = {
  PHYSICAL_ADDRESS: null,
  POSTAL_ADDRESS: 'ofullständig postadress (postnummer/ort saknas)',
  BOX_ADDRESS: 'boxadress - ingen byggnad',
  CARE_OF_ADDRESS: 'c/o-adress - någon annans adress',
  MANAGER_ADDRESS: 'förvaltar-/faktureringsadress',
  UNKNOWN: 'ingen gatuadress med husnummer',
};

export function toCandidate(input: AddressInput): PhysicalAddressCandidate {
  const shape = classifyAddressShape(input.address);
  const normalized = normalizePhysicalAddress(input.address);
  return {
    source: input.source,
    sourceReference: input.sourceReference,
    raw: input.address,
    shape,
    normalized,
    eligible: shape === 'PHYSICAL_ADDRESS' && normalized !== null,
    rejectReason: REJECT_LABEL[shape],
  };
}

/**
 * BRF-117B — Lantmäteriets `adress`-etikett är i verkligheten ofta
 * "Kommun [Trakt] Gatunamn Nummer[Suffix] Postnummer Postort"
 * (t.ex. "Mölndal Fässberg Växthusgatan 20B 43160 Mölndal"), inte bara
 * "Gatunamn Nummer[Suffix]" som BRF-117A:s ursprungliga fixturer antog.
 * Ett försök att PARSA ut gatunamnet ur etiketten (allt före första
 * siffran) är därför opålitligt - "Mölndal Fässberg" hamnade i gatunamnet
 * i stället för kommun/trakt, vilket gjorde en verklig, korrekt Dalen
 * nr 26-träff till en falsk CONFLICT (upptäckt i BRF-117B:s pilot mot
 * riktiga Lantmäteriet-data, inte bara antaget).
 *
 * Löst genom att i stället SÖKA efter den REDAN KÄNDA, förväntade gatan
 * (`want`) inuti etiketten - vi behöver aldrig gissa var kommun/trakt
 * slutar och gatunamnet börjar, eftersom vi redan vet vilket gatunamn vi
 * letar efter. Kräver ordgräns kring gatunamnet och att husnumret (+ ev.
 * bokstavssuffix) följer direkt efter.
 */
function labelMatchesAddress(
  label: string,
  want: NormalizedStreetAddress,
): boolean {
  const streetEscaped = want.streetName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(
    `(?:^|[^\\p{L}])${streetEscaped}\\s+${want.houseNumber}(?!\\d)\\s?([A-Za-z])?(?![\\p{L}])`,
    'iu',
  );
  const m = pattern.exec(label.trim());
  if (!m) return false;
  const suffix = m[1] ? m[1].toLowerCase() : null;
  return suffix === (want.houseNumberSuffix?.toLowerCase() ?? null);
}

export async function resolvePhysicalAddress(
  brfId: string,
  inputs: AddressInput[],
  lookup: LantmaterietAddressLookup,
  now: () => Date = () => new Date(),
  // BRF-122A STEG 8 (pre-resolution collision guard). Frivillig, standard =
  // Noop (alltid NONE) så att alla BEFINTLIGA anropare/tester förblir
  // oförändrade - endast den riktiga produktionsvägen (physical-address.
  // service.ts) binder en verklig, Prisma-baserad uppslagning.
  sharedAddressRiskLookup: SharedAddressRiskLookup = new NoopSharedAddressRiskLookup(),
): Promise<PhysicalAddressResolution> {
  const resolvedAt = now().toISOString();
  const candidates = inputs.map(toCandidate);
  const notes: string[] = [];
  const conflicts: string[] = [];
  const hasAnyValue = inputs.some(
    (i) =>
      (i.address.street ?? '').trim() || (i.address.postalCity ?? '').trim(),
  );

  const eligible = candidates.filter((c) => c.eligible && c.normalized);
  const distinct = new Map<string, PhysicalAddressCandidate>();
  for (const c of eligible)
    if (!distinct.has(c.normalized!.comparisonKey))
      distinct.set(c.normalized!.comparisonKey, c);

  // BRF-145 — postnummer/ort är postroutingmetadata, ALDRIG en del av en
  // byggnads fysiska identitet (se `physicalStreetIdentityKey()`-moduldoc).
  // Om SAMTLIGA byte-distinkta kandidater ändå delar exakt samma
  // gata+husnummer+suffix tolereras skillnaden - det räknas INTE som en
  // fysisk adresskonflikt. Representanten som behålls är den FÖRSTA i
  // redan existerande käll-ordning (`buildAddressInputs()`: BRF_RECORD
  // före BOLAGSVERKET) - samma "först sedd vinner"-konvention `distinct`
  // redan använder för byte-identiska adresser, INTE ett nytt, eget beslut
  // om vilken källas postnummer som är "rätt" (se STEG 9: den frågan
  // avgörs aldrig här - Lantmäteriets egen husnummermatchning i det
  // efterföljande steget är oberoende av vilket postnummer som skickades in).
  let effectiveDistinct = distinct;
  let postalToleranceApplied = false;
  if (distinct.size > 1) {
    const values = [...distinct.values()];
    const allSamePhysicalStreet = values.every((c) =>
      areSamePhysicalStreetAddress(c.normalized!, values[0].normalized!),
    );
    if (allSamePhysicalStreet) {
      const representative = values[0];
      effectiveDistinct = new Map([
        [representative.normalized!.comparisonKey, representative],
      ]);
      postalToleranceApplied = true;
      notes.push(
        `Källorna anger samma fysiska gata/husnummer (${values
          .map((c) => c.normalized!.display)
          .join(
            ' / ',
          )}) men olika postnummer/ort - postnummer är inte en del av den fysiska adressidentiteten, detta räknas inte som en adresskonflikt.`,
      );
    }
  }
  const distinctPhysicalAddresses = [...effectiveDistinct.values()].map(
    (c) => c.normalized!.display,
  );

  for (const c of candidates) {
    if (!c.eligible)
      notes.push(
        `${sourceLabel(c.source)}: ${c.rejectReason ?? 'ej fysisk kandidat'}${c.raw.street ? ` ("${c.raw.street}")` : ''}.`,
      );
  }

  const base: PhysicalAddressResolution = {
    brfId,
    status: 'UNRESOLVED',
    resolvedAt,
    resolutionMethod: 'NONE',
    confidence: 'NONE',
    primary: null,
    candidates,
    distinctPhysicalAddresses,
    lantmateriet: {
      attempted: false,
      outcome: null,
      note: null,
      requests: 0,
      matches: [],
    },
    buildings: [],
    properties: [],
    conflicts,
    notes,
    applied: false,
  };

  if (!hasAnyValue) {
    return {
      ...base,
      status: 'NOT_APPLICABLE',
      notes: [...notes, 'Ingen registrerad adress finns i någon källa.'],
    };
  }
  if (distinct.size === 0) {
    return {
      ...base,
      status: 'UNRESOLVED',
      resolutionMethod: 'VALUE_SHAPE_ONLY',
    };
  }
  if (effectiveDistinct.size > 1) {
    for (const c of effectiveDistinct.values())
      conflicts.push(`${sourceLabel(c.source)}: ${c.normalized!.display}`);
    notes.push(
      'Källorna anger olika fysiska adresser - ingen väljs automatiskt.',
    );
    return {
      ...base,
      status: 'CONFLICT',
      resolutionMethod: 'VALUE_SHAPE_ONLY',
      confidence: 'NONE',
      primary: null,
    };
  }

  // Exakt en fysisk kandidat (eventuellt från flera samstämmiga källor, eller
  // BRF-145: flera källor som är TOLERANT samma fysiska gatuadress).
  const candidate = [...effectiveDistinct.values()][0];
  const agreeingSources = eligible
    .filter(
      (c) =>
        c.normalized!.comparisonKey === candidate.normalized!.comparisonKey,
    )
    .map((c) => c.source);
  if (agreeingSources.length > 1)
    notes.push(
      `Samma adress i ${agreeingSources.map(sourceLabel).join(' och ')}.`,
    );
  else if (candidates.length > 1 && !postalToleranceApplied)
    notes.push(
      `Endast ${sourceLabel(candidate.source)} bär en fysisk adressform.`,
    );

  // BRF-122A STEG 8 - pre-resolution collision guard. Görs FÖRE Lantmäteriet-
  // anropet (sparar ett externt anrop när risken redan är hög) och baseras
  // ENDAST på redan lagrad data (aldrig en gissning) - se shared-address-risk.ts
  // för den fullständiga, flerfaktors-bedömningen och varför "delad adress"
  // ensamt aldrig räcker som bevis.
  const risk = await sharedAddressRiskLookup.assess(candidate.normalized!);
  if (risk.level === 'HIGH') {
    return {
      ...base,
      status: 'CANDIDATE',
      resolutionMethod: 'VALUE_SHAPE_ONLY',
      confidence: 'LOW',
      primary: candidate,
      notes: [
        ...notes,
        `Automatisk Lantmäteriet-verifiering hoppades över: ${risk.reason ?? 'adressen bedömdes som en delad förvaltaradress.'}`,
      ],
    };
  }

  const outcome = await lookup.lookup(candidate.normalized!);
  const lm = {
    attempted: outcome.kind !== 'NOT_ENABLED',
    outcome: outcome.kind,
    note: 'note' in outcome ? outcome.note : null,
    requests: 'requests' in outcome ? outcome.requests : 0,
    matches: [] as LantmaterietMatch[],
  };

  if (outcome.kind === 'MATCHES') {
    const want = candidate.normalized!;
    lm.matches = outcome.references.map((r) => {
      const exact = labelMatchesAddress(r.adress, want);
      return {
        objektidentitet: r.objektidentitet,
        adress: r.adress,
        exactHouseNumber: exact,
      };
    });
    const exactMatches = lm.matches.filter((m) => m.exactHouseNumber);
    if (exactMatches.length === 1) {
      return {
        ...base,
        status: 'VERIFIED',
        resolutionMethod: 'LANTMATERIET_FRITEXT',
        confidence: 'HIGH',
        primary: { ...candidate, source: candidate.source },
        lantmateriet: lm,
        notes: [
          ...notes,
          `Lantmäteriet bekräftar adressen (objektidentitet ${exactMatches[0].objektidentitet}).`,
        ],
      };
    }
    if (exactMatches.length > 1) {
      conflicts.push(
        `Lantmäteriet gav ${exactMatches.length} exakta träffar för samma adress.`,
      );
      return {
        ...base,
        status: 'CONFLICT',
        resolutionMethod: 'LANTMATERIET_FRITEXT',
        confidence: 'LOW',
        lantmateriet: lm,
      };
    }
    // Träffar finns men ingen med exakt husnummer/suffix ("20" ≠ "20 B") - aldrig ett tyst val.
    conflicts.push(
      `Lantmäteriet gav ${lm.matches.length} träff(ar) men ingen med exakt husnummer: ${lm.matches.map((m) => m.adress).join(', ')}.`,
    );
    return {
      ...base,
      status: 'CONFLICT',
      resolutionMethod: 'LANTMATERIET_FRITEXT',
      confidence: 'LOW',
      lantmateriet: lm,
    };
  }

  const method: ResolutionMethod =
    outcome.kind === 'NOT_ENABLED'
      ? 'VALUE_SHAPE_ONLY'
      : 'LANTMATERIET_FRITEXT';
  if (outcome.kind === 'NO_MATCH')
    notes.push(
      'Lantmäteriet hittade ingen belägenhetsadress för kandidaten - kandidaten kvarstår overifierad.',
    );
  if (outcome.kind === 'UNAVAILABLE')
    notes.push(
      `Lantmäteriet kunde inte nås (${outcome.reason}${outcome.httpStatus ? `, HTTP ${outcome.httpStatus}` : ''}) - kandidaten kvarstår overifierad.`,
    );
  return {
    ...base,
    status: 'CANDIDATE',
    resolutionMethod: method,
    confidence: agreeingSources.length > 1 ? 'MEDIUM' : 'LOW',
    primary: candidate,
    lantmateriet: lm,
  };
}

export function sourceLabel(source: PhysicalAddressSource): string {
  switch (source) {
    case 'BRF_RECORD':
      return 'BRF-posten';
    case 'BOLAGSVERKET':
      return 'Bolagsverket-snapshot';
    case 'DOCUMENT_EVIDENCE':
      return 'Dokumentevidens (redan importerat dokument)';
    case 'LANTMATERIET':
      return 'Lantmäteriet';
  }
}

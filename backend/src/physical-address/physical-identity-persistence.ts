/**
 * BRF-117D — ren degraderingsskyddslogik (inga Prisma-/Nest-beroenden) för
 * att avgöra HUR en ny, live upplöst `PhysicalIdentity` ska (eller INTE ska)
 * skrivas ovanpå en redan lagrad `BrfPhysicalAddress`-rad.
 *
 * PERMANENT REGEL (CLAUDE.md/BRF-117D): en redan lagrad VERIFIED-rad får
 * ALDRIG automatiskt skrivas över eller degraderas av en senare CANDIDATE,
 * UNRESOLVED, ett tekniskt fel/timeout, eller en ANNAN VERIFIED-adress.
 * Endast en NY, lyckad VERIFIED-omkontroll av SAMMA adress uppdaterar
 * `lastVerifiedAt`/geometrin. En avvikande VERIFIED-identitet flaggas som
 * konflikt i stället för att skrivas över.
 */
import { PhysicalIdentity } from './physical-identity-types';

export type StoredPhysicalIdentityStatus =
  'VERIFIED' | 'CANDIDATE' | 'CONFLICT' | 'UNRESOLVED';

/** Det (minimala) som behövs av en redan lagrad rad för att fatta beslutet. */
export interface StoredPhysicalIdentitySummary {
  status: StoredPhysicalIdentityStatus;
  lantmaterietObjectId: string | null;
  street: string | null;
  postalCode: string | null;
  city: string | null;
  firstVerifiedAt: Date | null;
}

export interface PhysicalIdentityPersistenceDecision {
  /** Om huvudidentiteten (status/adress/fastighet(er)/byggnad(er)) ska skrivas. */
  applyIdentity: boolean;
  /** Endast sant när detta är den FÖRSTA lyckade VERIFIED-verifieringen någonsin för denna BRF. */
  setFirstVerifiedAt: boolean;
  /** Endast sant när en NY, godkänd VERIFIED-identitet skrivs (första gången ELLER en bekräftande omkontroll av samma adress). */
  setLastVerifiedAt: boolean;
  /**
   * Det senaste FÖRSÖKETS utfall - `null` betyder "vet inte, lämna
   * oförändrat" (ett tekniskt fel ger inget giltigt PhysicalIdentityStatus-
   * utfall att bokföra).
   */
  lastCheckOutcome: StoredPhysicalIdentityStatus | null;
  /** Textbeskrivning av ett tekniskt fel vid detta försök, annars `null` (rensar ett ev. tidigare fel). */
  lastCheckError: string | null;
  /** Extra anteckning att lägga till - t.ex. varför en avvikande VERIFIED-identitet avvisades. */
  note: string | null;
}

function sameVerifiedAddress(
  existing: StoredPhysicalIdentitySummary,
  fresh: PhysicalIdentity,
): boolean {
  const freshId = fresh.primaryAddress?.objectId ?? null;
  if (existing.lantmaterietObjectId && freshId) {
    return existing.lantmaterietObjectId === freshId;
  }
  // Fallback om ett objekt-id saknas på endera sidan (bör inte hända för en
  // riktig VERIFIED-rad, men degraderingsskyddet får aldrig krascha på det) -
  // jämför då den normaliserade adresstexten i stället.
  return (
    (existing.street ?? null) === (fresh.primaryAddress?.street ?? null) &&
    (existing.postalCode ?? null) ===
      (fresh.primaryAddress?.postalCode ?? null) &&
    (existing.city ?? null) === (fresh.primaryAddress?.city ?? null)
  );
}

/**
 * @param existing Redan lagrad rad, eller `null` om BRF:en aldrig kontrollerats förut.
 * @param fresh Resultatet av en NY, lyckad live-upplösning (ett tekniskt fel representeras separat via `checkError`, inte här).
 * @param checkError Satt när själva upplösningsförsöket kastade/timeoutade - `fresh` är i så fall inte tillgängligt/tillförlitligt.
 */
export function decidePhysicalIdentityPersistence(
  existing: StoredPhysicalIdentitySummary | null,
  fresh: PhysicalIdentity | null,
  checkError: string | null = null,
): PhysicalIdentityPersistenceDecision {
  // Ett tekniskt fel (timeout, kastat undantag) ger ALDRIG en skrivning av
  // huvudidentiteten - oavsett vad som redan finns lagrat.
  if (checkError) {
    return {
      applyIdentity: false,
      setFirstVerifiedAt: false,
      setLastVerifiedAt: false,
      lastCheckOutcome: null,
      lastCheckError: checkError,
      note: null,
    };
  }
  if (!fresh) {
    throw new Error('fresh måste anges när checkError inte är satt.');
  }

  if (!existing) {
    // Aldrig kontrollerad förut - inget att skydda, skriv resultatet som det är.
    return {
      applyIdentity: true,
      setFirstVerifiedAt: fresh.status === 'VERIFIED',
      setLastVerifiedAt: fresh.status === 'VERIFIED',
      lastCheckOutcome: fresh.status,
      lastCheckError: null,
      note: null,
    };
  }

  if (existing.status !== 'VERIFIED') {
    // Ingen skyddad baslinje finns - en ny upplösning (oavsett utfall) får
    // ersätta den tidigare, ej verifierade raden.
    return {
      applyIdentity: true,
      setFirstVerifiedAt:
        fresh.status === 'VERIFIED' && !existing.firstVerifiedAt,
      setLastVerifiedAt: fresh.status === 'VERIFIED',
      lastCheckOutcome: fresh.status,
      lastCheckError: null,
      note: null,
    };
  }

  // existing.status === 'VERIFIED' - degraderingsskyddet gäller.
  if (fresh.status !== 'VERIFIED') {
    // En sämre eller osäker ny upplösning (CANDIDATE/UNRESOLVED/CONFLICT)
    // får ALDRIG degradera en redan verifierad rad.
    return {
      applyIdentity: false,
      setFirstVerifiedAt: false,
      setLastVerifiedAt: false,
      lastCheckOutcome: fresh.status,
      lastCheckError: null,
      note: null,
    };
  }

  if (sameVerifiedAddress(existing, fresh)) {
    // En bekräftande omkontroll av SAMMA adress - uppdatera geometri/fält
    // och `lastVerifiedAt`, men `firstVerifiedAt` rörs aldrig igen.
    return {
      applyIdentity: true,
      setFirstVerifiedAt: false,
      setLastVerifiedAt: true,
      lastCheckOutcome: 'VERIFIED',
      lastCheckError: null,
      note: null,
    };
  }

  // En NY, AVVIKANDE VERIFIED-identitet - flaggas för granskning i stället
  // för att tyst skriva över den lagrade adressen.
  return {
    applyIdentity: false,
    setFirstVerifiedAt: false,
    setLastVerifiedAt: false,
    lastCheckOutcome: 'CONFLICT',
    lastCheckError: null,
    note: 'En ny kontroll gav en AVVIKANDE verifierad adress jämfört med den redan lagrade - inte tillämpad automatiskt. Kräver manuell granskning.',
  };
}

/**
 * BRF-132 — ren, testbar kärna (inga Prisma-/Nest-beroenden) för den
 * register-unit-baserade motsvarigheten till BRF-131s reverification-runner.
 *
 * BRF-131 byggde en säker omverifiering för ADRESS-baserade VERIFIED
 * identiteter och upptäckte samtidigt (STEG 8) att `PhysicalIdentityService.resolve()`
 * inte kan användas för de ~62 REGISTER_UNIT_BASED identiteterna (se
 * `../physical-identity-verification-mode.ts` och CLAUDE.md `## Fysisk
 * identitet`). Denna fil bygger den saknade andra vägen.
 *
 * Återanvänder MEDVETET, oförändrat, BRF-131s redan verifierade
 * `classifyReverification()`/`shouldApply()`/`hasMissingBrf130Attributes()`
 * (`../reverification/physical-identity-reverification.ts`) - de är rena
 * jämförelsefunktioner mellan två `PhysicalIdentity`-objekt och känner inte
 * till HUR `fresh` togs fram (adress eller registerenhet). Detta är exakt den
 * återanvändning sprintuppdragets STEG 7 efterfrågar ("Återanvänd BRF-131:s
 * change classification där möjligt") - ingen ny klassificeringslogik skrivs
 * här.
 *
 * Det enda NYA denna fil bidrar med är `resolveRegisterUnitBased()`: en
 * orkestrering som (1) tar en redan känd, canonical lista av registerenhet-
 * indata (`RegisterUnitInput[]`, se STEG 2 - alltid härledd från
 * `PropertyDesignationLookup`s append-only provenance, ALDRIG gissad) och (2)
 * slår upp och SAMMANFOGAR resultatet från en eller flera registerenheter
 * till EN `PhysicalIdentity` för jämförelse mot den lagrade identiteten -
 * nödvändigt eftersom en BRF kan ha 0..N registerenheter (permanent multi-
 * property-semantik, CLAUDE.md `## Fysisk identitet`, BRF-127).
 */
import { buildPhysicalIdentityFromRegisterenhet } from '../physical-identity-resolver';
import { PropertyChainOutcome } from '../lantmateriet-property-lookup';
import {
  PhysicalIdentity,
  PhysicalIdentityAddress,
} from '../physical-identity-types';
import { REGISTER_UNIT_BASED_SOURCE } from '../physical-identity-verification-mode';

/**
 * STEG 2 — canonical register-unit-indata. Härleds ALLTID från en redan
 * persisterad `PropertyDesignationLookup`-rad (`outcome === 'EXACT_MATCH'`)
 * - aldrig konstruerad/gissad ur en textbeteckning. `lookedUpAt` bevaras för
 * spårbarhet/rapportering (STEG 2: "verification timestamp"), men påverkar
 * ALDRIG klassificeringen - bara vilken KÄLLRAD ett registerenhets-ID kom
 * från när flera lookup-rader finns för samma registerenhet (senaste vinner,
 * se `deriveRegisterUnitInputs()`-motsvarigheten i service-lagret).
 */
export interface RegisterUnitInput {
  registerenhetId: string;
  designation: string | null;
  source: 'PROPERTY_DESIGNATION_LOOKUP';
  lookedUpAt: string;
}

export interface RegisterUnitResolutionResult {
  /**
   * `null` ENDAST när INGEN av de angivna registerenheterna kunde slås upp
   * tekniskt (ett kastat fel) - se `checkError`. En tekniskt lyckad
   * uppslagning som ger NOLL fastigheter (Lantmäteriet svarade, men
   * registerenheten har inga ytor längre) är ETT GILTIGT, verkligt resultat
   * och representeras ALLTID som en `PhysicalIdentity` (aldrig `null`) - det
   * är precis den skillnaden `classifyReverification()` behöver för att
   * kunna skilja SOURCE_UNAVAILABLE (tekniskt fel) från IDENTITY_CONFLICT
   * (frågade, fick ett annat/inget svar).
   */
  fresh: PhysicalIdentity | null;
  checkError: string | null;
}

function dedupeAddressesByObjectId(
  addresses: PhysicalIdentityAddress[],
): PhysicalIdentityAddress[] {
  const seen = new Set<string>();
  const result: PhysicalIdentityAddress[] = [];
  for (const a of addresses) {
    const key = a.objectId ?? `${a.street}|${a.postalCode ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(a);
  }
  return result;
}

/**
 * STEG 3/4/5/6 — kör kedjan (Fastighetsindelning → Byggnad Direkt →
 * Belägenhetsadress som sekundär enrichment, all redan befintlig,
 * OFÖRÄNDRAD logik i `buildPhysicalIdentityFromRegisterenhet()`/
 * `resolveChainCore()`) för VARJE angiven registerenhet och sammanfogar
 * resultatet.
 *
 * Konservativ felhantering (STEG 13 "Errors isolerade" tolkat strikt): om
 * NÅGON av de angivna registerenheterna kastar ett tekniskt fel avbryts HELA
 * sammanfogningen och `checkError` sätts för HELA målet - en delvis
 * sammanfogning (N-1 av N registerenheter) skulle annars kunna få en
 * TRANSIENT teknisk miss på en enda registerenhet att se ut som att just den
 * fastigheten "försvunnit" (IDENTITY_CONFLICT) i stället för det tekniska
 * fel det faktiskt är. Ingen `resolveChain`-anrop görs mer än EN gång per
 * registerenhet - ingen dubblering av externa anrop.
 */
export async function resolveRegisterUnitBased(
  brfId: string,
  inputs: readonly RegisterUnitInput[],
  resolveChain: (
    registerenhetId: string,
    designation: string | null,
  ) => Promise<PropertyChainOutcome>,
  now: () => Date = () => new Date(),
): Promise<RegisterUnitResolutionResult> {
  const subIdentities: PhysicalIdentity[] = [];
  for (const input of inputs) {
    try {
      const sub = await buildPhysicalIdentityFromRegisterenhet(
        brfId,
        input.registerenhetId,
        input.designation,
        resolveChain,
        now,
      );
      subIdentities.push(sub);
    } catch (err) {
      return {
        fresh: null,
        checkError: `Registerenhet ${input.registerenhetId}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      };
    }
  }

  const properties = subIdentities.flatMap((s) => s.properties);
  const buildings = subIdentities.flatMap((s) => s.buildings);
  const addresses = dedupeAddressesByObjectId(
    subIdentities.flatMap((s) => s.addresses),
  );
  const notes = subIdentities.flatMap((s) => s.notes);
  const primaryAddress =
    subIdentities.map((s) => s.primaryAddress).find((a) => a !== null) ?? null;

  // Samtliga registerenheter slogs upp UTAN att kasta - ett äkta,
  // Lantmäteriet-bekräftat svar (även om det är tomt: en registerenhet som
  // en gång hade en fastighetsyta men inte längre har det är ett GILTIGT
  // fynd, aldrig ett tekniskt fel) - status blir därför alltid VERIFIED här.
  // `classifyReverification()` avgör separat om skillnaden mot den lagrade
  // identiteten är ofarlig (ATTRIBUTE_ENRICHMENT) eller kräver granskning
  // (STRUCTURAL_CHANGE/IDENTITY_CONFLICT).
  const fresh: PhysicalIdentity = {
    brfId,
    status: 'VERIFIED',
    primaryAddress,
    properties,
    buildings,
    addresses,
    provenance: {
      addressSource: REGISTER_UNIT_BASED_SOURCE,
      propertySource:
        properties.length > 0
          ? 'Lantmäteriet Fastighetsindelning Direkt'
          : null,
      buildingSource:
        buildings.length > 0 ? 'Lantmäteriet Byggnad Direkt v3' : null,
      resolvedAt: now().toISOString(),
    },
    notes,
    applied: false,
  };

  return { fresh, checkError: null };
}

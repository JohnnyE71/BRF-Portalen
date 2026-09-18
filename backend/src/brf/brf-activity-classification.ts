/**
 * BRF-085 DEL A16/A17: DEN kanoniska, rena aktivitetsklassificeraren för
 * en REDAN LAGRAD `Brf`-rad - `VERIFIED_ACTIVE`/`VERIFIED_INACTIVE`/
 * `UNKNOWN`. INGEN databas-/nätverksåtkomst.
 *
 * VIKTIG UPPTÄCKT UNDER DENNA SPRINT (avgörande för klassificerarens
 * utformning): `BrfCandidate.sourceStatus`/`verifiedAt` visade sig INTE
 * vara en tillförlitlig aktivitets-evidenskälla för en LÄNKAD `Brf`, trots
 * att den redan används så av `promotion-policy-signals.ts`s
 * `deriveActivityStatus()` (BRF-081) inför en PROMOTION-BESLUT. Skälet:
 * fältet skrivs av TVÅ HELT OBEROENDE processer med MOTSATT konvention,
 * och INGET fält registrerar vilken av dem som skrev senast:
 *  1. `applyActivityVerification()` (BRF-078, Bolagsverket): `sourceStatus
 *     = null` betyder AKTIV, en satt sträng är Bolagsverkets RÅA
 *     avregistreringstext (t.ex. "Konkurs").
 *  2. `scb-business-registry-population.provider.ts` (SCB-katalog-
 *     upptäckt): `sourceStatus = SCB:s "Företagsstatus"-fält VERBATIM -
 *     för ett AKTIVT bolag är detta LITERALT strängen "Är verksam" (en
 *     POSITIV markör!), inte en avregistreringsorsak.
 * Konsekvens, empiriskt uppmätt (BRF-085): av 1921 länkade kandidater
 * hade 693 `sourceStatus="Är verksam"` - INTE avregistrerade, bara aldrig
 * kontrollerade av `applyActivityVerification()` efter att SCB-processen
 * skrev sin egen, oöverskrivna statustext. Att naivt tolka "sourceStatus
 * satt" som INACTIVE (samma logik som redan användes för promotion-beslut)
 * hade felaktigt klassat 32,7% av HELA Brf-populationen som INACTIVE.
 *
 * SLUTSATS: `linkedCandidate`-källan är DÄRFÖR MEDVETET INTE använd här -
 * det finns ingen minimal, pålitlig signal i dagens datamodell som
 * urskiljer "Bolagsverket-aktivitetskontroll faktiskt kördes" från "endast
 * identitetskontroll kördes, SCB:s råtext står kvar oanalyserad". Detta är
 * INTE samma, redan kända `verifiedAt`-tvetydighet (BRF-081: "aldrig
 * kontrollerad" vs "FETCH_ERROR") - det är en ANNAN, djupare tvetydighet
 * (VILKEN process skrev fältet, inte NÄR). Se DOKUMENTATION.md/BRF-085 för
 * den fullständiga analysen och en rekommendation om en framtida,
 * dedikerad "senast kontrollerad AV VILKEN process"-markör.
 *
 * Den ENDA källa som ANVÄNDS här: en explicit `BolagsverketOrganisation`-
 * snapshot (BRF-005-eran) - en otvetydig, PER-BRF Bolagsverket-hämtning
 * med sitt EGET `status`-fält, skriven av EN enda, redan känd process.
 */

export type BrfActivityStatus =
  'VERIFIED_ACTIVE' | 'VERIFIED_INACTIVE' | 'UNKNOWN';

export interface BrfActivityClassification {
  status: BrfActivityStatus;
  /** Den råa Bolagsverket-avregistreringstexten, endast satt vid VERIFIED_INACTIVE. */
  rawStatus: string | null;
  evidenceSource: 'BOLAGSVERKET_SNAPSHOT' | 'NONE';
  detail: string;
}

function nonEmpty(v: string | null | undefined): v is string {
  return typeof v === 'string' && v.trim().length > 0;
}

export interface BrfActivitySnapshotEvidence {
  status: string | null;
}

export interface BrfActivityEvidenceInput {
  snapshot: BrfActivitySnapshotEvidence | null;
}

export function classifyBrfActivity(
  input: BrfActivityEvidenceInput,
): BrfActivityClassification {
  if (input.snapshot) {
    if (nonEmpty(input.snapshot.status)) {
      return {
        status: 'VERIFIED_INACTIVE',
        rawStatus: input.snapshot.status,
        evidenceSource: 'BOLAGSVERKET_SNAPSHOT',
        detail: `Bolagsverket-snapshot: avregistrerad - "${input.snapshot.status}".`,
      };
    }
    return {
      status: 'VERIFIED_ACTIVE',
      rawStatus: null,
      evidenceSource: 'BOLAGSVERKET_SNAPSHOT',
      detail:
        'Bolagsverket-snapshot: ingen avregistrering funnen (bästa tillgängliga proxy för aktiv).',
    };
  }

  return {
    status: 'UNKNOWN',
    rawStatus: null,
    evidenceSource: 'NONE',
    detail:
      'Ingen Bolagsverket-snapshot - aktivitetsstatus okänd (se filens header för varför länkad kandidat-data medvetet INTE används).',
  };
}

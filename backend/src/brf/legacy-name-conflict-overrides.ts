/**
 * BRF-084B DEL 3/4/5: en smal, EXPLICIT allowlist av legacy-BRF:er vars
 * NAME_CONFLICT (se `legacy-official-data-refresh-logic.ts`s `compareCandidateNames`-
 * kontroll i `classifyLegacyBrf()`) individuellt granskats och verifierats
 * vara fall A ("gammalt/felaktigt legacy-namn men korrekt org.nr") - INTE en
 * generell uppmjukning av namnkonflikt-skyddet. Samma princip som BRF-072B
 * (se CLAUDE.md, "en smal, dubbelnyckel-verifierad allowlist"): ett verifierat
 * enskilt undantag hanteras HÄR, i en separat, smal lista - `classifyLegacyBrf()`
 * självt förblir OFÖRÄNDRAT och fortsätter att routa VARJE ny, ej granskad
 * namnkonflikt till NEEDS_REVIEW som vanligt.
 *
 * Varje post kräver ett faktiskt utfört Bolagsverket-uppslag (BRF-084B,
 * 2026-09-03 - se DOKUMENTATION.md för den fullständiga analysen per fall)
 * som grund - ALDRIG en gissning baserad enbart på namnet (DEL 3s explicita
 * krav). Beslutsgrund för samtliga fyra: (a) Bolagsverkets svar bekräftar
 * `VERIFIED_BRF` med `rawOrganisationNumber` som EXAKT matchar det
 * efterfrågade org.nr (INGEN identitetskonflikt vid själva uppslaget), (b)
 * adressen är antingen en igenkännbar, legitim förvaltarbox (Riksbyggen/
 * NABO/Bredablick) eller - för org.nr 7572017353 - en direkt matchning
 * mellan gatuadressen ("Dr Forselius gata") och det officiella namnet
 * ("Doktor Forselius"), (c) registreringsdatum (1953-1979) indikerar
 * långvarigt etablerade, legitima juridiska personer.
 */
export interface LegacyNameConflictOverride {
  organisationNumber: string;
  legacyName: string;
  officialName: string;
  reviewedReason: string;
}

export const LEGACY_NAME_CONFLICT_OVERRIDES: readonly LegacyNameConflictOverride[] =
  [
    {
      organisationNumber: '7572017353',
      legacyName: 'Riksbyggen Brf Göteborgshus 23',
      officialName: 'Bostadsrättsföreningen Doktor Forselius',
      reviewedReason:
        'Adressen "Dr Forselius gata 14 C" matchar direkt det officiella namnet "Doktor Forselius" - starkt korroborerande bevis att org.nr pekar rätt. Legacy-namnet var Riksbyggens interna fastighetsnummer, inte föreningens registrerade namn.',
    },
    {
      organisationNumber: '7572017312',
      legacyName: 'Riksbyggen Brf Göteborgshus 27',
      officialName: 'Bostadsrättsförening Ruddalen 1',
      reviewedReason:
        'VERIFIED_BRF, exakt org.nr-match, registrerad sedan 1959. Korrespondensadress är Riksbyggens centrala box (Box 31060, Göteborg) - samma mönster som flera andra, redan korrekt hanterade Riksbyggen-förvaltade föreningar i populationen. Legacy-namnet var ett internt Riksbyggen-nummer.',
    },
    {
      organisationNumber: '7572017387',
      legacyName: 'Riksbyggen Brf Göteborgshus nr 18',
      officialName: 'Bostadsrättsföreningen de Geersgatan',
      reviewedReason:
        'VERIFIED_BRF, exakt org.nr-match, registrerad sedan 1953. Korrespondensadress är förvaltaren NABOs centrala adress ("c/o NABO 17969") - en etablerad, legitim svensk fastighetsförvaltare, inte en oplausibel/påhittad adress. Legacy-namnet var ett internt Riksbyggen-nummer.',
    },
    {
      organisationNumber: '7164095833',
      legacyName: 'Riksbyggens Brf Göteborgshus nr 48',
      officialName: 'Bostadsrättsföreningen Såpbruket',
      reviewedReason:
        'VERIFIED_BRF, exakt org.nr-match, registrerad sedan 1979. Korrespondensadress är förvaltaren Bredablick Förvaltnings centrala adress - en etablerad, legitim svensk fastighetsförvaltare. Legacy-namnet var ett internt Riksbyggen-nummer.',
    },
  ];

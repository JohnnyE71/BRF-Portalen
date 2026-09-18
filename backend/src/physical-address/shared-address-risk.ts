/**
 * BRF-122A — delad-adress-risksignal. Ren logik (inga Prisma-/Nest-
 * beroenden), analog till `address-shape.ts`/`physical-address-resolver.ts`s
 * redan etablerade mönster: en pure-funktion som tar redan hämtad data och
 * fattar ett beslut, aldrig själv nätverks-/databasåtkomst.
 *
 * Bakgrund (BRF-122): en population av 121 BRF:er visade att 19 av dem blev
 * felaktigt VERIFIED mot en DELAD FÖRVALTARADRESS (t.ex. "Gösta Berlings
 * gata 32" - HSB Göteborgs regionkontor, delad av minst 9 olika, orelaterade
 * föreningar) i stället för sin egen fastighet. `classifyAddressShape()`s
 * `MANAGER_CODE_PATTERN` känner bara igen EXPLICITA koder ("Kundnr:",
 * "FE 231") - en vanlig, kodfri gatuadress som råkar delas av flera BRF:er
 * slinker igenom som PHYSICAL_ADDRESS.
 *
 * VIKTIG PRINCIP (uttrycklig projektinstruktion): en delad adress är en
 * RISKSIGNAL, ALDRIG ensam bevisning. Två legitima föreningar kan dela en
 * riktig fysisk adress (t.ex. två separata BRF:er i samma fastighetskomplex).
 * Denna modul FÅR ALDRIG implementera regeln "adress används av >=2 BRF ⇒
 * MANAGER_ADDRESS" - det är för aggressivt och skulle ge falska positiva för
 * legitima fall. Se `assessSharedAddressRisk()` nedan för den faktiska,
 * flerfaktors-bedömningen och `shared-address-risk.spec.ts` för fallet "2
 * legitima BRF:er delar en riktig adress ⇒ NONE, inte HIGH".
 *
 * Ingen förvaltare/adress hårdkodas (`om address == "..."`, `om name
 * contains "HSB"`) - samtliga signaler härleds ur redan lagrad, strukturerad
 * data (managingAgentId, det officiella Municipality-registret, antal
 * delande BRF:er).
 */

export interface AddressSharer {
  /** BRF-id för den ANDRA föreningen (aldrig föreningen själv). */
  brfId: string;
  /** `Brf.managingAgentId` för den andra föreningen, om känd. */
  managingAgentId: string | null;
}

export type SharedAddressRiskLevel = 'NONE' | 'HIGH';

export interface SharedAddressRiskAssessment {
  level: SharedAddressRiskLevel;
  /** Antal ANDRA, distinkta BRF:er som delar exakt denna normaliserade adress. */
  sharedByCount: number;
  /** Läsbar motivering när `level === 'HIGH'`, annars `null`. */
  reason: string | null;
}

/**
 * Port som resolvern (physical-address-resolver.ts) känner - en real
 * implementation (i physical-address.service.ts) slår upp övriga BRF:er med
 * samma normaliserade adress + kommunregistret via Prisma; en Noop-variant
 * håller ALLA befintliga resolver-tester/anropare bakåtkompatibla (samma
 * mönster som `NoopLantmaterietAddressLookup`).
 */
export interface SharedAddressRiskLookup {
  assess(candidate: {
    streetName: string;
    houseNumber: string;
    houseNumberSuffix: string | null;
    postalCode: string;
    postalCity: string;
  }): Promise<SharedAddressRiskAssessment>;
}

export class NoopSharedAddressRiskLookup implements SharedAddressRiskLookup {
  assess(
    _candidate: Parameters<SharedAddressRiskLookup['assess']>[0],
  ): Promise<SharedAddressRiskAssessment> {
    void _candidate;
    return Promise.resolve({ level: 'NONE', sharedByCount: 0, reason: null });
  }
}

export interface SharedAddressRiskInput {
  /** `Brf.managingAgentId` för föreningen som just nu bedöms, om känd. */
  candidateManagingAgentId: string | null;
  /**
   * Sant ENDAST om adressens postort normaliserar till namnet på en ANNAN,
   * officiell svensk kommun (SCB:s kommunregister, `Municipality.
   * normalizedName`) än föreningens EGEN registrerade kommun - ALDRIG en ren
   * textjämförelse mot `Brf.municipality` (Göteborgs många postorter som
   * "Hisings Backa"/"Västra Frölunda" skulle annars ge falska positiva,
   * eftersom de inte är egna kommuner). Ett `false` betyder "ingen signal
   * åt endera hållet" - inte "bekräftat samma kommun".
   */
  postalCityIsDifferentOfficialMunicipality: boolean;
  /** Övriga, distinkta BRF:er (exklusive föreningen själv) med EXAKT samma normaliserade adress. */
  sharers: readonly AddressSharer[];
}

export function assessSharedAddressRisk(
  input: SharedAddressRiskInput,
): SharedAddressRiskAssessment {
  const sharedByCount = input.sharers.length;
  if (sharedByCount === 0) {
    return { level: 'NONE', sharedByCount, reason: null };
  }

  const sameAgentCount = input.candidateManagingAgentId
    ? input.sharers.filter(
        (s) => s.managingAgentId === input.candidateManagingAgentId,
      ).length
    : 0;
  if (sameAgentCount >= 1) {
    return {
      level: 'HIGH',
      sharedByCount,
      reason: `Adressen delas av ${sharedByCount} annan/andra förening(ar), varav minst en har SAMMA registrerade förvaltare - stark signal för en delad förvaltaradress, inte föreningens egen fastighet.`,
    };
  }

  // Tre eller fler ORELATERADE (ingen delad förvaltare kunde bekräftas)
  // föreningar på samma adress är, empiriskt (BRF-122), i praktiken alltid
  // en förvaltares kontorsadress - en enskild förenings egen fastighet delas
  // normalt inte av så många skilda juridiska entiteter.
  if (sharedByCount >= 3) {
    return {
      level: 'HIGH',
      sharedByCount,
      reason: `Adressen delas av ${sharedByCount} andra, till synes orelaterade föreningar - för många för att sannolikt vara en enskild förenings egen fastighet.`,
    };
  }

  // En delad adress (1-2 andra föreningar) vars postort dessutom pekar på en
  // HELT ANNAN, officiell kommun än föreningens egen är en stark, sammansatt
  // signal (BRF-122: tre Askersund-föreningar → en Örebro-adress).
  if (input.postalCityIsDifferentOfficialMunicipality) {
    return {
      level: 'HIGH',
      sharedByCount,
      reason: `Adressens postort motsvarar en annan, officiell kommun än föreningens egen registrerade kommun, och adressen delas dessutom av minst en annan förening.`,
    };
  }

  // Delad adress (1-2 andra), samma kommun, ingen bekräftad gemensam
  // förvaltare - otillräcklig evidens för att kalla detta en förvaltaradress.
  // Detta är AVSIKTLIGT NONE (safe: en legitim delad fysisk adress mellan få
  // föreningar i samma kommun ska inte blockeras här) - eventuell kvarvarande
  // risk (t.ex. att båda ändå matchar SAMMA Lantmäteriet-fastighet) fångas
  // i stället av post-resolution-kollisionsskyddet (se `property-collision.ts`).
  return { level: 'NONE', sharedByCount, reason: null };
}

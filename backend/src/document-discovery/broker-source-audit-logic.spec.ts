import {
  classifyCollectiveStatus,
  classifyDocumentOpportunity,
  classifyFeeStatus,
  classifyListingState,
  classifySupplier,
  classifyTechnology,
  classifyTemporalComparison,
  computeIdentityConfidence,
  deduplicateDocumentFindings,
  extractExplicitSpeed,
  validateEvidenceProvenance,
} from './broker-source-audit-logic';

describe('broker-source-audit-logic (BRF-098)', () => {
  describe('computeIdentityConfidence - DEL 14/62', () => {
    it('BRF identity HIGH: organisationsnummer matchar', () => {
      expect(
        computeIdentityConfidence({
          organisationNumberMatch: true,
          exactBrfNameMatch: false,
          addressMatch: false,
          municipalityMatch: false,
          organisationNumberConflict: false,
        }),
      ).toBe('IDENTITY_HIGH');
    });

    it('BRF identity HIGH: exakt namn + adress matchar (utan org.nr på sidan)', () => {
      expect(
        computeIdentityConfidence({
          organisationNumberMatch: false,
          exactBrfNameMatch: true,
          addressMatch: true,
          municipalityMatch: false,
          organisationNumberConflict: false,
        }),
      ).toBe('IDENTITY_HIGH');
    });

    it('BRF identity LOW: endast kommun matchar', () => {
      expect(
        computeIdentityConfidence({
          organisationNumberMatch: false,
          exactBrfNameMatch: false,
          addressMatch: false,
          municipalityMatch: true,
          organisationNumberConflict: false,
        }),
      ).toBe('IDENTITY_LOW');
    });

    it('regression (live BRF-098-fynd, Västra Gunnesgärde 1): endast adress ELLER endast namn (inte båda) -> MEDIUM, INTE HIGH', () => {
      expect(
        computeIdentityConfidence({
          organisationNumberMatch: false,
          exactBrfNameMatch: false,
          addressMatch: true,
          municipalityMatch: true,
          organisationNumberConflict: false,
        }),
      ).toBe('IDENTITY_MEDIUM');
    });

    it('IDENTITY_CONFLICT tar alltid företräde, även om andra signaler matchar', () => {
      expect(
        computeIdentityConfidence({
          organisationNumberMatch: false,
          exactBrfNameMatch: true,
          addressMatch: true,
          municipalityMatch: true,
          organisationNumberConflict: true,
        }),
      ).toBe('IDENTITY_CONFLICT');
    });
  });

  describe('classifySupplier - DEL 23/62', () => {
    it('extraherar ett explicit angivet, KÄNT leverantörsnamn', () => {
      const result = classifySupplier('Bahnhof');
      expect(result.supplier).toBe('Bahnhof');
      expect(result.isKnownSupplier).toBe(true);
    });

    it('gissar ALDRIG leverantör - ett tekniknamn ("fiber") klassificeras inte som en känd leverantör', () => {
      const result = classifySupplier('fiber');
      expect(result.isKnownSupplier).toBe(false);
    });

    it('ett okänt, men explicit angivet namn accepteras ändå som supplier (audit-data), bara flaggat isKnownSupplier=false', () => {
      const result = classifySupplier('Lokala Stadsnätet AB');
      expect(result.supplier).toBe('Lokala Stadsnätet AB');
      expect(result.isKnownSupplier).toBe(false);
    });
  });

  describe('classifyTechnology - DEL 24/62', () => {
    it('FIBER klassificeras endast vid explicit "fiber"-evidens', () => {
      expect(classifyTechnology('fiber installerat i fastigheten')).toBe(
        'FIBER',
      );
    });
    it('UNKNOWN speed/teknik ger UNKNOWN, aldrig en gissning', () => {
      expect(classifyTechnology(null)).toBe('UNKNOWN');
      expect(classifyTechnology(undefined)).toBe('UNKNOWN');
    });
    it('skiljer teknik från leverantör - "Tele2 fiber" klassificerar teknik som FIBER, inte leverantören', () => {
      expect(classifyTechnology('Tele2 fiber 250/250')).toBe('FIBER');
    });
  });

  describe('classifyCollectiveStatus - DEL 25/62', () => {
    it('kollektivt avtal: "ingår i avgiften"', () => {
      expect(
        classifyCollectiveStatus({
          statedIncludedInFee: true,
          statedIndividualContract: false,
          statedOptional: false,
        }),
      ).toBe('COLLECTIVE');
    });
    it('individuellt avtal: "boende tecknar eget abonnemang"', () => {
      expect(
        classifyCollectiveStatus({
          statedIncludedInFee: false,
          statedIndividualContract: true,
          statedOptional: false,
        }),
      ).toBe('INDIVIDUAL');
    });
    it('"fiber finns i fastigheten" utan vidare precisering -> UNKNOWN', () => {
      expect(
        classifyCollectiveStatus({
          statedIncludedInFee: false,
          statedIndividualContract: false,
          statedOptional: false,
        }),
      ).toBe('UNKNOWN');
    });
  });

  describe('classifyFeeStatus - DEL 26', () => {
    it('INCLUDED_IN_MONTHLY_FEE', () => {
      expect(
        classifyFeeStatus({
          includedInFee: true,
          mandatorySurchargeAmountSek: null,
          optionalCost: false,
        }),
      ).toBe('INCLUDED_IN_MONTHLY_FEE');
    });
    it('MANDATORY_SURCHARGE: "obligatoriskt tillägg 229 kr/mån" blandas inte ihop med ordinarie avgift', () => {
      expect(
        classifyFeeStatus({
          includedInFee: false,
          mandatorySurchargeAmountSek: 229,
          optionalCost: false,
        }),
      ).toBe('MANDATORY_SURCHARGE');
    });
  });

  describe('extractExplicitSpeed - DEL 27/62', () => {
    it('speed 100/100', () => {
      expect(extractExplicitSpeed('Bredband 100/100 Mbit/s')).toEqual({
        down: 100,
        up: 100,
      });
    });
    it('speed 1000/1000', () => {
      expect(extractExplicitSpeed('1000/1000 Mbit/s fiber')).toEqual({
        down: 1000,
        up: 1000,
      });
    });
    it('unknown speed: ingen "X/Y"-text -> null/null, gissar aldrig från leverantör', () => {
      expect(extractExplicitSpeed('Tele2 fiber, hög hastighet')).toEqual({
        down: null,
        up: null,
      });
      expect(extractExplicitSpeed(null)).toEqual({ down: null, up: null });
    });
  });

  describe('classifyListingState - DEL 12/62', () => {
    it('historical vs active: en explicit "såld"-markering -> HISTORICAL_LISTING', () => {
      expect(
        classifyListingState({
          statedActive: false,
          statedSoldOrHistorical: true,
        }),
      ).toBe('HISTORICAL_LISTING');
    });
    it('en explicit "till salu"-markering -> ACTIVE_LISTING', () => {
      expect(
        classifyListingState({
          statedActive: true,
          statedSoldOrHistorical: false,
        }),
      ).toBe('ACTIVE_LISTING');
    });
    it('listing date utan känd status -> UNKNOWN_LISTING_STATE, aldrig gissat till aktiv', () => {
      expect(
        classifyListingState({
          statedActive: false,
          statedSoldOrHistorical: false,
        }),
      ).toBe('UNKNOWN_LISTING_STATE');
    });
  });

  describe('classifyTemporalComparison - DEL 13/35/62', () => {
    it('temporal supplier change: Tele2(2023) -> Bahnhof(2026), båda IDENTITY_HIGH, olika dagar -> POSSIBLE_TEMPORAL_CHANGE, ALDRIG en direkt konflikt', () => {
      const result = classifyTemporalComparison(
        {
          value: 'Tele2',
          observedAt: new Date('2023-05-01'),
          identityConfidence: 'IDENTITY_HIGH',
        },
        {
          value: 'Bahnhof',
          observedAt: new Date('2026-01-01'),
          identityConfidence: 'IDENTITY_HIGH',
        },
      );
      expect(result).toBe('POSSIBLE_TEMPORAL_CHANGE');
    });
    it('same-time conflict: två olika värden, SAMMA dag, båda HIGH identity', () => {
      const result = classifyTemporalComparison(
        {
          value: 'Tele2',
          observedAt: new Date('2026-01-01T08:00:00Z'),
          identityConfidence: 'IDENTITY_HIGH',
        },
        {
          value: 'Telia',
          observedAt: new Date('2026-01-01T20:00:00Z'),
          identityConfidence: 'IDENTITY_HIGH',
        },
      );
      expect(result).toBe('SAME_TIME_CONFLICT');
    });
    it('identisk värde -> NO_CONFLICT oavsett tidpunkt', () => {
      const result = classifyTemporalComparison(
        {
          value: 'Tele2',
          observedAt: null,
          identityConfidence: 'IDENTITY_HIGH',
        },
        {
          value: 'Tele2',
          observedAt: new Date(),
          identityConfidence: 'IDENTITY_MEDIUM',
        },
      );
      expect(result).toBe('NO_CONFLICT');
    });
    it('okänd tidpunkt på ena sidan -> SOURCE_AMBIGUITY, inte en gissad konflikt', () => {
      const result = classifyTemporalComparison(
        {
          value: 'Tele2',
          observedAt: null,
          identityConfidence: 'IDENTITY_HIGH',
        },
        {
          value: 'Bahnhof',
          observedAt: new Date('2026-01-01'),
          identityConfidence: 'IDENTITY_HIGH',
        },
      );
      expect(result).toBe('SOURCE_AMBIGUITY');
    });
    it('LOW/CONFLICT-identitet på endera sidan -> IDENTITY_AMBIGUITY (kan vara fel BRF, inte en riktig temporal fråga)', () => {
      const result = classifyTemporalComparison(
        {
          value: 'Tele2',
          observedAt: new Date('2023-01-01'),
          identityConfidence: 'IDENTITY_LOW',
        },
        {
          value: 'Bahnhof',
          observedAt: new Date('2026-01-01'),
          identityConfidence: 'IDENTITY_HIGH',
        },
      );
      expect(result).toBe('IDENTITY_AMBIGUITY');
    });
  });

  describe('classifyDocumentOpportunity - DEL 18/20/62 (återanvänder BRF-097s policy, omimplementerar den inte)', () => {
    const base = {
      currentYear: 2026,
      identityConfidence: 'IDENTITY_HIGH' as const,
      alreadyImportedFileHashMatch: false,
      existingCandidateUrlMatch: false,
    };
    it('fiscal year vs listing year: ett aktuellt fiscalYear ger NEW_DOCUMENT_OPPORTUNITY', () => {
      expect(classifyDocumentOpportunity({ ...base, fiscalYear: 2024 })).toBe(
        'NEW_DOCUMENT_OPPORTUNITY',
      );
    });
    it('TOO_OLD via BRF-097-policyn (2026 - 6 = 2020, 2019 är för gammalt)', () => {
      expect(classifyDocumentOpportunity({ ...base, fiscalYear: 2019 })).toBe(
        'TOO_OLD',
      );
    });
    it('UNKNOWN_YEAR förblir UNKNOWN_YEAR, klassas aldrig TOO_OLD', () => {
      expect(classifyDocumentOpportunity({ ...base, fiscalYear: null })).toBe(
        'UNKNOWN_YEAR',
      );
    });
    it('duplicate document: redan importerad (filhash-match) tar företräde före allt annat', () => {
      expect(
        classifyDocumentOpportunity({
          ...base,
          fiscalYear: 2024,
          alreadyImportedFileHashMatch: true,
        }),
      ).toBe('ALREADY_IMPORTED');
    });
    it('IDENTITY_LOW/CONFLICT ger IDENTITY_UNCERTAIN, oavsett hur bra fiscalYear ser ut', () => {
      expect(
        classifyDocumentOpportunity({
          ...base,
          fiscalYear: 2025,
          identityConfidence: 'IDENTITY_LOW',
        }),
      ).toBe('IDENTITY_UNCERTAIN');
    });
  });

  describe('deduplicateDocumentFindings - DEL 36/62 (multiple listings, samma PDF)', () => {
    it('flera listings som länkar SAMMA dokument räknas endast en gång', () => {
      const findings = [
        { documentKey: 'hash-abc', listingUrl: 'url1' },
        { documentKey: 'hash-abc', listingUrl: 'url2' },
        { documentKey: 'hash-abc', listingUrl: 'url3' },
        { documentKey: 'hash-xyz', listingUrl: 'url4' },
      ];
      const result = deduplicateDocumentFindings(findings);
      expect(result).toHaveLength(2);
      expect(result.map((r) => r.documentKey).sort()).toEqual([
        'hash-abc',
        'hash-xyz',
      ]);
    });
  });

  describe('validateEvidenceProvenance - DEL 38/62', () => {
    it('fullständig provenance -> inga saknade fält', () => {
      expect(
        validateEvidenceProvenance({
          sourceName: 'Svensk Fastighetsförmedling',
          sourceUrl: 'https://www.svenskfast.se/...',
          retrievedAt: new Date(),
        }),
      ).toEqual([]);
    });
    it('saknad sourceUrl flaggas explicit', () => {
      expect(
        validateEvidenceProvenance({
          sourceName: 'Bjurfors',
          retrievedAt: new Date(),
        }),
      ).toEqual(['sourceUrl']);
    });
  });
});

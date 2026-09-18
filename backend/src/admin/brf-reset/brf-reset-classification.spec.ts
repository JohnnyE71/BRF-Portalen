import * as fs from 'node:fs';
import * as path from 'node:path';

import {
  BRF_FIELD_POLICIES,
  buildBrfResetUpdateData,
  fieldsResetByResetData,
  fieldsRetainedByResetData,
  unknownClassificationFields,
} from './brf-baseline-identity';
import {
  modelsToDelete,
  protectedModels,
  RESET_DEPENDENCY_MAP,
  unknownOwnershipModels,
} from './brf-reset-ownership';
import {
  confirmationMatches,
  expectedDeleteConfirmation,
} from './brf-reset.service';

/**
 * BRF-104 - rena, databasfria tester av klassificeringen och
 * confirmation-logiken. Ingen databas, inget nätverk.
 *
 * Dessa tester är avsiktligt strikta mot SCHEMAT: om någon lägger till ett
 * fält på Brf eller en modell i dependency-mappen utan att klassificera
 * den, ska testsviten gå sönder - inte tyst behandla den som "rör inte".
 */
/**
 * Läser prisma/schema.prisma direkt i stället för Prismas genererade DMMF.
 * Schemat ÄR facit enligt sprintuppdraget, och en textläsning är oberoende
 * av vilka interna runtime-API:er Prisma-versionen råkar exponera.
 */
function readSchema(): string {
  return fs.readFileSync(
    path.resolve(__dirname, '..', '..', '..', 'prisma', 'schema.prisma'),
    'utf8',
  );
}

/** Alla modellnamn i schemat, i camelCase (som på PrismaClient). */
function schemaModelNames(schema: string): Set<string> {
  const names = new Set<string>();
  for (const match of schema.matchAll(/^model\s+(\w+)\s*\{/gm)) {
    const name = match[1];
    names.add(name.charAt(0).toLowerCase() + name.slice(1));
  }
  return names;
}

/**
 * Skalära fält (inklusive FK-kolumner) på en modell. Relationsfält -
 * alltså de vars typ är ett annat modellnamn - hoppas över: de är listor
 * eller objekt som inte kan nollställas, och deras rader hanteras av
 * dependency-mappen i stället.
 */
function scalarFieldsOf(schema: string, model: string): string[] {
  const block = new RegExp(
    '^model ' + model + ' \\{([\\s\\S]*?)^\\}',
    'm',
  ).exec(schema);
  if (!block) throw new Error(`Hittade inte model ${model} i schemat.`);

  const modelNames = new Set(
    [...schema.matchAll(/^model\s+(\w+)\s*\{/gm)].map((m) => m[1]),
  );

  const fields: string[] = [];
  for (const rawLine of block[1].split('\n')) {
    const line = rawLine.trim();
    if (!line || line.startsWith('//') || line.startsWith('@@')) continue;
    const parts = line.split(/\s+/);
    if (parts.length < 2) continue;
    const [name, type] = parts;
    const baseType = type.replace(/[?[\]]/g, '');
    if (modelNames.has(baseType)) continue;
    fields.push(name);
  }
  return fields;
}

describe('BRF-104: klassificering och confirmation (ren logik)', () => {
  describe('Baseline identity täcker HELA Brf-modellen', () => {
    it('varje skalärt Brf-fält i Prisma-schemat har en explicit policy', () => {
      const scalarFields = scalarFieldsOf(readSchema(), 'Brf').sort();
      const classified = BRF_FIELD_POLICIES.map((p) => p.field).sort();

      // Går detta sönder har någon lagt till ett fält på Brf utan att
      // klassificera det. Det ska stoppa sviten, inte tyst ignoreras.
      expect(classified).toEqual(scalarFields);
    });

    it('inget Brf-fält är oklassificerat (UNKNOWN)', () => {
      expect(unknownClassificationFields()).toEqual([]);
    });

    it('CORE_IDENTITY och OPERATIONAL nollas aldrig', () => {
      const wronglyReset = BRF_FIELD_POLICIES.filter(
        (f) =>
          f.resetToNull &&
          (f.classification === 'CORE_IDENTITY' ||
            f.classification === 'OPERATIONAL'),
      );
      expect(wronglyReset).toEqual([]);
    });

    it('ett fält nollas ALDRIG om det inte går att upptäcka på nytt', () => {
      // Uppdragets egen definition: endast fält som kan hämtas igen vid
      // fresh import/Deep Check får nollställas. Excel-importerade fält
      // (buildYear, email m.fl.) har ingen sådan väg tillbaka.
      const unrecoverableButReset = BRF_FIELD_POLICIES.filter(
        (f) => f.resetToNull && !f.recoverable,
      );
      expect(unrecoverableButReset).toEqual([]);
    });

    it('de fyra identitetsbärande fälten behålls', () => {
      const retained = fieldsRetainedByResetData().map((f) => f.field);
      for (const field of [
        'id',
        'organisationNumber',
        'name',
        'municipality',
        'county',
      ]) {
        expect(retained).toContain(field);
      }
    });

    it('update-payloaden byggs av policyn och nollar exakt de utpekade fälten', () => {
      const data = buildBrfResetUpdateData();
      const expected = fieldsResetByResetData()
        .map((f) => f.field)
        .sort();

      expect(Object.keys(data).sort()).toEqual(expected);
      expect(Object.values(data).every((v) => v === null)).toBe(true);
      expect(data).not.toHaveProperty('id');
      expect(data).not.toHaveProperty('organisationNumber');
      expect(data).not.toHaveProperty('name');
      expect(data).not.toHaveProperty('municipality');
    });
  });

  describe('Dependency map', () => {
    it('ingen modell har oklarat ägarskap (UNKNOWN)', () => {
      expect(unknownOwnershipModels()).toEqual([]);
    });

    it('varje modellnamn i mappen finns faktiskt i Prisma-schemat', () => {
      const schemaModels = schemaModelNames(readSchema());
      const missing = RESET_DEPENDENCY_MAP.filter(
        (m) => !schemaModels.has(m.model),
      ).map((m) => m.model);

      expect(missing).toEqual([]);
    });

    it('varje modell förekommer exakt en gång', () => {
      const names = RESET_DEPENDENCY_MAP.map((m) => m.model);
      expect(new Set(names).size).toBe(names.length);
    });

    it('SHARED_GLOBAL och BRF_LINKED raderas aldrig', () => {
      const deletable = new Set(
        modelsToDelete('DELETE_BRF').map((m) => m.model),
      );
      const protectedButDeletable = protectedModels().filter((m) =>
        deletable.has(m.model),
      );
      expect(protectedButDeletable).toEqual([]);
    });

    it('Supplier, ManagingAgent, Municipality och sökcachen är skyddade', () => {
      const protectedNames = protectedModels().map((m) => m.model);
      for (const model of [
        'supplier',
        'supplierAlias',
        'managingAgent',
        'municipality',
        'searchExecutionCache',
        'brokerMunicipalityInventory',
        'brfCandidate',
      ]) {
        expect(protectedNames).toContain(model);
      }
    });

    it('BrfCandidate raderas aldrig - endast dess länk får påverkas', () => {
      const candidate = RESET_DEPENDENCY_MAP.find(
        (m) => m.model === 'brfCandidate',
      );
      expect(candidate?.ownership).toBe('BRF_LINKED');
      expect(candidate?.phase).toBe('NEVER');
    });

    it('raderingsordningen sätter RESTRICT-barn före sin förälder', () => {
      const order = modelsToDelete('RESET_DATA').map((m) => m.model);
      const indexOf = (m: string) => order.indexOf(m);

      // extracted_finding_apply -> brf_field_evidence (RESTRICT)
      expect(indexOf('extractedFindingApply')).toBeLessThan(
        indexOf('brfFieldEvidence'),
      );
      // ...-> source_reference (RESTRICT), alla sex vägarna
      for (const child of [
        'extractedFinding',
        'boardMember',
        'brfContact',
        'brfFieldEvidence',
        'externalSourceFinding',
        'agreementFieldEvidence',
        'agreementServiceFieldEvidence',
        'priceCalculationBasis',
      ]) {
        expect(indexOf(child)).toBeLessThan(indexOf('sourceReference'));
      }
      // source_reference -> source (CASCADE, men ordningen ska ändå hålla)
      expect(indexOf('sourceReference')).toBeLessThan(indexOf('source'));
      // document_text -> document
      expect(indexOf('documentText')).toBeLessThan(indexOf('document'));
      // agreement_service -> agreement
      expect(indexOf('agreementService')).toBeLessThan(indexOf('agreement'));
    });

    it('RESET_DATA och DELETE_BRF raderar samma modellmängd (Brf-raden tillkommer separat)', () => {
      expect(modelsToDelete('RESET_DATA').map((m) => m.model)).toEqual(
        modelsToDelete('DELETE_BRF').map((m) => m.model),
      );
    });
  });

  describe('Confirmation (krav C och S)', () => {
    it('godtar org.nr med och utan bindestreck', () => {
      expect(confirmationMatches('769621-1437', '769621-1437')).toBe(true);
      expect(confirmationMatches('7696211437', '769621-1437')).toBe(true);
      expect(confirmationMatches('  769621-1437  ', '7696211437')).toBe(true);
    });

    it('avvisar tomt, saknat eller felaktigt värde', () => {
      expect(confirmationMatches(undefined, '769621-1437')).toBe(false);
      expect(confirmationMatches('', '769621-1437')).toBe(false);
      expect(confirmationMatches('   ', '769621-1437')).toBe(false);
      expect(confirmationMatches('769621-1438', '769621-1437')).toBe(false);
      expect(confirmationMatches('JA', '769621-1437')).toBe(false);
    });

    it('avvisar ett org.nr som bara är ett prefix av det rätta', () => {
      expect(confirmationMatches('769621', '769621-1437')).toBe(false);
    });

    it('DELETE_BRF kräver den starkare RADERA-frasen', () => {
      const expected = expectedDeleteConfirmation('769621-1437');
      expect(expected).toBe('RADERA 769621-1437');

      // Enbart org.nr räcker INTE för DELETE_BRF.
      expect(confirmationMatches('769621-1437', expected)).toBe(false);
      expect(confirmationMatches('RADERA 769621-1437', expected)).toBe(true);
      expect(confirmationMatches('radera 7696211437', expected)).toBe(true);
    });
  });

  describe('Krav T: inga breda raderingsmönster i produktionskoden', () => {
    it('reset-tjänsten innehåller varken TRUNCATE eller ostrukturerad DELETE', () => {
      const files = ['brf-reset.service.ts', 'brf-reset-plan.service.ts'].map(
        (f) => fs.readFileSync(path.join(__dirname, f), 'utf8'),
      );

      for (const code of files) {
        const withoutComments = code
          .replace(/\/\*[\s\S]*?\*\//g, '')
          .replace(/(^|[^:])\/\/.*$/gm, '$1');

        expect(withoutComments).not.toMatch(/TRUNCATE/i);
        expect(withoutComments).not.toMatch(/\$executeRaw/);
        expect(withoutComments).not.toMatch(/deleteMany\(\s*\)/);
        // Ingen radering får scopas på annat än id/relation till brfId.
        expect(withoutComments).not.toMatch(/where:\s*\{\s*municipality/);
        expect(withoutComments).not.toMatch(
          /organisationNumber:\s*\{\s*contains/,
        );
        expect(withoutComments).not.toMatch(/name:\s*\{\s*contains/);
      }
    });
  });
});

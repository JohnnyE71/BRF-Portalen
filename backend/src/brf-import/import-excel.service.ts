import * as path from 'path';
import type { PrismaClient } from '../../generated/prisma/client';
import { readBrfExcelRows } from './excel-reader';
import {
  validateOrgNumber,
  parseWebsite,
  parseEmail,
  parseBuildYear,
  parseRenovationYear,
  cellToString,
} from './parsers';
import {
  normalizeManagingAgentFromCoAddress,
  CANONICAL_MANAGING_AGENTS,
} from './managing-agent-normalizer';
import type { ImportReport, ImportRowResult, RowFlag } from './types';

const COL = {
  kommunId: 'KommunID',
  typ: 'TYP',
  orgNr: 'Organisationsnr',
  name: 'Företag',
  buildYear: 'Byggnadsår',
  renovationYear: 'Renoveradår',
  buildingType: 'Hustyp',
  apartments: 'Lgh',
  website: 'Bolagets Hemsida',
  email: 'Bolagets Epostadress',
  registeredAt: 'Bolagets registreringsdatum',
  coAddress: 'Bolagets co address',
  street: 'Bolagets gatuaddress',
  postalCode: 'Bolagets postnummer',
  postalCity: 'Bolagets postaddress',
  county: 'Län',
  municipality: 'Kommun',
} as const;

const APARTMENT_COUNT_OUTLIER_THRESHOLD = 1000;

const cellStr = cellToString;

function titleCaseCity(s: string): string {
  return s
    .toLowerCase()
    .split(' ')
    .map((w) => (w.length > 0 ? w.charAt(0).toUpperCase() + w.slice(1) : w))
    .join(' ');
}

function parseRegisteredAt(raw: unknown): Date | null {
  if (raw instanceof Date) return raw;
  const s = cellStr(raw);
  if (!s) return null;
  const parsed = new Date(s);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

export interface RunImportOptions {
  filePath: string;
  dryRun: boolean;
}

export async function runBrfImport(
  prisma: PrismaClient,
  options: RunImportOptions,
): Promise<ImportReport> {
  const startedAt = new Date().toISOString();
  const excelRows = await readBrfExcelRows(options.filePath);

  // Läs read-only cross-valideringssignal: KommunID -> Kommun ska vara 1:1.
  const kommunIdToName = new Map<string, Set<string>>();
  for (const row of excelRows) {
    const kommunId = cellStr(row.values[COL.kommunId]);
    const kommun = cellStr(row.values[COL.municipality]);
    if (kommunId && kommun) {
      if (!kommunIdToName.has(kommunId))
        kommunIdToName.set(kommunId, new Set());
      kommunIdToName.get(kommunId)!.add(kommun);
    }
  }

  if (!options.dryRun) {
    for (const name of CANONICAL_MANAGING_AGENTS) {
      await prisma.managingAgent.upsert({
        where: { name },
        create: { name },
        update: {},
      });
    }
  }

  // Kanonisk nyckel för att undvika att t.ex. "Primär Fastighetsförvaltning"
  // och "Primär Fastighetsförvaltning AB" blir två olika ManagingAgent-rader.
  // Detta är EXAKT normalisering av juridisk bolagsform (inte fuzzy-matchning
  // av namn - den typen av gissning är medvetet undviken, se CLAUDE.md §11/BRF-002 §2).
  function canonicalAgentKey(name: string): string {
    return name
      .toLowerCase()
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/\s+(ab|hb|kb)$/, '');
  }

  // key = kanonisk nyckel -> {id, name}. Förladdad med alla existerande
  // ManagingAgent-rader (viktigt för idempotens över flera körningar). Detta
  // är en läsning och görs även i dry-run (bryter inte mot "inga
  // databasändringar" - inget skrivs).
  const managingAgentByKey = new Map<string, { id: string; name: string }>();
  const existingAgents = await prisma.managingAgent.findMany();
  for (const agent of existingAgents) {
    managingAgentByKey.set(canonicalAgentKey(agent.name), {
      id: agent.id,
      name: agent.name,
    });
  }

  async function resolveManagingAgentId(name: string): Promise<string | null> {
    const key = canonicalAgentKey(name);
    const cached = managingAgentByKey.get(key);
    if (cached) return cached.id;

    if (options.dryRun) {
      // I dry-run vet vi inte det riktiga id:t (skapas inte), men returnera en
      // platshållare så rapporten kan visa att en koppling SKULLE göras, och
      // återanvänd den för resten av körningen om samma nyckel dyker upp igen.
      const placeholder = { id: `(dry-run:${name})`, name };
      managingAgentByKey.set(key, placeholder);
      return placeholder.id;
    }

    const agent = await prisma.managingAgent.upsert({
      where: { name },
      create: { name },
      update: {},
    });
    managingAgentByKey.set(key, { id: agent.id, name: agent.name });
    return agent.id;
  }

  // Ett Source-objekt för denna körning skapas lat (bara om minst en rad faktiskt skapas).
  let runSourceId: string | null = null;
  async function getOrCreateRunSource(): Promise<string> {
    if (runSourceId) return runSourceId;
    const source = await prisma.source.create({
      data: {
        type: 'EXCEL_IMPORT',
        description: 'Grundregister BRF-import',
        url: options.filePath,
        capturedAt: new Date(),
      },
    });
    runSourceId = source.id;
    return runSourceId;
  }

  const rows: ImportRowResult[] = [];

  for (const excelRow of excelRows) {
    const flags: RowFlag[] = [];
    const rawOrgNr = excelRow.values[COL.orgNr];
    const name = cellStr(excelRow.values[COL.name]);
    const orgValidation = validateOrgNumber(rawOrgNr);

    if (!orgValidation.normalized) {
      rows.push({
        rowNumber: excelRow.rowNumber,
        organisationNumber: null,
        name,
        status: 'ERROR',
        flags: [
          {
            code: 'ORG_NUMBER_INVALID_FORMAT',
            message: `Kunde inte tolka organisationsnummer ur cellvärdet.`,
            rawValue: cellStr(rawOrgNr),
          },
        ],
        error: 'Ogiltigt/oparsbart organisationsnummer - raden hoppas över.',
      });
      continue;
    }
    if (!orgValidation.validFormat) {
      flags.push({
        code: 'ORG_NUMBER_INVALID_FORMAT',
        message: 'Normaliserat värde matchar inte XXXXXX-XXXX.',
      });
    }
    if (!orgValidation.validLuhn) {
      flags.push({
        code: 'ORG_NUMBER_INVALID_LUHN',
        message: 'Organisationsnumret klarar inte Luhn-kontrollen.',
      });
    }

    const organisationNumber = orgValidation.normalized;

    const existing = await prisma.brf.findUnique({
      where: { organisationNumber },
    });
    if (existing) {
      rows.push({
        rowNumber: excelRow.rowNumber,
        organisationNumber,
        name,
        status: 'MATCHED_EXISTING',
        flags: [],
      });
      continue;
    }

    if (!name) {
      rows.push({
        rowNumber: excelRow.rowNumber,
        organisationNumber,
        name: null,
        status: 'ERROR',
        flags,
        error: 'Saknar BRF-namn (Företag) - raden hoppas över.',
      });
      continue;
    }

    // KommunID <-> Kommun konsistenskontroll (read-only signal, importeras inte).
    const kommunId = cellStr(excelRow.values[COL.kommunId]);
    const kommun = cellStr(excelRow.values[COL.municipality]);
    if (kommunId && kommun && (kommunIdToName.get(kommunId)?.size ?? 0) > 1) {
      flags.push({
        code: 'KOMMUN_ID_MISMATCH',
        message: `KommunID ${kommunId} kopplas till flera olika kommunnamn i underlaget: ${Array.from(kommunIdToName.get(kommunId)!).join(', ')}`,
      });
    }

    const buildYear = parseBuildYear(excelRow.values[COL.buildYear]);
    if (buildYear.status === 'NORMALIZED') {
      flags.push({
        code: 'BUILD_YEAR_NORMALIZED',
        message: `Byggnadsår normaliserat till ${buildYear.value}.`,
        rawValue: buildYear.rawValue,
      });
    } else if (buildYear.status === 'REVIEW') {
      flags.push({
        code: 'BUILD_YEAR_REVIEW',
        message: `Byggnadsår oklart, tidigaste år (${buildYear.value ?? 'okänt'}) använt provisoriskt.`,
        rawValue: buildYear.rawValue,
      });
    }

    const renovationYear = parseRenovationYear(
      excelRow.values[COL.renovationYear],
    );
    if (renovationYear.status === 'NORMALIZED') {
      flags.push({
        code: 'RENOVATION_YEAR_NORMALIZED',
        message: `Renoveringsår normaliserat till ${renovationYear.value}.`,
        rawValue: renovationYear.rawValue,
      });
    } else if (renovationYear.status === 'REVIEW') {
      flags.push({
        code: 'RENOVATION_YEAR_REVIEW',
        message: 'Renoveringsår kunde inte tolkas otvetydigt - lämnat tomt.',
        rawValue: renovationYear.rawValue,
      });
    }

    const apartmentCountRaw = excelRow.values[COL.apartments];
    const apartmentCount =
      apartmentCountRaw === null || apartmentCountRaw === undefined
        ? null
        : Number(apartmentCountRaw);
    if (
      apartmentCount !== null &&
      apartmentCount > APARTMENT_COUNT_OUTLIER_THRESHOLD
    ) {
      flags.push({
        code: 'APARTMENT_COUNT_OUTLIER',
        message: `Ovanligt högt lägenhetsantal (${apartmentCount}) - verifiera manuellt.`,
        rawValue: String(apartmentCountRaw),
      });
    }

    const rawPostalCity = cellStr(excelRow.values[COL.postalCity]);
    let postalCity: string | null = rawPostalCity;
    if (rawPostalCity) {
      const normalizedCity = titleCaseCity(rawPostalCity);
      if (normalizedCity !== rawPostalCity) {
        flags.push({
          code: 'POSTAL_CITY_NORMALIZED',
          message: `Postort normaliserad från versaler.`,
          rawValue: rawPostalCity,
        });
      }
      postalCity = normalizedCity;
    }

    // ManagingAgent-koppling
    const typRaw = (cellStr(excelRow.values[COL.typ]) ?? '').trim();
    const coAddressRaw = cellStr(excelRow.values[COL.coAddress]);
    let managingAgentId: string | null = null;
    const typCanonical = CANONICAL_MANAGING_AGENTS.find(
      (a) => a.toLowerCase() === typRaw.toLowerCase(),
    );
    if (typCanonical) {
      managingAgentId = await resolveManagingAgentId(typCanonical);
    } else {
      const candidate = normalizeManagingAgentFromCoAddress(coAddressRaw);
      if (candidate.status === 'MATCHED_KNOWN' && candidate.name) {
        managingAgentId = await resolveManagingAgentId(candidate.name);
      } else if (candidate.status === 'NORMALIZED' && candidate.name) {
        managingAgentId = await resolveManagingAgentId(candidate.name);
        flags.push({
          code: 'MANAGING_AGENT_NORMALIZED',
          message: `Förvaltare identifierad ur co-address: "${candidate.name}".`,
          rawValue: coAddressRaw,
        });
      } else if (candidate.status === 'REVIEW') {
        flags.push({
          code: 'MANAGING_AGENT_REVIEW',
          message:
            'TYP=Övriga med oklar/personlig co-address - ingen förvaltare kopplad automatiskt.',
          rawValue: coAddressRaw,
        });
      }
    }

    if (options.dryRun) {
      rows.push({
        rowNumber: excelRow.rowNumber,
        organisationNumber,
        name,
        status: 'CREATED',
        flags,
      });
      continue;
    }

    try {
      const sourceId = await getOrCreateRunSource();
      const sourceReference = await prisma.sourceReference.create({
        data: {
          sourceId,
          excerpt: `Rad ${excelRow.rowNumber} i grundregistret, org.nr ${organisationNumber}.`,
        },
      });

      await prisma.brf.create({
        data: {
          organisationNumber,
          name,
          municipality: kommun,
          county: cellStr(excelRow.values[COL.county]),
          correspondenceCareOf: coAddressRaw,
          correspondenceStreet: cellStr(excelRow.values[COL.street]),
          correspondencePostalCode: cellStr(excelRow.values[COL.postalCode]),
          correspondencePostalCity: postalCity,
          apartmentCount:
            apartmentCount !== null && !Number.isNaN(apartmentCount)
              ? Math.trunc(apartmentCount)
              : null,
          buildYear: buildYear.value,
          renovationYear: renovationYear.value,
          buildingType: cellStr(excelRow.values[COL.buildingType]),
          website: parseWebsite(excelRow.values[COL.website]),
          email: parseEmail(excelRow.values[COL.email]),
          registeredAt: parseRegisteredAt(excelRow.values[COL.registeredAt]),
          managingAgentId,
          sourceReferenceId: sourceReference.id,
        },
      });

      rows.push({
        rowNumber: excelRow.rowNumber,
        organisationNumber,
        name,
        status: 'CREATED',
        flags,
      });
    } catch (err) {
      rows.push({
        rowNumber: excelRow.rowNumber,
        organisationNumber,
        name,
        status: 'ERROR',
        flags,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  const totals = {
    totalRows: rows.length,
    created: rows.filter((r) => r.status === 'CREATED').length,
    matchedExisting: rows.filter((r) => r.status === 'MATCHED_EXISTING').length,
    skipped: 0,
    errors: rows.filter((r) => r.status === 'ERROR').length,
    normalized: rows.filter((r) =>
      r.flags.some((f) => f.code.endsWith('_NORMALIZED')),
    ).length,
    reviewRequired: rows.filter((r) =>
      r.flags.some(
        (f) =>
          f.code.endsWith('_REVIEW') ||
          f.code === 'APARTMENT_COUNT_OUTLIER' ||
          f.code === 'KOMMUN_ID_MISMATCH',
      ),
    ).length,
  };

  return {
    mode: options.dryRun ? 'DRY_RUN' : 'APPLY',
    sourceFile: path.resolve(options.filePath),
    startedAt,
    finishedAt: new Date().toISOString(),
    totals,
    rows,
  };
}

import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import {
  AddressInput,
  PhysicalAddressResolution,
  resolvePhysicalAddress,
} from './physical-address-resolver';
import { LANTMATERIET_ADDRESS_LOOKUP } from './physical-address.tokens';
import type { LantmaterietAddressLookup } from './lantmateriet-address-lookup';
import {
  AdministrativeAddress,
  normalizePhysicalAddress,
} from './address-shape';
import {
  AddressSharer,
  assessSharedAddressRisk,
  SharedAddressRiskAssessment,
  SharedAddressRiskLookup,
} from './shared-address-risk';

/**
 * BRF-117A — läser de två administrativa adresskällorna för en BRF och låter
 * resolvern avgöra status. READ-ONLY: ingen skrivning till Brf, ingen
 * persistering av resultatet (pilot). Beslutet om lagring (BrfPhysicalAddress
 * 1..N med provenance) hör till BRF-117B.
 */
export interface PhysicalAddressReadModel {
  brf: {
    id: string;
    correspondenceCareOf: string | null;
    correspondenceStreet: string | null;
    correspondencePostalCode: string | null;
    correspondencePostalCity: string | null;
    updatedAt: Date;
    // BRF-122A: används ENDAST av shared-address-risksignalen (STEG 8) - inte av `buildAddressInputs()`.
    managingAgentId: string | null;
    municipality: string | null;
  } | null;
  snapshot: {
    id: string;
    correspondenceCareOf: string | null;
    correspondenceStreet: string | null;
    correspondencePostalCode: string | null;
    correspondencePostalCity: string | null;
    fetchedAt: Date;
  } | null;
}

export interface PhysicalAddressReader {
  read(brfId: string): Promise<PhysicalAddressReadModel>;
}

export function buildAddressInputs(
  model: PhysicalAddressReadModel,
  // BRF-123 STEG 9 — explicit dokumentevidens (t.ex. en fastighetsadress
  // läst ur en redan importerad årsredovisning). Frivillig, standard tom, så
  // ALLA befintliga anropare (HTTP-endpointen, samtliga tester) förblir
  // oförändrade. Läggs till EFTER BRF_RECORD/BOLAGSVERKET - deltar i exakt
  // samma distinct/conflict-logik som dem, ingen särbehandling.
  documentEvidence: AddressInput[] = [],
): AddressInput[] {
  const inputs: AddressInput[] = [];
  if (model.brf) {
    inputs.push({
      source: 'BRF_RECORD',
      sourceReference: `Brf.correspondence* (uppdaterad ${model.brf.updatedAt.toISOString().slice(0, 10)})`,
      address: {
        careOf: model.brf.correspondenceCareOf,
        street: model.brf.correspondenceStreet,
        postalCode: model.brf.correspondencePostalCode,
        postalCity: model.brf.correspondencePostalCity,
      },
    });
  }
  if (model.snapshot) {
    inputs.push({
      source: 'BOLAGSVERKET',
      sourceReference: `BolagsverketOrganisation ${model.snapshot.id} (hämtad ${model.snapshot.fetchedAt.toISOString().slice(0, 10)})`,
      address: {
        careOf: model.snapshot.correspondenceCareOf,
        street: model.snapshot.correspondenceStreet,
        postalCode: model.snapshot.correspondencePostalCode,
        postalCity: model.snapshot.correspondencePostalCity,
      },
    });
  }
  inputs.push(...documentEvidence);
  return inputs;
}

@Injectable()
export class PrismaPhysicalAddressReader implements PhysicalAddressReader {
  constructor(private readonly prisma: PrismaService) {}
  async read(brfId: string): Promise<PhysicalAddressReadModel> {
    const brf = await this.prisma.brf.findUnique({
      where: { id: brfId },
      select: {
        id: true,
        correspondenceCareOf: true,
        correspondenceStreet: true,
        correspondencePostalCode: true,
        correspondencePostalCity: true,
        updatedAt: true,
        managingAgentId: true,
        municipality: true,
      },
    });
    const snapshot = brf
      ? await this.prisma.bolagsverketOrganisation.findUnique({
          where: { brfId },
          select: {
            id: true,
            correspondenceCareOf: true,
            correspondenceStreet: true,
            correspondencePostalCode: true,
            correspondencePostalCity: true,
            fetchedAt: true,
          },
        })
      : null;
    return { brf, snapshot };
  }
}

/**
 * BRF-122A STEG 4/8 — den RIKTIGA, Prisma-baserade implementationen av
 * `SharedAddressRiskLookup`. Bunden till EN specifik förening (brfId +
 * dess egna managingAgentId/municipality) vid konstruktion, så att den
 * rena `resolvePhysicalAddress()` bara behöver anropa `.assess(candidate)`
 * utan att själv känna till Prisma/vem som frågar.
 *
 * Datasetet (Brf/BolagsverketOrganisation/Municipality) är litet (~2000-2300
 * rader vardera) - en enkel `findMany()` + normalisering i JS är snabbare
 * att bygga och lika snabb i praktiken som ett skräddarsytt, formatokänsligt
 * SQL-uttryck, och undviker att duplicera adressklassificeringen i SQL.
 */
export class PrismaSharedAddressRiskLookup implements SharedAddressRiskLookup {
  constructor(
    private readonly prisma: PrismaService,
    private readonly selfBrfId: string,
    private readonly selfManagingAgentId: string | null,
    private readonly selfMunicipality: string | null,
  ) {}

  async assess(candidate: {
    streetName: string;
    houseNumber: string;
    houseNumberSuffix: string | null;
    postalCode: string;
    postalCity: string;
  }): Promise<SharedAddressRiskAssessment> {
    const candidateKey = [
      candidate.streetName.toLowerCase(),
      candidate.houseNumber,
      candidate.houseNumberSuffix?.toLowerCase() ?? '',
      candidate.postalCode,
      candidate.postalCity.toLowerCase(),
    ].join('|');

    const [otherBrfs, otherSnapshots, municipalities] = await Promise.all([
      this.prisma.brf.findMany({
        where: { id: { not: this.selfBrfId } },
        select: {
          id: true,
          managingAgentId: true,
          correspondenceCareOf: true,
          correspondenceStreet: true,
          correspondencePostalCode: true,
          correspondencePostalCity: true,
        },
      }),
      this.prisma.bolagsverketOrganisation.findMany({
        where: { brfId: { not: this.selfBrfId } },
        select: {
          brfId: true,
          correspondenceCareOf: true,
          correspondenceStreet: true,
          correspondencePostalCode: true,
          correspondencePostalCity: true,
          brf: { select: { managingAgentId: true } },
        },
      }),
      this.prisma.municipality.findMany({
        where: { active: true },
        select: { normalizedName: true },
      }),
    ]);

    const seenBrfIds = new Set<string>();
    const sharers: AddressSharer[] = [];
    const considerCandidate = (
      brfId: string,
      managingAgentId: string | null,
      address: AdministrativeAddress,
    ) => {
      if (seenBrfIds.has(brfId)) return;
      const normalized = normalizePhysicalAddress(address);
      if (normalized && normalized.comparisonKey === candidateKey) {
        seenBrfIds.add(brfId);
        sharers.push({ brfId, managingAgentId });
      }
    };
    for (const b of otherBrfs) {
      considerCandidate(b.id, b.managingAgentId, {
        careOf: b.correspondenceCareOf,
        street: b.correspondenceStreet,
        postalCode: b.correspondencePostalCode,
        postalCity: b.correspondencePostalCity,
      });
    }
    for (const s of otherSnapshots) {
      considerCandidate(s.brfId, s.brf?.managingAgentId ?? null, {
        careOf: s.correspondenceCareOf,
        street: s.correspondenceStreet,
        postalCode: s.correspondencePostalCode,
        postalCity: s.correspondencePostalCity,
      });
    }

    // Endast en signal när postorten motsvarar en ANNAN, officiell kommun än
    // föreningens egen - aldrig en ren textjämförelse mot Brf.municipality
    // (se shared-address-risk.ts för varför: Göteborgs många postorter som
    // "Hisings Backa" skulle annars ge falska positiva).
    const officialNames = new Set(
      municipalities.map((m) => m.normalizedName.trim().toLowerCase()),
    );
    const postalCityNormalized = candidate.postalCity.trim().toLowerCase();
    const selfMunicipalityNormalized = (this.selfMunicipality ?? '')
      .trim()
      .toLowerCase();
    const postalCityIsDifferentOfficialMunicipality =
      officialNames.has(postalCityNormalized) &&
      postalCityNormalized !== selfMunicipalityNormalized;

    return assessSharedAddressRisk({
      candidateManagingAgentId: this.selfManagingAgentId,
      postalCityIsDifferentOfficialMunicipality,
      sharers,
    });
  }
}

@Injectable()
export class PhysicalAddressService {
  // BRF-117D STEG 3: single-flight-deduplicering. `/physical-address` (GET,
  // direkt) och `PhysicalIdentityPersistenceService.verifyAndPersist()`
  // (via `PhysicalIdentityService.resolve()`) kunde tidigare trigga TVÅ
  // separata, samtidiga Lantmäteriet-adressuppslag för SAMMA BRF vid en och
  // samma sidladdning (identifierat i BRF-117C). En in-memory-karta över
  // PÅGÅENDE upplösningar (nyckel = brfId) gör att en andra, samtidig
  // förfrågan återanvänder samma Promise i stället för att starta en ny
  // upstream-kedja - rensas alltid när den pågående upplösningen är klar
  // (lyckad eller misslyckad), så detta är ALDRIG en resultat-cache (en
  // NY förfrågan efter att den föregående är klar startar alltid en riktig,
  // ny upplösning - jfr BRF-060, där en riktig cache döljer senare,
  // legitima omkontroller).
  private readonly inFlight = new Map<
    string,
    Promise<PhysicalAddressResolution>
  >();

  constructor(
    private readonly reader: PrismaPhysicalAddressReader,
    private readonly prisma: PrismaService,
    @Inject(LANTMATERIET_ADDRESS_LOOKUP)
    private readonly lookup: LantmaterietAddressLookup,
  ) {}

  // BRF-123 STEG 9: `documentEvidence` är frivillig och används ENDAST av en
  // explicit, uttryckligen begärd omkontroll som bär ny dokumentevidens - en
  // normal verify/GET-anrop (utan denna parameter) är helt oförändrat. Ett
  // pågående in-flight-anrop UTAN evidens återanvänds aldrig för ett anrop
  // MED evidens (och tvärtom): de är olika förfrågningar och ska inte
  // singel-flight-dedupliceras mot varandra.
  async resolve(
    brfId: string,
    documentEvidence: AddressInput[] = [],
  ): Promise<PhysicalAddressResolution> {
    if (documentEvidence.length === 0) {
      const existing = this.inFlight.get(brfId);
      if (existing) return existing;

      const promise = resolveWithReader(
        brfId,
        this.reader,
        this.lookup,
        this.prisma,
      ).finally(() => {
        this.inFlight.delete(brfId);
      });
      this.inFlight.set(brfId, promise);
      return promise;
    }
    return resolveWithReader(
      brfId,
      this.reader,
      this.lookup,
      this.prisma,
      documentEvidence,
    );
  }
}

/**
 * Ren komposition - testbar med en fejkad reader utan Nest/Prisma.
 * `prisma` är valfri (BRF-122A) - endast produktionsvägen (via `PhysicalAddressService`)
 * binder den riktiga, Prisma-baserade delad-adress-risksignalen; tester/andra
 * anropare som inte skickar med den får oförändrat beteende (Noop, alltid NONE).
 */
export async function resolveWithReader(
  brfId: string,
  reader: PhysicalAddressReader,
  lookup: LantmaterietAddressLookup,
  prisma?: PrismaService,
  documentEvidence: AddressInput[] = [],
): Promise<PhysicalAddressResolution> {
  const model = await reader.read(brfId);
  if (!model.brf)
    throw new NotFoundException(`BRF med id ${brfId} hittades inte.`);
  const sharedAddressRiskLookup = prisma
    ? new PrismaSharedAddressRiskLookup(
        prisma,
        brfId,
        model.brf.managingAgentId,
        model.brf.municipality,
      )
    : undefined;
  return resolvePhysicalAddress(
    brfId,
    buildAddressInputs(model, documentEvidence),
    lookup,
    undefined,
    sharedAddressRiskLookup,
  );
}

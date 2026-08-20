import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { BolagsverketClientService } from '../bolagsverket-client.service';
import { BolagsverketApiError } from '../http/bolagsverket-api.errors';
import { BolagsverketOrganisation as BolagsverketOrganisationDto } from '../dto/bolagsverket-organisation.dto';
import { orgNumbersMatch } from '../../document-discovery/providers/org-number-match';
import { mapBolagsverketApiError } from '../compare/bolagsverket-error-mapper';
import { BOLAGSVERKET_CLIENT } from '../bolagsverket-client.token';
import {
  BOLAGSVERKET_CONFIG,
  BolagsverketConfig,
} from '../config/bolagsverket-config';
import {
  createBolagsverketSource,
  SourceWriter,
} from '../provenance/bolagsverket-source';

const RAW_EXCERPT_MAX_LENGTH = 50_000;

export interface StoredBolagsverketOrganisationRow {
  id: string;
  brfId: string;
  organisationNumber: string;
  name: string | null;
  organisationForm: string | null;
  status: string | null;
  businessDescription: string | null;
  correspondenceCareOf: string | null;
  correspondenceStreet: string | null;
  correspondencePostalCode: string | null;
  correspondencePostalCity: string | null;
  registeredAt: Date | null;
  fetchedAt: Date;
  sourceReferenceId: string | null;
}

interface BolagsverketOrganisationWriteData {
  organisationNumber: string;
  name: string | null;
  organisationForm: string | null;
  status: string | null;
  businessDescription: string | null;
  correspondenceCareOf: string | null;
  correspondenceStreet: string | null;
  correspondencePostalCode: string | null;
  correspondencePostalCity: string | null;
  registeredAt: Date | null;
  fetchedAt: Date;
  sourceReferenceId: string;
}

export interface BolagsverketOrganisationImportTx extends SourceWriter {
  bolagsverketOrganisation: {
    upsert: (args: {
      where: { brfId: string };
      create: BolagsverketOrganisationWriteData & { brfId: string };
      update: BolagsverketOrganisationWriteData;
    }) => Promise<StoredBolagsverketOrganisationRow>;
  };
}

/** Minsta Prisma-yta denna tjänst behöver - gör kärnlogiken testbar utan riktig databas. */
export interface BolagsverketOrganisationImportWriter {
  brf: {
    findUnique: (args: {
      where: { id: string };
    }) => Promise<{ organisationNumber: string | null } | null>;
  };
  $transaction: <T>(
    fn: (tx: BolagsverketOrganisationImportTx) => Promise<T>,
  ) => Promise<T>;
}

/**
 * Ren, testbar kärnfunktion: hämtar Bolagsverkets organisationsdata för EN
 * BRF, verifierar identiteten (samma kontroll som compare/apply redan
 * använder) och upsertar en `BolagsverketOrganisation`-snapshot. Rör ALDRIG
 * Brf-raden - se GRUNDPRINCIPEN i schema.prisma (BRF-Portalens lokala data
 * och Bolagsverkets externa data hålls medvetet isär, ingen automatisk synk).
 *
 * Vid identitetskonflikt skrivs/ersätts INGEN snapshot - en ev. tidigare
 * giltig snapshot lämnas helt ORÖRD. Samma gäller vid ett Bolagsverket-fel:
 * nätverksanropet sker FÖRE transaktionen (precis som apply redan gör), så
 * ett misslyckande skriver ingenting alls.
 */
export async function importBolagsverketOrganisationSnapshot(
  writer: BolagsverketOrganisationImportWriter,
  client: Pick<BolagsverketClientService, 'getOrganisation'> | null,
  config: Pick<BolagsverketConfig, 'apiBaseUrl'> | null,
  brfId: string,
  now: Date = new Date(),
): Promise<StoredBolagsverketOrganisationRow> {
  const local = await writer.brf.findUnique({ where: { id: brfId } });
  if (!local) {
    throw new NotFoundException(`BRF med id ${brfId} hittades inte.`);
  }
  const organisationNumber = local.organisationNumber;
  if (!organisationNumber) {
    throw new UnprocessableEntityException(
      'BRF:en saknar organisationsnummer - kan inte hämtas från Bolagsverket.',
    );
  }
  if (!client || !config) {
    throw new ServiceUnavailableException(
      'Bolagsverket-integrationen är inte konfigurerad (saknar credentials i miljön).',
    );
  }

  let remote: BolagsverketOrganisationDto;
  try {
    remote = await client.getOrganisation(organisationNumber);
  } catch (err) {
    if (err instanceof BolagsverketApiError) {
      throw mapBolagsverketApiError(err);
    }
    throw err;
  }

  if (
    remote.rawOrganisationNumber !== null &&
    !orgNumbersMatch(organisationNumber, remote.rawOrganisationNumber)
  ) {
    throw new ConflictException(
      'Identitetskonflikt: Bolagsverkets svar gäller ett annat organisationsnummer än den lokala BRF:en. Ingen snapshot sparad.',
    );
  }

  return writer.$transaction(async (tx) => {
    const { sourceReferenceId } = await createBolagsverketSource(tx, {
      organisationNumber,
      requestUrl: `${config.apiBaseUrl}/organisationer`,
      fetchedAt: now,
      excerpt: JSON.stringify(remote.raw).slice(0, RAW_EXCERPT_MAX_LENGTH),
    });

    const data: BolagsverketOrganisationWriteData = {
      organisationNumber: remote.organisationNumber,
      name: remote.name,
      organisationForm: remote.organisationForm,
      status: remote.status,
      businessDescription: remote.businessDescription,
      correspondenceCareOf: remote.careOf,
      correspondenceStreet: remote.street,
      correspondencePostalCode: remote.postalCode,
      correspondencePostalCity: remote.postalCity,
      registeredAt: remote.registrationDate
        ? new Date(remote.registrationDate)
        : null,
      fetchedAt: now,
      sourceReferenceId,
    };

    return tx.bolagsverketOrganisation.upsert({
      where: { brfId },
      create: { brfId, ...data },
      update: data,
    });
  });
}

@Injectable()
export class BrfBolagsverketImportService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(BOLAGSVERKET_CLIENT)
    private readonly client: Pick<
      BolagsverketClientService,
      'getOrganisation'
    > | null,
    @Inject(BOLAGSVERKET_CONFIG)
    private readonly config: BolagsverketConfig | null,
  ) {}

  import(brfId: string): Promise<StoredBolagsverketOrganisationRow> {
    return importBolagsverketOrganisationSnapshot(
      this.prisma,
      this.client,
      this.config,
      brfId,
    );
  }
}

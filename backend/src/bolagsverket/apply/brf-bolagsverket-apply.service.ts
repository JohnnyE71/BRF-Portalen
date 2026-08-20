import {
  BadRequestException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { BrfFieldName, DataQuality } from '../../../generated/prisma/client';
import {
  snapshotToOrganisationDto,
  StoredBolagsverketOrganisation,
} from '../snapshot/bolagsverket-organisation-snapshot.mapper';
import {
  APPLICABLE_FIELDS,
  ApplicableFieldKey,
  isApplicableField,
} from './applicable-fields';

export interface AppliedFieldResult {
  field: string;
  previousValue: string | null;
  newValue: string;
}

export interface ApplyBolagsverketResult {
  brfId: string;
  appliedFields: AppliedFieldResult[];
  /** Begärda fält som INTE applicerades - Bolagsverket saknade ett värde för fältet just nu. Lokalt värde är ORÖRT. */
  skippedFields: string[];
}

interface PreparedField {
  key: ApplicableFieldKey;
  brfFieldName: BrfFieldName;
  valueType: 'text' | 'date';
  value: string;
  previousValue: string | null;
}

/** Den minimala Brf-transaktionsyta apply-flödet behöver - gör kärnlogiken testbar utan riktig databas. */
export interface ApplyTx {
  brf: {
    update: (args: {
      where: { id: string };
      data: Record<string, string | Date>;
    }) => Promise<unknown>;
  };
  brfFieldEvidence: {
    createMany: (args: {
      data: {
        brfId: string;
        fieldName: BrfFieldName;
        valueText: string | null;
        valueDate: Date | null;
        dataQuality: DataQuality;
        sourceReferenceId: string;
      }[];
    }) => Promise<unknown>;
  };
}

/**
 * Minsta Prisma-yta denna tjänst behöver. `bolagsverketOrganisation` är
 * BRF-005C:s enda källa till "Bolagsverkets värde" (INGET live-anrop görs
 * här längre) - se klasskommentaren på `applyBolagsverketFields` för varför.
 */
export interface BrfBolagsverketApplyWriter {
  brf: {
    findUnique: (args: {
      where: { id: string };
    }) => Promise<Record<string, unknown> | null>;
  };
  bolagsverketOrganisation: {
    findUnique: (args: {
      where: { brfId: string };
    }) => Promise<
      | (StoredBolagsverketOrganisation & { sourceReferenceId: string | null })
      | null
    >;
  };
  $transaction: <T>(fn: (tx: ApplyTx) => Promise<T>) => Promise<T>;
}

/**
 * Ren, testbar kärnfunktion. Skriver valda Bolagsverket-fält till EN BRF -
 * manuell, kontrollerad, en-i-taget (ingen bulk-synk). UI-betydelse
 * (BRF-005C): detta är ett uttryckligt "Använd detta värde i BRF-Portalen",
 * INTE en "synk" - se BolagsverketComparisonDialog.tsx.
 *
 * BRF-005C-ARKITEKTURBESLUT: värdet läses nu från den redan importerade,
 * identitetskontrollerade `BolagsverketOrganisation`-snapshoten - INTE
 * längre från ett nytt live-anrop till Bolagsverket. Detta är MER korrekt
 * än det gamla beteendet (som kunde skriva ett ANNAT värde än det
 * användaren faktiskt såg och valde i dialogen, om Bolagsverkets data hunnit
 * ändras mellan visning och klick), och undviker ett onödigt nätverksanrop
 * per apply. Säkerhetsprincipen "frontend skickar ENDAST fältnamn, ALDRIG
 * värden" gäller OFÖRÄNDRAT - backend läser fortsatt värdet självständigt,
 * bara från lagrad data istället för över nätverket. Identitetskontrollen
 * behöver inte upprepas här - import (se
 * `snapshot/bolagsverket-organisation-import.service.ts`) VÄGRAR skriva en
 * snapshot vid identitetskonflikt, så en lagrad snapshot har per konstruktion
 * redan passerat den kontrollen.
 *
 * Fältregler (implementeras genom att bara skriva fält där Bolagsverket
 * FAKTISKT har ett icke-tomt värde just nu):
 * - REMOTE_ONLY/DIFFERENT: appliceras om valt.
 * - SAME: harmlöst att skicka med (samma värde skrivs, ingen praktisk ändring).
 * - BOTH_EMPTY/LOCAL_ONLY: Bolagsverket har inget värde -> fältet hamnar i
 *   `skippedFields`, lokalt värde rörs ALDRIG.
 *
 * Atomiskt: `Brf`-uppdateringen och alla `BrfFieldEvidence`-rader skrivs i
 * EN transaktion. Evidensen återanvänder snapshotens EGEN
 * `sourceReferenceId` (samma källpost som redan beskriver VARIFRÅN
 * snapshoten kom) - ingen ny, duplicerad Source/SourceReference skapas här.
 */
export async function applyBolagsverketFields(
  writer: BrfBolagsverketApplyWriter,
  brfId: string,
  requestedFields: string[],
): Promise<ApplyBolagsverketResult> {
  const invalidFields = requestedFields.filter((f) => !isApplicableField(f));
  if (invalidFields.length > 0) {
    throw new BadRequestException(
      `Följande fältnamn är inte tillåtna för uppdatering: ${invalidFields.join(', ')}.`,
    );
  }
  const fields = requestedFields as ApplicableFieldKey[];

  const local = await writer.brf.findUnique({ where: { id: brfId } });
  if (!local) {
    throw new NotFoundException(`BRF med id ${brfId} hittades inte.`);
  }

  const snapshot = await writer.bolagsverketOrganisation.findUnique({
    where: { brfId },
  });
  if (!snapshot) {
    throw new UnprocessableEntityException(
      'Ingen Bolagsverket-data har hämtats för denna BRF ännu - klicka "Uppdatera från Bolagsverket" först.',
    );
  }
  if (!snapshot.sourceReferenceId) {
    // Defensivt - import sätter alltid detta. Utan en källreferens kan
    // BrfFieldEvidence (som kräver ett icke-valfritt sourceReferenceId)
    // inte kopplas korrekt, så vi vägrar hellre än att gissa.
    throw new UnprocessableEntityException(
      'Bolagsverket-snapshoten saknar källreferens - kan inte tillämpa fält.',
    );
  }
  const sourceReferenceId = snapshot.sourceReferenceId;

  const remote = snapshotToOrganisationDto(snapshot);

  const toApply: PreparedField[] = [];
  const skippedFields: string[] = [];

  for (const key of fields) {
    const def = APPLICABLE_FIELDS[key];
    const remoteValue = def.extractRemoteValue(remote);
    if (remoteValue === null || remoteValue.trim().length === 0) {
      skippedFields.push(key);
      continue;
    }
    toApply.push({
      key,
      brfFieldName: def.brfFieldName,
      valueType: def.valueType,
      value: remoteValue,
      previousValue: readLocalValue(local, key, def.valueType),
    });
  }

  if (toApply.length === 0) {
    return { brfId, appliedFields: [], skippedFields };
  }

  const appliedFields = await writer.$transaction(async (tx) => {
    // Nycklarna i `toApply` ÄR (per konstruktion av APPLICABLE_FIELDS)
    // giltiga Brf-kolumnnamn.
    const updateData: Record<string, string | Date> = {};
    for (const item of toApply) {
      updateData[item.key] =
        item.valueType === 'date' ? new Date(item.value) : item.value;
    }
    await tx.brf.update({ where: { id: brfId }, data: updateData });

    await tx.brfFieldEvidence.createMany({
      data: toApply.map((item) => ({
        brfId,
        fieldName: item.brfFieldName,
        valueText: item.valueType === 'text' ? item.value : null,
        valueDate: item.valueType === 'date' ? new Date(item.value) : null,
        dataQuality: DataQuality.VERIFIED,
        sourceReferenceId,
      })),
    });

    return toApply.map((item): AppliedFieldResult => ({
      field: item.key,
      previousValue: item.previousValue,
      newValue: item.value,
    }));
  });

  return { brfId, appliedFields, skippedFields };
}

function readLocalValue(
  brf: Record<string, unknown>,
  key: ApplicableFieldKey,
  valueType: 'text' | 'date',
): string | null {
  const raw = brf[key];
  if (raw === null || raw === undefined) return null;
  if (valueType === 'date') {
    return raw instanceof Date ? raw.toISOString().slice(0, 10) : null;
  }
  return typeof raw === 'string' ? raw : null;
}

@Injectable()
export class BrfBolagsverketApplyService {
  constructor(private readonly prisma: PrismaService) {}

  apply(
    brfId: string,
    requestedFields: string[],
  ): Promise<ApplyBolagsverketResult> {
    return applyBolagsverketFields(this.prisma, brfId, requestedFields);
  }
}

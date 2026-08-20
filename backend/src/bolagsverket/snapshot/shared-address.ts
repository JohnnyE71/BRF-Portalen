import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';

export interface SharedAddressInput {
  brfId: string;
  correspondenceStreet: string | null;
  correspondencePostalCode: string | null;
}

/**
 * BRF-005E: normaliseringen här är AVSIKTLIGT skild från
 * compareField/EQUALITY_NORMALIZERS (diff/brf-comparison.types.ts) - detta
 * avgör bara vad som räknas som "exakt samma adress" för
 * DELNINGS-heuristiken (förklarande metadata), inte SAME/DIFFERENT-status.
 */
function addressKey(
  street: string | null,
  postalCode: string | null,
): string | null {
  if (!street || !postalCode) return null;
  const normalizedStreet = street.trim().toLowerCase().replace(/\s+/g, ' ');
  const normalizedPostalCode = postalCode.replace(/\D/g, '');
  if (!normalizedStreet || !normalizedPostalCode) return null;
  return `${normalizedStreet}|${normalizedPostalCode}`;
}

/**
 * Ren funktion: för varje BRF, hur många ANDRA BRF:er (exklusive den själv)
 * har exakt samma (gata, postnr)-kombination i sin Bolagsverket-snapshot?
 * En BRF utan gata/postnr (eller vars kombination är unik) får 0.
 */
export function countSharedAddresses(
  rows: SharedAddressInput[],
): Map<string, number> {
  const brfIdsByKey = new Map<string, string[]>();
  for (const row of rows) {
    const key = addressKey(
      row.correspondenceStreet,
      row.correspondencePostalCode,
    );
    if (!key) continue;
    const list = brfIdsByKey.get(key) ?? [];
    list.push(row.brfId);
    brfIdsByKey.set(key, list);
  }

  const result = new Map<string, number>();
  for (const row of rows) {
    const key = addressKey(
      row.correspondenceStreet,
      row.correspondencePostalCode,
    );
    const total = key ? (brfIdsByKey.get(key)?.length ?? 1) : 1;
    result.set(row.brfId, Math.max(0, total - 1));
  }
  return result;
}

/**
 * READ-ONLY, registeromfattande hjälptjänst (BRF-005E) - beräknas VID
 * LÄSNING från de redan lagrade snapshotarna, ingen ny databaslagring.
 * Endast 199 rader att läsa/gruppera, så detta är billigt att köra per
 * förfrågan (ingen cache/förberäkning behövs i denna sprint).
 */
@Injectable()
export class BolagsverketAddressSharingService {
  constructor(private readonly prisma: PrismaService) {}

  async getSharedAddressCounts(): Promise<Map<string, number>> {
    const rows = await this.prisma.bolagsverketOrganisation.findMany({
      select: {
        brfId: true,
        correspondenceStreet: true,
        correspondencePostalCode: true,
      },
    });
    return countSharedAddresses(rows);
  }

  async countOthersSharingAddress(brfId: string): Promise<number> {
    const counts = await this.getSharedAddressCounts();
    return counts.get(brfId) ?? 0;
  }
}

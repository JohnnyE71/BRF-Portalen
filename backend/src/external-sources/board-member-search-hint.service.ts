import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { PhysicalIdentityPersistenceService } from '../physical-address/physical-identity-persistence.service';
import type { PersonSearchHint } from './manual-person-search-links';

/**
 * BRF-142 STEG 10/11 — sökunderlag för MANUELL personsökning (namn + gata +
 * ort skickas som fritext till en extern söktjänst, se
 * manual-person-search-links.ts). Detta är ENDAST en sökPARAMETER - en
 * ledtråd som hjälper operatören sortera bland flera sökträffar. Systemet
 * lagrar ALDRIG slutsatsen "personen bor på X" som ett resultat av detta.
 *
 * BRF-141-principen tillämpad strukturellt: denna funktion har INGEN åtkomst
 * till Brf.correspondence*-fälten (Bolagsverkets postadress) över huvud
 * taget - de väljs medvetet bort ur `prisma.brf.findUnique`s `select` nedan.
 * En postal-/korrespondensadress kan därför ALDRIG av misstag användas som
 * sökunderlag här - felet är arkitektoniskt omöjligt, inte bara bevakat (se
 * CLAUDE.md/BRF-141: "en felaktig jämförelse ska vara arkitektoniskt
 * omöjlig, inte bara bevakad").
 *
 * Prioritetsordning (STEG 11):
 *  1. VERIFIED fysisk adress (Lantmäteriet, `PhysicalIdentityPersistenceService.getStored()`
 *     - redan garanterat ALDRIG en box-/c-o-/förvaltaradress, se
 *     `## Fysisk identitet` i CLAUDE.md).
 *  2. Annars: BRF:ens kommun (en administrativ indelning, inte en adress -
 *     bär ingen box-/c-o-/förvaltarrisk).
 */
@Injectable()
export class BoardMemberSearchHintService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly physicalIdentity: PhysicalIdentityPersistenceService,
  ) {}

  async getSearchHint(brfId: string): Promise<PersonSearchHint> {
    const identity = await this.physicalIdentity.getStored(brfId);
    if (identity.status === 'VERIFIED' && identity.primaryAddress) {
      return {
        street: identity.primaryAddress.street,
        city: identity.primaryAddress.city,
      };
    }

    const brf = await this.prisma.brf.findUnique({
      where: { id: brfId },
      select: { municipality: true },
    });
    return { street: null, city: brf?.municipality ?? null };
  }
}

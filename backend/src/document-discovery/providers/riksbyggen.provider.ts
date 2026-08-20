import { Injectable } from '@nestjs/common';
import { DiscoveryMethod } from '../../../generated/prisma/client';
import {
  DiscoveryCandidateInput,
  DiscoveryProvider,
} from './discovery-provider.interface';

/**
 * STUB - medvetet inte implementerad i denna pilot, av samma skäl som
 * HsbProvider (se hsb.provider.ts). Riksbyggen-föreningar har dessutom en
 * känd namnfälla i grundregistret ("Riksbyggens Brf Göteborgshus nr 37",
 * "Riksbyggens Brf Mölndalshus nr 2" osv) där flera helt olika föreningar
 * har nästan identiska namn som bara skiljer sig på ett löpnummer - att
 * gissa en URL eller matcha på namn här är särskilt riskabelt och kräver en
 * tillförlitlig identifieringsmetod (t.ex. organisationsnummer mot en
 * katalog) innan detta implementeras.
 */
@Injectable()
export class RiksbyggenProvider implements DiscoveryProvider {
  readonly method = DiscoveryMethod.RIKSBYGGEN;

  discover(): Promise<DiscoveryCandidateInput[]> {
    return Promise.resolve([]);
  }
}

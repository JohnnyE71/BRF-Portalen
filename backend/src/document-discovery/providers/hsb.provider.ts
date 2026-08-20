import { Injectable } from '@nestjs/common';
import { DiscoveryMethod } from '../../../generated/prisma/client';
import {
  DiscoveryCandidateInput,
  DiscoveryProvider,
} from './discovery-provider.interface';

/**
 * STUB - medvetet inte implementerad i denna pilot.
 *
 * Att slå upp en enskild BRF:s sida på hsb.se på ett tillförlitligt sätt
 * kräver antingen (a) en sökfunktion mot hsb.se, eller (b) att gissa en
 * URL-struktur utifrån BRF-namn/kommun - vilket är exakt den typen av
 * namnbaserad gissning specen uttryckligen varnar för ("Anta ALDRIG att en
 * PDF tillhör en BRF bara för att namnen liknar varandra"). Att bygga detta
 * korrekt kräver ett beslut om hur HSB-föreningar ska identifieras
 * tillförlitligt (t.ex. en katalogsida att crawla, eller en sökfunktion),
 * vilket rapporteras som en öppen fråga i pilotrapporten (BRF-004, uppgift
 * #38) snarare än att gissa fram en lösning nu.
 */
@Injectable()
export class HsbProvider implements DiscoveryProvider {
  readonly method = DiscoveryMethod.HSB;

  discover(): Promise<DiscoveryCandidateInput[]> {
    return Promise.resolve([]);
  }
}

import { Injectable } from '@nestjs/common';
import { DiscoveryMethod } from '../../../generated/prisma/client';
import {
  DiscoveryCandidateInput,
  DiscoveryProvider,
} from './discovery-provider.interface';

/**
 * STUB - medvetet inte implementerad i denna pilot.
 *
 * Enligt BRF-004-specen: "Om en extern söktjänst/API skulle krävas: STOPPA
 * innan du binder projektet till en betaltjänst eller API-nyckel och
 * rapportera alternativ." En allmän webbsökning (BRF-namn + "årsredovisning"
 * + år, organisationsnummer + "årsredovisning", site:domän-sökningar) kräver
 * antingen en betald sök-API (Google/Bing Custom Search etc.) eller en
 * skraping-lösning mot en sökmotors HTML, vilket specen uttryckligen avråder
 * från om ett stabilare alternativ finns. Detta är därför en medveten
 * STOPP-punkt: se pilotrapporten (uppgift #38) för rekommenderade
 * alternativ och vad som krävs för att aktivera denna provider.
 */
@Injectable()
export class SearchProvider implements DiscoveryProvider {
  readonly method = DiscoveryMethod.SEARCH;

  discover(): Promise<DiscoveryCandidateInput[]> {
    return Promise.resolve([]);
  }
}

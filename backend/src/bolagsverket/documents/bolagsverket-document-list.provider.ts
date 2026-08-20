import { Injectable } from '@nestjs/common';
import { DiscoveryMethod } from '../../../generated/prisma/client';
import {
  DiscoveryCandidateInput,
  DiscoveryProvider,
} from '../../document-discovery/providers/discovery-provider.interface';

/**
 * STUB - medvetet inte implementerad i BRF-004D.
 *
 * Bolagsverkets fria "värdefulla datamängder"-API innehåller enligt egen
 * produktbeskrivning digitalt inlämnade årsredovisningar (iXBRL) - men detta
 * gäller aktiebolag. Enligt Bolagsverkets/FAR:s egna nyhetsartiklar (citerade
 * i slutrapporten för denna sprint) FINNS ÄNNU INGEN fullt utvecklad digital
 * tjänst för ekonomiska föreningar (vilket en bostadsrättsförening
 * juridiskt är) - sådana föreningar lämnar för närvarande in sin
 * årsredovisning i PAPPERSFORM till Bolagsverket, och "bostadsrättsföreningar
 * kan ännu inte lämna in sina årsredovisningar i iXBRL-format".
 *
 * Slutsats: det finns i skrivande stund ingen känd, dokumenterad grund för
 * att anta att Bolagsverkets dokumentdata omfattar BRF-årsredovisningar.
 * Att bygga en riktig implementation nu vore att gissa på ett API-kontrakt
 * som troligen inte existerar för denna organisationsform (motsäger krav #2
 * och #11 - "Bygg INTE antagandet att BRF-årsredovisningar finns där").
 *
 * Denna provider finns ändå som en förberedd, säker plats att koppla in ett
 * riktigt anrop i BRF-004D-B OM live-piloten mot testmiljön visar att en
 * dokumentendpoint faktiskt existerar och returnerar något för BRF:er.
 * Tills dess: alltid `[]`, ingen nätverkstrafik, inget beroende av
 * BolagsverketClientService. Registrerad i providers.module.ts på samma
 * sätt som HsbProvider/RiksbyggenProvider/SearchProvider - helt riskfritt
 * eftersom den aldrig returnerar några kandidater.
 *
 * Om detta någon gång aktiveras: kandidaterna ska gå genom EXAKT samma
 * DocumentCandidate → PdfIdentityInspector → mänskligt godkännande-kedja
 * som övriga providers (se document-discovery.service.ts) - ALDRIG skapa
 * Document direkt (krav #12).
 */
@Injectable()
export class BolagsverketDocumentListProvider implements DiscoveryProvider {
  readonly method = DiscoveryMethod.BOLAGSVERKET;

  discover(): Promise<DiscoveryCandidateInput[]> {
    return Promise.resolve([]);
  }
}

import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsOptional,
  IsString,
} from 'class-validator';

// BRF-059 DEL 24: ursprungligen satt till 50 (denna sprint tillät bara en
// liten teknisk testbatch, se DEL 20) - en fullskalig körning (100+/1757/
// 1831 BRF) kräver ett separat, uttryckligt beslut INNAN taket höjs.
// BRF-061 DEL 12/15/STOPPREGEL: det uttryckliga beslutet - sprintuppdraget
// kräver explicit en kontrollerad 100-BRF-pilot körd genom EN ENDA
// BrfEnrichmentRun (ingen parallell curl-specialkörning), med ett uttryckligt
// tak på "inga körningar över 100 BRF". Taket höjs därför till EXAKT 100,
// inte högre - en framtida, större körning (t.ex. 500/1000+) kräver ett nytt,
// eget uttryckligt beslut precis som denna gången.
// BRF-063 DEL 6/STOPPREGEL: nästa uttryckliga beslut - sprintuppdraget kräver
// explicit en kontrollerad 150-BRF-körning genom EN ENDA BrfEnrichmentRun,
// med ett uttryckligt tak på "ingen run >150 BRF". Taket höjs till EXAKT 150,
// inte högre - en framtida, större körning (300/500/full population) kräver
// ett nytt, eget uttryckligt beslut precis som denna gången.
// BRF-064 DEL 7/STOPPREGEL: nästa uttryckliga beslut - sprintuppdraget kräver
// explicit en kontrollerad 300-BRF-körning, med ett uttryckligt tak på
// "ingen run >300 BRF". Taket höjs till EXAKT 300, inte högre.
const MAX_BRF_IDS_PER_RUN = 300;

export class EnrichmentPreflightDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_BRF_IDS_PER_RUN)
  @IsString({ each: true })
  brfIds!: string[];

  // BRF-064 DEL 9-11: valfri delmängd av brfIds som ska räknas som
  // Brave-eligible när preflightens kostnadsestimat beräknas. Utelämnad =
  // samtliga brfIds är eligible (oförändrat beteende för befintliga anrop).
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  braveEligibleBrfIds?: string[];
}

export class StartEnrichmentRunDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_BRF_IDS_PER_RUN)
  @IsString({ each: true })
  brfIds!: string[];

  @IsOptional()
  @IsString()
  selectionLabel?: string;

  // BRF-064 DEL 9-11: se EnrichmentPreflightDto ovan - samma valfria,
  // förvalda Brave-experimentgrupp, nu frusen på den faktiska run-raden.
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  braveEligibleBrfIds?: string[];
}

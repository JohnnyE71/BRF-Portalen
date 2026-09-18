import { ArrayNotEmpty, IsArray, IsBoolean, IsInt } from 'class-validator';

/** BRF-026A DEL 4/5: rå indata från klienten - servern validerar ALLTID på nytt (document-discovery-settings-validation.ts), litar aldrig på klientens egen kontroll. */
export class UpdateDocumentDiscoverySettingsDto {
  @IsBoolean()
  annualReportEnabled!: boolean;

  @IsBoolean()
  managementReportEnabled!: boolean;

  @IsArray()
  @ArrayNotEmpty()
  @IsInt({ each: true })
  priorityYears!: number[];

  @IsInt()
  primaryYear!: number;

  @IsBoolean()
  localCrawlEnabled!: boolean;

  @IsBoolean()
  externalSearchEnabled!: boolean;

  @IsInt()
  queriesPerBrf!: number;

  @IsBoolean()
  earlyStopEnabled!: boolean;

  @IsBoolean()
  allowUnknownYearToReview!: boolean;

  @IsBoolean()
  hsbRiksbyggenEnabled!: boolean;

  @IsBoolean()
  brokerSiteEnabled!: boolean;
}

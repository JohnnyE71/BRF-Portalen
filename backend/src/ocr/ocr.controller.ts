import { Controller, Param, Post } from '@nestjs/common';
import { OcrService } from './ocr.service';

/**
 * BRF-021B2 DEL 12: kontrollerad, explicit OCR-utlösning för ETT dokument -
 * samma "knapp-triggad, ingen schemaläggning"-princip som dokumentupptäckt
 * (BRF-004) och styrelseextraktion (BRF-021B). Ingen bulk-endpoint.
 */
@Controller('documents/:documentId/ocr')
export class OcrController {
  constructor(private readonly service: OcrService) {}

  @Post()
  run(@Param('documentId') documentId: string) {
    return this.service.runOcr(documentId);
  }
}

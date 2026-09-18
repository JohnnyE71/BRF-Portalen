import { BrfDocumentsController } from './brf-documents.controller';
import type { DocumentsService } from './documents.service';

/**
 * BRF-113B §24: den äldre manuella uppladdningen (/brfs/:id/documents)
 * hade samma multer-latin1-bugg som dokumentinkorgen (BRF-113A). Samma
 * `decodeMulterOriginalName()` återanvänds - ingen separat ad hoc-fix.
 */
describe('BrfDocumentsController - filnamn med svenska tecken', () => {
  it('avkodar "Årsredovisning 2025.pdf" som multer levererat latin1-tolkat', () => {
    const uploadDocument = jest.fn().mockResolvedValue({ id: 'd1' });
    const controller = new BrfDocumentsController({
      uploadDocument,
    } as unknown as DocumentsService);
    const mojibake = Buffer.from('Årsredovisning 2025.pdf', 'utf8').toString(
      'latin1',
    );
    expect(mojibake).toContain('Ã');
    void controller.upload(
      'brf-1',
      {
        originalname: mojibake,
        mimetype: 'application/pdf',
        buffer: Buffer.from('%PDF-1.4'),
      } as Express.Multer.File,
      { documentType: 'ANNUAL_REPORT' } as never,
    );
    expect(uploadDocument).toHaveBeenCalledTimes(1);
    const passed = uploadDocument.mock.calls[0][1] as { originalname: string };
    expect(passed.originalname).toBe('Årsredovisning 2025.pdf');
  });

  it('skickar undefined vidare oförändrat när ingen fil bifogats', () => {
    const uploadDocument = jest.fn().mockResolvedValue(null);
    const controller = new BrfDocumentsController({
      uploadDocument,
    } as unknown as DocumentsService);
    void controller.upload('brf-1', undefined, {} as never);
    expect(uploadDocument.mock.calls[0][1]).toBeUndefined();
  });
});

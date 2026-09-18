import { deriveWebsiteSignalsFromDocumentCandidates } from './document-website-signal';
import {
  DocumentCandidateStatus,
  DocumentType,
} from '../../generated/prisma/client';

describe('deriveWebsiteSignalsFromDocumentCandidates (BRF-068 DEL 12/17)', () => {
  it('ett dokument på en riktig, egen BRF-domän ger en positiv signal', () => {
    const signals = deriveWebsiteSignalsFromDocumentCandidates([
      {
        url: 'https://brf2rumsstandard.se/wp-content/uploads/2026/07/Arsredovisning-2025.pdf',
        status: DocumentCandidateStatus.PENDING,
        suggestedDocumentType: DocumentType.ANNUAL_REPORT,
      },
    ]);

    expect(signals).toHaveLength(1);
    expect(signals[0].hostname).toBe('brf2rumsstandard.se');
    expect(signals[0].candidateCount).toBe(1);
  });

  it('BRF-068 DEL 17: en SvenskBRF-CDN-hostad fil ska ALDRIG föreslås som officiell webbplats', () => {
    const signals = deriveWebsiteSignalsFromDocumentCandidates([
      {
        url: 'https://www.svenskbrf.se/forening/goteborg/2-rumsstandard/laddaner/arsredovisning/%C3%85rsredovisning+2015',
        status: DocumentCandidateStatus.IMPORTED,
        suggestedDocumentType: DocumentType.ANNUAL_REPORT,
      },
      {
        url: 'https://cdn.svenskbrf.se/files/some-report.pdf',
        status: DocumentCandidateStatus.IMPORTED,
        suggestedDocumentType: DocumentType.ANNUAL_REPORT,
      },
    ]);

    expect(signals).toEqual([]);
  });

  it('BRF-068 DEL 9: Brf 2-Rumsstandard-regression - två PENDING-kandidater på samma egna domän ger en sammanslagen signal, sorterad ovanpå en svagare domän', () => {
    const signals = deriveWebsiteSignalsFromDocumentCandidates([
      {
        url: 'https://brf2rumsstandard.se/wp-content/uploads/2026/07/Arsredovisning-2025.pdf',
        status: DocumentCandidateStatus.PENDING,
        suggestedDocumentType: DocumentType.ANNUAL_REPORT,
      },
      {
        url: 'https://brf2rumsstandard.se/wp-content/uploads/2025/08/Manadsblad_aug2025.pdf',
        status: DocumentCandidateStatus.PENDING,
        suggestedDocumentType: DocumentType.MANAGEMENT_REPORT,
      },
      {
        url: 'https://www.svenskbrf.se/forening/goteborg/2-rumsstandard/laddaner/arsredovisning/%C3%85rsredovisning+2015',
        status: DocumentCandidateStatus.IMPORTED,
        suggestedDocumentType: DocumentType.ANNUAL_REPORT,
      },
    ]);

    expect(signals).toHaveLength(1); // svenskbrf.se filtreras bort helt
    expect(signals[0].hostname).toBe('brf2rumsstandard.se');
    expect(signals[0].candidateCount).toBe(2);
    expect(signals[0].importedCount).toBe(0);
    expect(signals[0].documentTypes.sort()).toEqual(
      [DocumentType.ANNUAL_REPORT, DocumentType.MANAGEMENT_REPORT].sort(),
    );
  });

  it('en IMPORTED-kandidat väger tyngre och sorteras överst', () => {
    const signals = deriveWebsiteSignalsFromDocumentCandidates([
      {
        url: 'https://weak-signal.invalid/a.pdf',
        status: DocumentCandidateStatus.PENDING,
      },
      {
        url: 'https://strong-signal.invalid/b.pdf',
        status: DocumentCandidateStatus.IMPORTED,
      },
    ]);

    expect(signals[0].hostname).toBe('strong-signal.invalid');
    expect(signals[1].hostname).toBe('weak-signal.invalid');
  });
});

import { DocumentType } from '../../../generated/prisma/client';
import {
  containsManagementReportKeyword,
  detectDocumentType,
  detectFineDocumentCategory,
  looksLikeDocumentLinkText,
  scoreCandidate,
} from './candidate-scoring';

const BASE = {
  brfName: 'HSB Brf Kallkällan i Göteborg',
  organisationNumber: '757200-9186',
  linkText: '',
  fileName: '',
  pageTitle: '',
  pageTextSnippet: '',
  isOwnBrfDomain: true,
};

describe('scoreCandidate', () => {
  it('ger hög poäng och rätt typ/år för en tydlig årsredovisningslänk med organisationsnummer', () => {
    const result = scoreCandidate({
      ...BASE,
      linkText: 'Årsredovisning 2025',
      fileName: 'arsredovisning_2025.pdf',
      pageTextSnippet: 'Org.nr 757200-9186',
    });
    expect(result.suggestedDocumentType).toBe(DocumentType.ANNUAL_REPORT);
    expect(result.suggestedFiscalYear).toBe(2025);
    expect(result.score).toBeGreaterThan(60);
  });

  it('identifierar Stadgar som BYLAWS', () => {
    const result = scoreCandidate({
      ...BASE,
      linkText: 'Stadgar 2019',
      fileName: 'stadgar.pdf',
    });
    expect(result.suggestedDocumentType).toBe(DocumentType.BYLAWS);
  });

  it('identifierar Ekonomisk plan som ECONOMIC_PLAN', () => {
    const result = scoreCandidate({
      ...BASE,
      linkText: 'Ekonomisk plan',
      fileName: 'ekonomisk-plan.pdf',
    });
    expect(result.suggestedDocumentType).toBe(DocumentType.ECONOMIC_PLAN);
  });

  it('fuzzy-matchning av namn räcker INTE ensamt - ett liknande men fel BRF-namn ger inte namn-signalen', () => {
    // "Riksbyggens Brf Göteborgshus nr 37" och "...nr 38" är olika föreningar -
    // scoreCandidate ska bara räkna namnträff vid en EXAKT substrängsträff,
    // inte vid "liknar".
    const result = scoreCandidate({
      ...BASE,
      brfName: 'Riksbyggens Brf Göteborgshus nr 37',
      linkText: 'Årsredovisning',
      fileName: 'ar.pdf',
      pageTitle: 'Riksbyggens Brf Göteborgshus nr 38',
      pageTextSnippet: '',
      organisationNumber: null,
    });
    // Vare sig org-nr eller exakt namn kunde bekräftas -> lågt/negativt bidrag
    expect(result.reasons.join(' ')).not.toMatch(/BRF-namnet förekommer/);
  });

  it('ger lägre poäng för ett generiskt filnamn utan identifierande signaler', () => {
    const identified = scoreCandidate({
      ...BASE,
      linkText: 'Årsredovisning 2024',
      fileName: 'arsredovisning_2024.pdf',
      pageTextSnippet: 'HSB Brf Kallkällan i Göteborg, org.nr 757200-9186',
    });
    const generic = scoreCandidate({
      ...BASE,
      linkText: 'Ladda ner',
      fileName: 'dokument1.pdf',
      organisationNumber: null,
      pageTextSnippet: '',
    });
    expect(generic.score).toBeLessThan(identified.score);
  });

  it('ger extra poäng för det prioriterade årtalet 2025 jämfört med ett äldre år', () => {
    const y2025 = scoreCandidate({
      ...BASE,
      linkText: 'Årsredovisning 2025',
      fileName: 'ar2025.pdf',
    });
    const y2018 = scoreCandidate({
      ...BASE,
      linkText: 'Årsredovisning 2018',
      fileName: 'ar2018.pdf',
    });
    expect(y2025.score).toBeGreaterThan(y2018.score);
  });

  it('plockar ut det sista årtalet när flera förekommer i filnamnet', () => {
    const result = scoreCandidate({
      ...BASE,
      linkText: '',
      fileName: 'arsredovisning_2023_2024.pdf',
    });
    expect(result.suggestedFiscalYear).toBe(2024);
  });

  it('ger inget dokumenttyp/år när inget kan avgöras', () => {
    const result = scoreCandidate({
      ...BASE,
      linkText: 'Ladda ner blankett',
      fileName: 'blankett.pdf',
    });
    expect(result.suggestedDocumentType).toBeUndefined();
    expect(result.suggestedFiscalYear).toBeUndefined();
  });

  // BRF-004B: pilotkörningen mot Brf Masthugget visade filnamn som
  // "arsber2025WEBB.pdf"/"arsber2017.lag_.pdf" - vanliga kortformer som den
  // ursprungliga BRF-004-regexen missade helt.
  describe('BRF-004B: utökade namnmönster för årsredovisning', () => {
    it.each([
      ['arsber2025WEBB.pdf', 'kortform utan bindestreck/understreck'],
      ['arsber_2024.pdf', 'kortform med understreck'],
      ['arsber-2024.pdf', 'kortform med bindestreck'],
      ['årsber 2024.pdf', 'kortform med mellanslag och å'],
      ['arsberattelse-2024.pdf', 'årsberättelse, ASCII-variant'],
      ['årsberättelse-2024.pdf', 'årsberättelse, svensk stavning'],
      ['verksamhetsberattelse.pdf', 'verksamhetsberättelse, ASCII-variant'],
      ['verksamhetsberättelse.pdf', 'verksamhetsberättelse, svensk stavning'],
      ['arsred-24.pdf', 'kortformen arsred'],
    ])('identifierar "%s" (%s) som ANNUAL_REPORT', (fileName) => {
      const result = scoreCandidate({ ...BASE, linkText: '', fileName });
      expect(result.suggestedDocumentType).toBe(DocumentType.ANNUAL_REPORT);
    });

    it('påverkas inte av bindestreck/understreck/mellanslag mellan nyckelord och årtal', () => {
      const withHyphen = scoreCandidate({
        ...BASE,
        fileName: 'arsredovisning-2025.pdf',
      });
      const withUnderscore = scoreCandidate({
        ...BASE,
        fileName: 'arsredovisning_2025.pdf',
      });
      const withSpace = scoreCandidate({
        ...BASE,
        fileName: 'arsredovisning 2025.pdf',
      });
      for (const r of [withHyphen, withUnderscore, withSpace]) {
        expect(r.suggestedDocumentType).toBe(DocumentType.ANNUAL_REPORT);
        expect(r.suggestedFiscalYear).toBe(2025);
      }
    });
  });

  // BRF-004B: bugg hittad under piloten mot HSB Brf Korndahl - filnamnet
  // "Arsredovisning-220101-221231.pdf" (ett datumintervall 2022-01-01–
  // 2022-12-31) fick tidigare det HELT FELAKTIGA årtalet 2010, eftersom en
  // enkel /20\d{2}/-regex även matchade siffror MITT I ett längre tal.
  describe('BRF-004B: fristående årtal (inte mitt i en längre sifferföljd)', () => {
    it('extraherar INGET årtal ur ett datumintervall-filnamn (220101-221231)', () => {
      const result = scoreCandidate({
        ...BASE,
        linkText: '',
        fileName: 'Arsredovisning-220101-221231.pdf',
      });
      // Viktigast: INTE 2010 (den tidigare buggen).
      expect(result.suggestedFiscalYear).not.toBe(2010);
      expect(result.suggestedFiscalYear).toBeUndefined();
    });

    it('extraherar fortfarande ett fristående, korrekt årtal normalt', () => {
      const result = scoreCandidate({
        ...BASE,
        linkText: '',
        fileName: 'Arsredovisning-2022.pdf',
      });
      expect(result.suggestedFiscalYear).toBe(2022);
    });
  });

  describe('BRF-004B: exponerade råsignaler för identitetsevidens', () => {
    it('hasOrgNumberOnPage är true när org.nr matchar i sidtexten', () => {
      const result = scoreCandidate({
        ...BASE,
        pageTextSnippet: 'Org.nr 757200-9186',
      });
      expect(result.hasOrgNumberOnPage).toBe(true);
    });

    it('hasOrgNumberOnPage är false när inget org.nr förekommer', () => {
      const result = scoreCandidate({ ...BASE, organisationNumber: null });
      expect(result.hasOrgNumberOnPage).toBe(false);
    });

    it('hasBrfNameOnPage är true vid exakt namnträff', () => {
      const result = scoreCandidate({
        ...BASE,
        pageTextSnippet: 'HSB Brf Kallkällan i Göteborg',
      });
      expect(result.hasBrfNameOnPage).toBe(true);
    });
  });

  describe('BRF-020A DEL 5: detectFineDocumentCategory - kategorier utan egen DocumentType-medlem', () => {
    it('identifierar Energideklaration', () => {
      expect(detectFineDocumentCategory('energideklaration_2024.pdf')).toBe(
        'Energideklaration',
      );
    });

    it('identifierar Stämmoprotokoll', () => {
      expect(detectFineDocumentCategory('Protokoll årsstämma 2025')).toBe(
        'Stämmoprotokoll',
      );
    });

    it('identifierar Informationsblad', () => {
      expect(detectFineDocumentCategory('informationsblad-hosten.pdf')).toBe(
        'Informationsblad',
      );
    });

    it('identifierar Underhållsplan', () => {
      expect(detectFineDocumentCategory('Underhållsplan 2025-2035.pdf')).toBe(
        'Underhållsplan',
      );
    });

    it('gissar INTE en kategori för svagt/okänt underlag', () => {
      expect(detectFineDocumentCategory('dokument123.pdf')).toBeUndefined();
    });

    it('scoreCandidate exponerar fineCategory ENDAST när suggestedDocumentType saknas (ingen dubbel signalering)', () => {
      const stammoprotokoll = scoreCandidate({
        ...BASE,
        linkText: 'Stämmoprotokoll 2025',
        fileName: 'stammoprotokoll-2025.pdf',
      });
      expect(stammoprotokoll.suggestedDocumentType).toBeUndefined();
      expect(stammoprotokoll.fineCategory).toBe('Stämmoprotokoll');

      const annualReport = scoreCandidate({
        ...BASE,
        linkText: 'Årsredovisning 2025',
        fileName: 'arsredovisning_2025.pdf',
      });
      expect(annualReport.suggestedDocumentType).toBe(
        DocumentType.ANNUAL_REPORT,
      );
      expect(annualReport.fineCategory).toBeUndefined();
    });
  });

  describe('BRF-026A DEL 3/13: MANAGEMENT_REPORT - egen dokumenttyp, men ANNUAL_REPORT vinner alltid vid konflikt', () => {
    it('en fristående förvaltningsberättelse-länk klassificeras MANAGEMENT_REPORT', () => {
      expect(detectDocumentType('forvaltningsberattelse-2025.pdf')).toBe(
        DocumentType.MANAGEMENT_REPORT,
      );
      expect(detectDocumentType('Förvaltningsberättelse 2025')).toBe(
        DocumentType.MANAGEMENT_REPORT,
      );
    });

    it('DEL 13: en text som nämner BÅDA orden klassificeras ALLTID ANNUAL_REPORT, aldrig MANAGEMENT_REPORT', () => {
      expect(
        detectDocumentType(
          'Årsredovisning med förvaltningsberättelse 2025.pdf',
        ),
      ).toBe(DocumentType.ANNUAL_REPORT);
    });

    it('containsManagementReportKeyword känner igen kortformer utan diakritiska tecken', () => {
      expect(
        containsManagementReportKeyword('forvaltningsberattelse.pdf'),
      ).toBe(true);
      expect(containsManagementReportKeyword('en helt vanlig sida')).toBe(
        false,
      );
    });

    it('scoreCandidate ger MANAGEMENT_REPORT samma icke-ANNUAL_REPORT-poängbonus som övriga typer', () => {
      const result = scoreCandidate({
        ...BASE,
        linkText: 'Förvaltningsberättelse',
        fileName: 'forvaltningsberattelse-2025.pdf',
      });
      expect(result.suggestedDocumentType).toBe(DocumentType.MANAGEMENT_REPORT);
    });
  });
});

describe('looksLikeDocumentLinkText (BRF-140 STEG 7)', () => {
  it('känner igen redan kända årsredovisnings-/förvaltningsberättelsenyckelord', () => {
    expect(looksLikeDocumentLinkText('Årsredovisning 2025')).toBe(true);
    expect(looksLikeDocumentLinkText('forvaltningsberattelse.pdf')).toBe(true);
  });

  it('känner igen generella dokumentord även utan .pdf-filändelse', () => {
    expect(looksLikeDocumentLinkText('Ladda ner dokumentet /Fil/12345')).toBe(
      true,
    );
    expect(looksLikeDocumentLinkText('Download /document/89211')).toBe(true);
    expect(looksLikeDocumentLinkText('Bilaga: Energideklaration')).toBe(true);
    expect(looksLikeDocumentLinkText('Stadgar 2024')).toBe(true);
  });

  it('"fil"/"file" kräver ordgräns - matchar inte som substräng i orelaterade ord', () => {
    expect(looksLikeDocumentLinkText('/Fil/16393349')).toBe(true);
    expect(looksLikeDocumentLinkText('Min profil')).toBe(false);
    expect(looksLikeDocumentLinkText('Familjesida')).toBe(false);
  });

  it('en neutral, icke-dokumentrelaterad länk ger ingen träff', () => {
    expect(looksLikeDocumentLinkText('Visa bostad /objekt/12345')).toBe(false);
    expect(looksLikeDocumentLinkText('')).toBe(false);
  });
});

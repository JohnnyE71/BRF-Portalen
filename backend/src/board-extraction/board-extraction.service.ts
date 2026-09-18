import {
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import {
  extractAnnualReportBoardMembers,
  AnnualReportBoardMember,
} from './annual-report-board-extractor';
import {
  extractSharedBoardContacts,
  SharedBoardContact,
} from './annual-report-contact-extractor';
import { createDocumentTextSource } from './provenance/document-text-source';
import { extractPlausibleYears } from '../document-discovery/providers/candidate-scoring';
import { computePersonKey } from '../external-sources/board-member-identity';
import {
  BrfContactCategory,
  DataQuality,
  DocumentStatus,
  DocumentType,
  VerificationStatus,
} from '../../generated/prisma/client';

export interface BoardExtractionResult {
  documentId: string;
  reportingYear: number | null;
  sectionFound: boolean;
  pageNumber: number | null;
  membersFound: number;
  membersCreated: number;
  membersUpdated: number;
  contactsFound: number;
  contactsCreated: number;
  contactsUpdated: number;
}

/**
 * BRF-021B: orkestrerar styrelseextraktion från ETT redan importerat och
 * textextraherat Document (ANNUAL_REPORT). Läser BARA befintlig data
 * (Document/DocumentText, skapade av BRF-003/BRF-004-pipelinen) - startar
 * ALDRIG en egen hämtning/import. Skriver BoardMember-rader med
 * `documentId` satt (fältet fanns redan förberett i schemat, se BRF-015
 * DEL C-kommentaren) och en egen dataQuality/verificationStatus - ALDRIG
 * candidateStatus/reviewStatus på något annat än det denna körning
 * faktiskt skapar.
 */
@Injectable()
export class BoardExtractionService {
  constructor(private readonly prisma: PrismaService) {}

  async runForDocument(documentId: string): Promise<BoardExtractionResult> {
    const document = await this.prisma.document.findUnique({
      where: { id: documentId },
      select: {
        id: true,
        brfId: true,
        title: true,
        documentType: true,
        fiscalYear: true,
        status: true,
      },
    });
    if (!document) {
      throw new NotFoundException(
        `Document med id ${documentId} hittades inte.`,
      );
    }
    if (document.documentType !== DocumentType.ANNUAL_REPORT) {
      throw new UnprocessableEntityException(
        `Styrelseextraktion görs endast från årsredovisningar - detta dokument är av typ ${document.documentType}.`,
      );
    }

    const textAvailable =
      document.status === DocumentStatus.TEXT_EXTRACTED ||
      document.status === DocumentStatus.INDEXED;
    if (!textAvailable) {
      // DEL 6: ingen OCR-motor byggs/körs här - ett OCR_REQUIRED/
      // EXTRACTION_FAILED-dokument ger ärligt noll fynd, aldrig en gissning.
      return {
        documentId,
        reportingYear: document.fiscalYear,
        sectionFound: false,
        pageNumber: null,
        membersFound: 0,
        membersCreated: 0,
        membersUpdated: 0,
        contactsFound: 0,
        contactsCreated: 0,
        contactsUpdated: 0,
      };
    }

    const pages = await this.prisma.documentText.findMany({
      where: { documentId },
      select: { pageNumber: true, rawText: true },
      orderBy: { pageNumber: 'asc' },
    });
    const pageTexts = pages.map((p) => ({
      pageNumber: p.pageNumber,
      text: p.rawText,
    }));

    const { section, members } = extractAnnualReportBoardMembers(pageTexts);
    // BRF-044 DEL 7: styrelsens GEMENSAMMA kontaktväg söks över HELA
    // dokumentet (inte bara den lokaliserade styrelsesektionen) - se
    // annual-report-contact-extractor.ts's filkommentar för varför
    // (samma motivering som sprintuppdragets DEL 7: "sök i hela
    // dokumentet"). Körs OBEROENDE av om en styrelsesektion/några
    // styrelsemedlemmar alls hittades.
    const sharedContacts = extractSharedBoardContacts(pageTexts);

    const reportingYear =
      document.fiscalYear ??
      (section ? (extractPlausibleYears(section.text).at(-1) ?? null) : null);

    let contactsCreated = 0;
    let contactsUpdated = 0;
    for (const contact of sharedContacts) {
      const { sourceReferenceId: contactSourceReferenceId } =
        await createDocumentTextSource(this.prisma, {
          documentId: document.id,
          documentTitle: document.title,
          pageNumber: contact.pageNumber,
          excerpt: contact.evidenceText,
        });
      const wasCreated = await this.upsertSharedContactFromDocument(
        document.brfId,
        document.id,
        contactSourceReferenceId,
        contact,
      );
      if (wasCreated) contactsCreated += 1;
      else contactsUpdated += 1;
    }

    if (!section || members.length === 0) {
      return {
        documentId,
        reportingYear,
        sectionFound: section !== null,
        pageNumber: section?.pageNumber ?? null,
        membersFound: 0,
        membersCreated: 0,
        membersUpdated: 0,
        contactsFound: sharedContacts.length,
        contactsCreated,
        contactsUpdated,
      };
    }

    // DEL 9/11 (BRF-044-fix): en SourceReference per UNIK (sida, evidenstext)
    // - delad av de fynd som FAKTISKT kommer från samma sektion, men ALDRIG
    // slagen ihop över olika sektioner. `extractAnnualReportBoardMembers()`
    // lokaliserar i allmänhet FLERA sektioner per dokument (t.ex. en tidig
    // "16 Val av styrelseledamöter och suppleanter..."-agendapunkt PLUS den
    // faktiska namnlistan senare i dokumentet) - att (som tidigare) bygga EN
    // enda SourceReference från `sections[0]` gav ett konkret, verifierat
    // FEL: medlemmar som faktiskt hittades i en SENARE sektion fick ett
    // evidensutdrag från EN HELT ANNAN, orelaterad sektion (upptäckt under
    // DEL 11:s precisionsgranskning - Brf Askungen 1:s "Annette Linton"/
    // "Fanny Linton" och HSB Brf Betels "Ingrid Bexell Hultén"/"Bo Hallblom"
    // fick alla en agendapunkts-text som INTE ens innehöll deras namn).
    // `member.pageNumber`/`member.evidenceText` är REDAN korrekta per fynd
    // (satta i respektive extraktionssteg i annual-report-board-extractor.ts)
    // - denna grupp­ering återanvänder dem istället för det globala
    // `section`-objektet, som nu bara används för `reportingYear`-gissningen
    // ovan (den behöver inte peka på RÄTT sektion - vilket år som helst i
    // dokumentet duger som fallback när `Document.fiscalYear` saknas).
    const sourceReferenceIdByKey = new Map<string, string>();
    let created = 0;
    let updated = 0;
    for (const member of members) {
      const key = `${member.pageNumber}|${member.evidenceText}`;
      let sourceReferenceId = sourceReferenceIdByKey.get(key);
      if (!sourceReferenceId) {
        const created2 = await createDocumentTextSource(this.prisma, {
          documentId: document.id,
          documentTitle: document.title,
          pageNumber: member.pageNumber,
          excerpt: member.evidenceText,
        });
        sourceReferenceId = created2.sourceReferenceId;
        sourceReferenceIdByKey.set(key, sourceReferenceId);
      }
      const wasCreated = await this.upsertBoardMemberFromDocument(
        document.brfId,
        document.id,
        reportingYear,
        sourceReferenceId,
        member,
      );
      if (wasCreated) created += 1;
      else updated += 1;
    }

    return {
      documentId,
      reportingYear,
      sectionFound: true,
      pageNumber: section.pageNumber,
      membersFound: members.length,
      membersCreated: created,
      membersUpdated: updated,
      contactsFound: sharedContacts.length,
      contactsCreated,
      contactsUpdated,
    };
  }

  /**
   * DEL 13: idempotensnyckeln för ett dokumentbaserat fynd är (brfId,
   * documentId, role, namn, reportingYear) - MEDVETET en annan nyckel än
   * BoardContactService.upsertBoardMember()s webbcrawl-nyckel (brfId, role,
   * namn), som saknar en årsdimension. Detta är exakt vad som gör att flera
   * års årsredovisningar kan importeras utan att skriva över varandra
   * (DEL 12) - en 2024-rad och en 2025-rad för SAMMA person/roll blir två
   * separata rader, inte en uppdatering av samma rad.
   */
  private async upsertBoardMemberFromDocument(
    brfId: string,
    documentId: string,
    reportingYear: number | null,
    sourceReferenceId: string,
    member: AnnualReportBoardMember,
  ): Promise<boolean> {
    const existing = await this.prisma.boardMember.findFirst({
      where: {
        brfId,
        documentId,
        role: member.role,
        reportingYear,
        name: { equals: member.name, mode: 'insensitive' },
      },
    });
    if (existing) {
      // Omkörning av SAMMA dokument - uppdatera bara att fyndet bekräftats
      // igen, aldrig namnet (samma princip som BoardContactService).
      // email/phone (BRF-044 DEL 7) uppdateras liksom roleSourceText - de
      // är, precis som roleSourceText, ett rått extraktionsresultat från
      // SAMMA dokument, inte en användargranskad uppgift (till skillnad
      // från `name`, som aldrig skrivs över här).
      await this.prisma.boardMember.update({
        where: { id: existing.id },
        data: {
          lastObservedAt: new Date(),
          sourceReferenceId,
          roleSourceText: member.roleSourceText,
          email: member.email ?? existing.email,
          phone: member.phone ?? existing.phone,
        },
      });
      return false;
    }

    await this.prisma.boardMember.create({
      data: {
        brfId,
        documentId,
        name: member.name,
        role: member.role,
        // BRF-144: satt EN gång vid skapande, samma konvention som
        // BoardContactService (namnet ändras aldrig på en befintlig rad).
        personKey: computePersonKey(member.name),
        roleSourceText: member.roleSourceText,
        email: member.email ?? null,
        phone: member.phone ?? null,
        reportingYear,
        dataQuality: DataQuality.INFERRED,
        verificationStatus: VerificationStatus.UNVERIFIED,
        sourceReferenceId,
      },
    });
    return true;
  }

  /**
   * BRF-044 DEL 7: idempotensnyckeln för en dokumentbaserad DELAD
   * styrelsekontakt är (brfId, documentId, category, role, email, phone) -
   * samma dokument+samma exakta kontaktuppgift ska inte skapa dubbletter vid
   * omkörning. `BrfContact` saknar en `reportingYear`-kolumn (till skillnad
   * från BoardMember) - årskontexten är, när den någonsin behövs, redan
   * åtkomlig via den befintliga `documentId` -> `Document.fiscalYear`-
   * relationen (samma princip som projektet redan tillämpar: lägg inte till
   * en ny kolumn när en befintlig relation redan svarar på frågan).
   */
  private async upsertSharedContactFromDocument(
    brfId: string,
    documentId: string,
    sourceReferenceId: string,
    contact: SharedBoardContact,
  ): Promise<boolean> {
    const existing = await this.prisma.brfContact.findFirst({
      where: {
        brfId,
        documentId,
        category:
          contact.category === 'BOARD_ROLE'
            ? BrfContactCategory.BOARD_ROLE
            : BrfContactCategory.BRF_GENERAL,
        role: contact.role,
        email: contact.email,
        phone: contact.phone,
      },
    });
    if (existing) {
      await this.prisma.brfContact.update({
        where: { id: existing.id },
        data: { lastObservedAt: new Date(), sourceReferenceId },
      });
      return false;
    }

    await this.prisma.brfContact.create({
      data: {
        brfId,
        documentId,
        category:
          contact.category === 'BOARD_ROLE'
            ? BrfContactCategory.BOARD_ROLE
            : BrfContactCategory.BRF_GENERAL,
        role: contact.role,
        email: contact.email,
        phone: contact.phone,
        dataQuality: DataQuality.INFERRED,
        verificationStatus: VerificationStatus.UNVERIFIED,
        sourceReferenceId,
      },
    });
    return true;
  }
}

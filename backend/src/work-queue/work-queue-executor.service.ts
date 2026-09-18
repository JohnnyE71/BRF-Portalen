import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
  UnprocessableEntityException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { BrfCompletenessService } from '../brf/brf-completeness.service';
import { computeBrfCompleteness } from '../brf/brf-completeness';
import { isActionStillApplicable } from '../brf/brf-recommended-action';
import { DocumentDiscoveryService } from '../document-discovery/document-discovery.service';
import { OcrService, OcrRunResult } from '../ocr/ocr.service';
import { BoardExtractionService } from '../board-extraction/board-extraction.service';
import { BoardObservationService } from '../board-extraction/board-observation.service';
import { ExternalSourcesService } from '../external-sources/external-sources.service';
import { BoardContactService } from '../external-sources/board-contact.service';
import {
  BrfWorkItem,
  BrfWorkItemActionType,
  Prisma,
} from '../../generated/prisma/client';

/**
 * BRF-022C DEL 16: EXAKT dessa fem action-typer får exekveras maskinellt -
 * se filkommentaren nedan för varför övriga fyra medvetet INTE routas
 * till någon adapter.
 *
 * BRF-024E1 DEL 22/23 - undersökt och MEDVETET INTE ändrat: `FIND_WEBSITE`/
 * `FIND_ANNUAL_REPORT` anropar `ExternalSourcesService.runDiscovery()`/
 * `DocumentDiscoveryService.runDiscovery()` - INGENDERA känner till
 * den externa sökmotor-integrationens tjänster eller providertoken (se
 * konstruktorn nedan: inga sådana beroenden injiceras - verifierat av en
 * egen källkodsvakt, work-queue-executor.search-budget-guard.spec.ts).
 * Denna exekverare kan alltså STRUKTURELLT INTE spendera betald extern
 * sökbudget, oavsett vilken `BrfActionType` som körs - en riktig
 * kostnadsgate (en mänsklig bekräftelsedialog FÖRE varje betalt anrop)
 * finns bara i webb-/dokumentdiscoveryns egna UI-flöden, INTE i
 * arbetsköns enkla, redan-bekräftade "starta"-flöde. Att koppla
 * `FIND_WEBSITE`/`FIND_ANNUAL_REPORT` till den nya, billigare pipelinen
 * (BRF-024E1) hade krävt att bygga en kostnadsgate IN i exekveraren -
 * uttryckligen INTE gjort denna sprint (DEL 23: "Ingen auto-kedjning
 * mellan betalda steg"). Om detta någonsin ändras måste en kostnadsgate
 * byggas FÖRST - annars kan ett enda "Starta"-klick i Arbetskön tysta
 * spendera extern sökbudget utan att någon människa sett en
 * kostnadsdialog.
 */
export const EXECUTABLE_ACTION_TYPES: BrfWorkItemActionType[] = [
  'FIND_ANNUAL_REPORT',
  'RUN_OCR',
  'EXTRACT_BOARD',
  'FIND_WEBSITE',
  'FIND_CONTACTS',
];

const REVIEW_ACTION_TYPES: BrfWorkItemActionType[] = [
  'REVIEW_BOARD',
  'REVIEW_CONTACTS',
  'MANUAL_REVIEW',
];

const MAX_ERROR_MESSAGE_LENGTH = 500;

function sanitizeErrorMessage(message: string): string {
  return message.length > MAX_ERROR_MESSAGE_LENGTH
    ? `${message.slice(0, MAX_ERROR_MESSAGE_LENGTH)}…`
    : message;
}

interface AdapterResult {
  outcome: 'SUCCESS' | 'NO_LONGER_APPLICABLE';
  summary: string;
  data?: Prisma.InputJsonValue;
}

/**
 * BRF-022B/022C: den kontrollerade exekveraren. Kopplar EXAKT fem av de nio
 * `BrfActionType`-värdena (BRF-022B: `FIND_ANNUAL_REPORT`/`RUN_OCR`/
 * `EXTRACT_BOARD`; BRF-022C: `FIND_WEBSITE`/`FIND_CONTACTS`) till redan
 * befintliga, oförändrade domäntjänster (`DocumentDiscoveryService`/
 * `OcrService`/`BoardExtractionService`/`ExternalSourcesService`/
 * `BoardContactService`) - ingen ny pipeline-logik, ingen dynamisk
 * reflection (explicit switch i `runAdapter()`).
 *
 * Ingen automatisk worker-loop finns - `start()`/`startBatch()` anropas
 * ENDAST från en explicit, bekräftad UI-handling (DEL 11). Sekventiell
 * exekvering (max concurrency 1, DEL 12) upprätthålls av
 * `executionChain` - en enkel, in-memory promise-kedja (medvetet INGEN
 * extern jobbkö-infrastruktur, se ARCHITECTURE.md).
 */
@Injectable()
export class WorkQueueExecutorService implements OnModuleInit {
  private readonly logger = new Logger(WorkQueueExecutorService.name);

  /**
   * DEL 12: samtliga `execute()`-anrop kedjas via denna promise, oavsett
   * hur många `start()`-anrop som kommer nästan samtidigt (t.ex. "Starta
   * valda" över flera BRF:er) - garanterar att endast EN körning pågår
   * åt gången i denna process. `execute()` kastar aldrig (se dess egen
   * try/catch) så kedjan kan aldrig fastna i ett permanent rejected-läge.
   */
  private executionChain: Promise<void> = Promise.resolve();

  constructor(
    private readonly prisma: PrismaService,
    private readonly completenessService: BrfCompletenessService,
    private readonly documentDiscovery: DocumentDiscoveryService,
    private readonly ocrService: OcrService,
    private readonly boardExtraction: BoardExtractionService,
    private readonly boardObservation: BoardObservationService,
    private readonly externalSources: ExternalSourcesService,
    private readonly boardContact: BoardContactService,
  ) {}

  /**
   * DEL 18: vid processuppstart är VARJE rad som redan står som RUNNING
   * per definition övergiven (denna process har aldrig startat den).
   * Markeras FAILED med en tydlig systemorsak - INTE tillbaka till PENDING
   * (till skillnad från t.ex. BulkDiscoveryRunItem) eftersom "Försök igen"
   * (DEL 17) redan är den avsedda, explicita vägen tillbaka in i kön.
   */
  async onModuleInit(): Promise<void> {
    const orphaned = await this.prisma.brfWorkItem.findMany({
      where: { status: 'RUNNING' },
      select: { id: true },
    });
    for (const { id } of orphaned) {
      await this.prisma.brfWorkItem.update({
        where: { id },
        data: {
          status: 'FAILED',
          finishedAt: new Date(),
          errorMessage: 'Backend startades om medan jobbet kördes.',
        },
      });
      this.logger.warn(
        `BrfWorkItem ${id} var RUNNING vid uppstart - markerad FAILED (systemorsak, se DEL 18).`,
      );
    }
  }

  /**
   * DEL 9/10: statisk kontroll (oberoende av BRF:ens data) - kastar
   * OMEDELBART och tydligt istället för att tyst köa något som aldrig kan
   * exekveras. Kallas från `start()` INNAN något kedjas.
   */
  private assertExecutable(actionType: BrfWorkItemActionType): void {
    if (EXECUTABLE_ACTION_TYPES.includes(actionType)) return;
    if (REVIEW_ACTION_TYPES.includes(actionType)) {
      throw new UnprocessableEntityException(
        'Åtgärden kräver manuell granskning.',
      );
    }
    throw new UnprocessableEntityException(
      'Åtgärden kan inte köras automatiskt av arbetskön i denna sprint (BRF-022B).',
    );
  }

  /**
   * DEL 11/13: svarar snabbt - lägger bara till körningen i
   * `executionChain` utan att invänta den. `assertExecutable`/status-
   * kontrollen sker HÄR (synkront, före kedjning) så ett ogiltigt
   * startförsök ger ett omedelbart, tydligt HTTP-fel istället för att
   * tyst hamna i kön och misslyckas långt senare.
   */
  async start(id: string): Promise<{ queued: true; item: BrfWorkItem }> {
    const item = await this.prisma.brfWorkItem.findUnique({ where: { id } });
    if (!item) {
      throw new NotFoundException(`Arbetspost med id ${id} hittades inte.`);
    }
    if (item.status !== 'PENDING') {
      throw new ConflictException('Endast väntande arbetsposter kan startas.');
    }
    this.assertExecutable(item.actionType);

    this.executionChain = this.executionChain.then(() => this.execute(id));
    return { queued: true, item };
  }

  /**
   * DEL 12: "Starta valda" - varje `start()` validerar och kedjar snabbt
   * (ingen väntar på faktisk körning), så denna loop returnerar nästan
   * omedelbart även för flera valda BRF:er. En ogiltig post (fel status,
   * icke-exekverbar action) hoppas över med en läsbar anledning - stoppar
   * ALDRIG resten av batchen (samma princip som `createBatch()`, BRF-022A).
   */
  async startBatch(
    ids: string[],
  ): Promise<{ queued: number; rejected: { id: string; reason: string }[] }> {
    let queued = 0;
    const rejected: { id: string; reason: string }[] = [];
    for (const id of ids) {
      try {
        await this.start(id);
        queued += 1;
      } catch (err) {
        rejected.push({ id, reason: (err as Error).message });
      }
    }
    return { queued, rejected };
  }

  /**
   * DEL 2/3/4: den fullständiga orkestreringen för EN arbetspost.
   * Kastar ALDRIG (fångar allt internt) - annars skulle `executionChain`
   * fastna permanent rejected och aldrig köra något mer.
   */
  private async execute(id: string): Promise<void> {
    try {
      const item = await this.prisma.brfWorkItem.findUnique({ where: { id } });
      // Posten kan ha avbrutits (cancel) eller redan hanterats av ett
      // tidigare varv sedan den kedjades - inget att göra, inget fel.
      if (!item || item.status !== 'PENDING') return;

      const inputs = await this.completenessService.computeInputsForBrfIds([
        item.brfId,
      ]);
      const input = inputs.get(item.brfId);
      if (!input) return; // BRF:en hittades inte (extremt osannolikt) - rör inte posten

      const { steps } = computeBrfCompleteness(input);
      const stillApplicable = isActionStillApplicable(
        input,
        steps,
        item.actionType,
      );

      if (!stillApplicable) {
        // DEL 4: INTE ett fel - en atomisk villkorad övergång direkt
        // PENDING -> COMPLETED (ingen RUNNING-fas för ett jobb som aldrig
        // faktiskt kördes).
        await this.prisma.brfWorkItem.updateMany({
          where: { id, status: 'PENDING' },
          data: {
            status: 'COMPLETED',
            finishedAt: new Date(),
            resultOutcome: 'NO_LONGER_APPLICABLE',
            resultSummary:
              'Åtgärden är inte längre nödvändig - BRF:ens data har ändrats sedan posten lades i kön.',
          },
        });
        return;
      }

      // DEL 3: atomisk claim - denna UPDATE ... WHERE status='PENDING'
      // garanteras av Postgres radlås att bara EN samtidig transaktion kan
      // vinna (den andra ser 0 påverkade rader eftersom status redan
      // ändrats när dess WHERE-villkor omprövas).
      const claim = await this.prisma.brfWorkItem.updateMany({
        where: { id, status: 'PENDING' },
        data: { status: 'RUNNING', startedAt: new Date() },
      });
      if (claim.count === 0) return; // en annan claim vann kapplöpningen

      try {
        const result = await this.runAdapter(id, item.brfId, item.actionType);
        await this.prisma.brfWorkItem.update({
          where: { id },
          data: {
            status: 'COMPLETED',
            finishedAt: new Date(),
            resultOutcome: result.outcome,
            resultSummary: result.summary,
            resultData: result.data ?? Prisma.JsonNull,
          },
        });
      } catch (err) {
        // DEL 16: ett fel i EN post påverkar aldrig andra poster - fångas
        // här, inom denna posts egen try/catch, inte på executionChain-nivå.
        this.logger.error(
          `BrfWorkItem ${id} (${item.actionType}) misslyckades: ${(err as Error).message}`,
          (err as Error).stack,
        );
        await this.prisma.brfWorkItem.update({
          where: { id },
          data: {
            status: 'FAILED',
            finishedAt: new Date(),
            errorMessage: sanitizeErrorMessage((err as Error).message),
          },
        });
      }
    } catch (outerErr) {
      // Fel i själva orkestreringen (t.ex. ett databasfel vid claim-steget,
      // innan posten ens är RUNNING) - logga men kasta ALDRIG vidare, se
      // klasskommentaren om varför executionChain måste förbli oskadad.
      this.logger.error(
        `Oväntat fel vid körning av arbetspost ${id}: ${(outerErr as Error).message}`,
        (outerErr as Error).stack,
      );
    }
  }

  /** DEL 2: explicit switch/map-routing - ingen dynamisk reflection. */
  private async runAdapter(
    workItemId: string,
    brfId: string,
    actionType: BrfWorkItemActionType,
  ): Promise<AdapterResult> {
    switch (actionType) {
      case 'FIND_ANNUAL_REPORT':
        return this.runFindAnnualReport(brfId);
      case 'RUN_OCR':
        return this.runOcrAdapter(workItemId, brfId);
      case 'EXTRACT_BOARD':
        return this.runExtractBoard(brfId);
      case 'FIND_WEBSITE':
        return this.runFindWebsite(brfId);
      case 'FIND_CONTACTS':
        return this.runFindContacts(brfId);
      default:
        // Kan aldrig nås i praktiken - assertExecutable() stoppar redan
        // alla andra actionTypes innan en post ens kedjas. Kvar som ett
        // explicit skydd mot en framtida enum-utökning som glömmer denna switch.
        throw new Error(
          `Ingen exekveringsadapter finns för actionType ${actionType}.`,
        );
    }
  }

  /**
   * DEL 6: LETAR bara - återanvänder document-discovery-servicen
   * OFÖRÄNDRAD. Skapar (via den tjänsten) endast `DocumentCandidate`-rader
   * som väntar på mänsklig granskning - godkänner/importerar/OCR:ar/
   * extraherar ALDRIG automatiskt. 0 fynd är ett giltigt, framgångsrikt
   * resultat.
   */
  private async runFindAnnualReport(brfId: string): Promise<AdapterResult> {
    const run = await this.documentDiscovery.runDiscovery(brfId);
    const candidates = await this.prisma.documentCandidate.findMany({
      where: { brfId, suggestedDocumentType: 'ANNUAL_REPORT' },
      select: { id: true, status: true, identityConfidence: true },
    });
    const pendingCount = candidates.filter(
      (c) => c.status === 'PENDING',
    ).length;
    const conflictCount = candidates.filter(
      (c) => c.identityConfidence === 'CONFLICT',
    ).length;

    const summary =
      candidates.length === 0
        ? `Inga årsredovisningskandidater hittades (${run.candidatesFound} kandidat(er) av annan typ totalt).`
        : `${candidates.length} årsredovisningskandidat(er) hittade, ${pendingCount} väntar på granskning${
            conflictCount > 0 ? `, ${conflictCount} med identitetskonflikt` : ''
          }.`;

    return {
      outcome: 'SUCCESS',
      summary,
      data: {
        discoveryRunId: run.id,
        candidatesFoundTotal: run.candidatesFound,
        annualReportCandidateIds: candidates.map((c) => c.id),
      },
    };
  }

  /**
   * DEL 7: återanvänder BRF-021B2:s `OcrService.runOcr()` EXAKT, oförändrad
   * bortsett från den valfria progress-callbacken (se ocr.service.ts).
   * Deterministiskt urval av dokument (DEL 7: "gissa inte") - ALLA
   * dokument som faktiskt är `OCR_REQUIRED` för denna BRF bearbetas, i
   * en fast ordning (uppladdningsdatum, sedan id) - aldrig en godtycklig
   * enda kandidat vald bland flera.
   */
  private async runOcrAdapter(
    workItemId: string,
    brfId: string,
  ): Promise<AdapterResult> {
    const documents = await this.prisma.document.findMany({
      where: { brfId, documentType: 'ANNUAL_REPORT', status: 'OCR_REQUIRED' },
      orderBy: [{ uploadedAt: 'asc' }, { id: 'asc' }],
      select: { id: true },
    });
    if (documents.length === 0) {
      return {
        outcome: 'NO_LONGER_APPLICABLE',
        summary:
          'Inget dokument kräver längre OCR - troligen redan bearbetat sedan posten lades i kön.',
      };
    }

    const results: OcrRunResult[] = [];
    for (const doc of documents) {
      const result = await this.ocrService.runOcr(
        doc.id,
        (pagesProcessed, totalPages) => {
          // DEL 14: genuin sid-för-sid-progress. Best-effort - en
          // misslyckad progress-uppdatering får ALDRIG avbryta själva OCR:en.
          this.prisma.brfWorkItem
            .update({
              where: { id: workItemId },
              data: {
                resultData: { documentId: doc.id, pagesProcessed, totalPages },
              },
            })
            .catch(() => undefined);
        },
      );
      results.push(result);
    }

    const totalPagesProcessed = results.reduce(
      (sum, r) => sum + r.pagesProcessed,
      0,
    );
    const totalPagesWithText = results.reduce(
      (sum, r) => sum + r.pagesWithText,
      0,
    );
    const confidences = results
      .map((r) => r.averageConfidence)
      .filter((c): c is number => c !== null);
    const avgConfidence =
      confidences.length > 0
        ? confidences.reduce((a, b) => a + b, 0) / confidences.length
        : null;
    const confidenceText =
      avgConfidence !== null
        ? `, ${avgConfidence.toFixed(1)} % genomsnittlig konfidens`
        : '';

    const summary =
      documents.length === 1
        ? `${totalPagesWithText}/${totalPagesProcessed} sidor OCR-behandlade${confidenceText}.`
        : `${documents.length} dokument OCR-behandlade (${totalPagesWithText}/${totalPagesProcessed} sidor${confidenceText}).`;

    return {
      outcome: 'SUCCESS',
      summary,
      data: {
        documentIds: documents.map((d) => d.id),
        pagesProcessed: totalPagesProcessed,
        pagesWithText: totalPagesWithText,
        averageConfidence: avgConfidence,
        warnings: results.flatMap((r) => r.warnings),
      },
    };
  }

  /**
   * DEL 8: återanvänder BRF-021B/B3:s `BoardExtractionService.runForDocument()`
   * EXAKT oförändrad - samtliga säkerhetsregler (nivå 1/2, ingen
   * rollinferens, revisor exkluderas, evidence+pageNumber, reportingYear,
   * UNVERIFIED) gäller alltså fortfarande OFÖRÄNDRAT. Verifierar ALDRIG
   * automatiskt. Bearbetar deterministiskt ALLA textextraherade
   * årsredovisningar (idempotent per dokument - en omkörning uppdaterar
   * bara `lastObservedAt`, skapar aldrig dubbletter).
   */
  private async runExtractBoard(brfId: string): Promise<AdapterResult> {
    const documents = await this.prisma.document.findMany({
      where: {
        brfId,
        documentType: 'ANNUAL_REPORT',
        status: { in: ['TEXT_EXTRACTED', 'INDEXED'] },
      },
      orderBy: [{ uploadedAt: 'asc' }, { id: 'asc' }],
      select: { id: true },
    });
    if (documents.length === 0) {
      return {
        outcome: 'NO_LONGER_APPLICABLE',
        summary:
          'Ingen textextraherad årsredovisning finns längre att extrahera styrelse ur.',
      };
    }

    // BRF-114 (hardening) §24: arbetskön går via observationsextraktionen -
    // ExtractedFinding (granskningsunderlag), ALDRIG canonical BoardMember.
    // Det äldre `BoardExtractionService.runForDocument()` (UNVERIFIED
    // BoardMember-rader) används inte längre härifrån.
    let observationsFound = 0;
    let findingsCreated = 0;
    let excludedFound = 0;
    for (const doc of documents) {
      const r = await this.boardObservation.runForDocument(doc.id);
      observationsFound += r.membersFound;
      findingsCreated += r.findingsCreated;
      excludedFound += r.excludedFound;
    }

    const summary =
      observationsFound === 0
        ? `Ingen styrelsesektion identifierades i ${documents.length} genomsökt(a) dokument.`
        : `${observationsFound} styrelseobservation(er) hittades (${findingsCreated} nya, ${excludedFound} icke-styrelseroller exkluderade) - granskning krävs innan något blir styrelse${
            documents.length > 1
              ? ` (${documents.length} dokument bearbetade)`
              : ''
          }.`;

    return {
      outcome: 'SUCCESS',
      summary,
      data: {
        documentIds: documents.map((d) => d.id),
        membersFound: observationsFound,
        findingsCreated,
        excludedFound,
        membersCreated: 0,
        membersUpdated: 0,
      },
    };
  }

  /**
   * BRF-022C DEL 2: återanvänder `ExternalSourcesService.runDiscovery()`
   * EXAKT oförändrad. Denna tjänst "söker" INTE via en extern sökmotor
   * (CLAUDE.md §2 - ingen sådan integration finns) - den kontrollerar
   * BRF:ens redan kända `website`-fält (om satt) och skapar/uppdaterar EN
   * `ExternalSourceCandidate` med en genuin identitetsbedömning. Ingen
   * automatisk godkännande, ingen skrivning till `Brf.website`, ingen
   * identity-bypass. 0 fynd (BRF:en saknar en känd webbadress att
   * kontrollera) är ett giltigt, framgångsrikt resultat.
   */
  private async runFindWebsite(brfId: string): Promise<AdapterResult> {
    const run = await this.externalSources.runDiscovery(brfId);
    const candidates = await this.prisma.externalSourceCandidate.findMany({
      where: { brfId, kind: 'BRF_WEBSITE' },
      select: { id: true, status: true, identityConfidence: true },
    });
    const conflicts = candidates.filter(
      (c) => c.identityConfidence === 'CONFLICT',
    ).length;

    const summary =
      candidates.length === 0
        ? 'Ingen webbplats kunde kontrolleras - BRF:en saknar en känd webbadress att verifiera.'
        : `${candidates.length} webbplatskandidat(er) kontrollerade${
            conflicts > 0 ? `, ${conflicts} med identitetskonflikt` : ''
          }.`;

    return {
      outcome: 'SUCCESS',
      summary,
      data: {
        discoveryRunId: run.id,
        candidatesFoundTotal: run.candidatesFound,
        candidateIds: candidates.map((c) => c.id),
        identityConflicts: conflicts,
      },
    };
  }

  /**
   * BRF-022C DEL 3/9: återanvänder BRF-021C:s `BoardContactService.
   * runSearch()` EXAKT oförändrad - söker ENDAST i redan
   * APPROVED/CRAWLED `ExternalSourceCandidate`-rader, letar ALDRIG efter
   * nya webbplatser på egen hand. Precondition (DEL 9, även revaliderad
   * av `isActionStillApplicable()` innan denna adapter ens nås) är att en
   * sådan källa faktiskt finns - annars NO_LONGER_APPLICABLE, aldrig ett
   * fabricerat "0 fynd". Kategorierna (BRF_GENERAL/BOARD_ROLE/
   * personkontakt-på-BoardMember/MANAGING_AGENT) hålls isär genom att
   * räkna raderna som FAKTISKT rördes (`lastObservedAt` satt av
   * `BoardContactService` självt vid varje ny ELLER ombekräftad träff)
   * under just denna körning - ingen ändring av den tjänsten krävdes.
   */
  private async runFindContacts(brfId: string): Promise<AdapterResult> {
    const searchableSourceCount =
      await this.prisma.externalSourceCandidate.count({
        where: { brfId, status: { in: ['APPROVED', 'CRAWLED'] } },
      });
    if (searchableSourceCount === 0) {
      return {
        outcome: 'NO_LONGER_APPLICABLE',
        summary:
          'Ingen godkänd/crawlad källa finns längre att söka kontaktuppgifter i.',
      };
    }

    const searchStartedAt = new Date();
    const run = await this.boardContact.runSearch(brfId);

    const [boardMembersTouched, contactsByCategory] = await Promise.all([
      this.prisma.boardMember.count({
        where: {
          brfId,
          documentId: null,
          lastObservedAt: { gte: searchStartedAt },
        },
      }),
      this.prisma.brfContact.groupBy({
        by: ['category'],
        where: { brfId, lastObservedAt: { gte: searchStartedAt } },
        _count: { _all: true },
      }),
    ]);
    const countFor = (category: string) =>
      contactsByCategory.find((c) => c.category === category)?._count._all ?? 0;
    const general = countFor('BRF_GENERAL');
    const role = countFor('BOARD_ROLE');
    const agent = countFor('MANAGING_AGENT');

    const parts: string[] = [];
    if (boardMembersTouched > 0)
      parts.push(`${boardMembersTouched} styrelseperson(er)`);
    if (general > 0) parts.push(`${general} föreningskontakt(er)`);
    if (role > 0) parts.push(`${role} rollkontakt(er)`);
    if (agent > 0) parts.push(`${agent} förvaltarkontakt(er)`);

    const summary =
      parts.length === 0
        ? 'Inga nya eller bekräftade kontaktuppgifter hittades i de sökta källorna.'
        : `Hittade/bekräftade: ${parts.join(', ')}.`;

    return {
      outcome: 'SUCCESS',
      summary,
      data: {
        searchRunId: run.id,
        boardMembersFound: run.boardMembersFound,
        contactsFound: run.contactsFound,
        byCategory: { general, role, agent },
      },
    };
  }
}

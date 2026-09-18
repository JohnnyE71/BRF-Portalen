import 'dotenv/config';
import { writeFileSync } from 'node:fs';
import { PrismaService } from '../../prisma/prisma.service';
import {
  extractPropertyFacts,
  extractPropertyDesignations,
  hasAnyPropertyFact,
} from '../property-facts-extractor';

/**
 * BRF-128 STEG 9 — READ-ONLY förhandsgranskning av en fullständig
 * PROPERTY_FACTS_MENTION-omkörning mot HELA det redan importerade
 * årsredovisningsbeståndet. Skriver INGET till databasen - beräknar bara,
 * PER SIDA, samma dedup-nyckel (`${findingType}::${pageNumber}::${dedupKind}`)
 * som `AnnualReportExtractionService.analyzeAndPersist()` faktiskt använder,
 * och rapporterar vilka nycklar som INTE redan finns (dvs skulle bli NYA
 * findings om den riktiga, redan befintliga extraktionsvägen kördes).
 *
 * Ingen egen persistenslogik - endast de redan testade, rena funktionerna
 * `extractPropertyFacts()`/`extractPropertyDesignations()` återanvänds.
 * Den faktiska skrivningen (om kvalitetsgrinden godkänner) görs ALLTID av
 * den riktiga `AnnualReportExtractionService.analyzeAndPersist()` - denna
 * fil är uteslutande en förhandsanalys.
 */

async function main(): Promise<void> {
  console.log(
    '=== BRF-128 STEG 9: READ-ONLY re-extraction preview (0 databasskrivningar) ===',
  );
  const prisma = new PrismaService();
  await prisma.$connect();

  try {
    const documents = await prisma.document.findMany({
      where: { documentType: 'ANNUAL_REPORT', status: 'TEXT_EXTRACTED' },
      select: { id: true, brfId: true },
    });
    console.log(`DOCUMENTS_TARGETED: ${documents.length}`);

    let documentsScanned = 0;
    let documentsWithUsableText = 0;
    let documentsWithoutUsableText = 0;
    let existingPropertyMentions = 0;
    let rawMentionsAfterReextraction = 0;
    let newRawMentions = 0;
    let newStrongMentions = 0;
    const brfWithNewStrong = new Set<string>();

    const perRuleYield: Record<string, number> = {
      FASTIGHETSBETECKNING_TABLE: 0,
      LOWERCASE_LABEL: 0,
      OWNS_FASTIGHETEN: 0,
      OWNS_AND_MANAGES: 0,
      FASTIGHET_UPPLATS_AV: 0,
      HAS_DESIGNATION: 0,
      ACQUIRED_PROPERTY: 0,
      UNKNOWN_PATTERN: 0,
    };

    interface NewMentionRow {
      documentId: string;
      brfId: string;
      pageNumber: number;
      designation: string;
      isPrimary: boolean;
      matchedRule: string;
    }
    const newMentionRows: NewMentionRow[] = [];

    function classifyRule(designation: string, snippetSource: string): string {
      // Read-only heuristik för STEG 10-rapportering - matchar mot samma
      // ordning som PROPERTY_DESIGNATION_PATTERNS, används ENDAST för
      // rapportens "yield per regel" - påverkar aldrig vad som räknas som
      // ett fynd (det avgörs uteslutande av extractPropertyFacts() själv).
      const s = snippetSource.toLowerCase();
      if (/f[\s\S]{0,3}astighetsbeteckning/i.test(snippetSource)) {
        return /^fastighetsbeteckning/i.test(snippetSource.trim())
          ? 'FASTIGHETSBETECKNING_TABLE'
          : 'LOWERCASE_LABEL';
      }
      if (s.includes('äger och förvaltar')) return 'OWNS_AND_MANAGES';
      if (s.includes('äger fastigheten') || s.includes('tomträtten till'))
        return 'OWNS_FASTIGHETEN';
      if (s.includes('har beteckningen')) return 'HAS_DESIGNATION';
      if (s.includes('förvärvade')) return 'ACQUIRED_PROPERTY';
      if (/^fastighet\s+upplåts\s+av/i.test(snippetSource))
        return 'FASTIGHET_UPPLATS_AV';
      return 'UNKNOWN_PATTERN';
    }

    for (const doc of documents) {
      documentsScanned++;
      const pages = await prisma.documentText.findMany({
        where: { documentId: doc.id },
        orderBy: { pageNumber: 'asc' },
        select: { pageNumber: true, rawText: true },
      });
      if (pages.length === 0 || pages.every((p) => !p.rawText?.trim())) {
        documentsWithoutUsableText++;
        continue;
      }
      documentsWithUsableText++;

      const existing = await prisma.extractedFinding.findMany({
        where: {
          documentText: { documentId: doc.id },
          findingType: 'PROPERTY_FACTS_MENTION',
        },
        select: {
          proposedFields: true,
          documentText: { select: { pageNumber: true } },
        },
      });
      existingPropertyMentions += existing.length;
      const existingKeys = new Set<string>();
      for (const f of existing) {
        const pf = f.proposedFields as {
          additionalDesignation?: boolean;
          propertyDesignation?: string;
        } | null;
        const pageNumber = f.documentText.pageNumber;
        const kind =
          pf?.additionalDesignation === true &&
          typeof pf.propertyDesignation === 'string'
            ? `PROPERTY_DESIGNATION:${pf.propertyDesignation}`
            : 'EXPLICIT';
        existingKeys.add(`PROPERTY_FACTS_MENTION::${pageNumber}::${kind}`);
      }

      for (const page of pages) {
        const text = page.rawText ?? '';
        const property = extractPropertyFacts(text);
        if (!hasAnyPropertyFact(property)) continue;
        rawMentionsAfterReextraction++;

        const mainKey = `PROPERTY_FACTS_MENTION::${page.pageNumber}::EXPLICIT`;
        if (!existingKeys.has(mainKey)) {
          newRawMentions++;
          existingKeys.add(mainKey);
          if (property.propertyDesignation) {
            newStrongMentions++;
            brfWithNewStrong.add(doc.brfId);
            const rule = classifyRule(
              property.propertyDesignation,
              text.slice(
                Math.max(0, text.indexOf(property.propertyDesignation) - 40),
                text.indexOf(property.propertyDesignation) + 10,
              ),
            );
            perRuleYield[rule] = (perRuleYield[rule] ?? 0) + 1;
            newMentionRows.push({
              documentId: doc.id,
              brfId: doc.brfId,
              pageNumber: page.pageNumber,
              designation: property.propertyDesignation,
              isPrimary: true,
              matchedRule: rule,
            });
          }
        }

        const allDesignations = extractPropertyDesignations(text);
        for (const extra of allDesignations.slice(1)) {
          const extraKey = `PROPERTY_FACTS_MENTION::${page.pageNumber}::PROPERTY_DESIGNATION:${extra}`;
          if (existingKeys.has(extraKey)) continue;
          existingKeys.add(extraKey);
          newRawMentions++;
          newStrongMentions++;
          brfWithNewStrong.add(doc.brfId);
          perRuleYield.MULTI_PROPERTY = (perRuleYield.MULTI_PROPERTY ?? 0) + 1;
          newMentionRows.push({
            documentId: doc.id,
            brfId: doc.brfId,
            pageNumber: page.pageNumber,
            designation: extra,
            isPrimary: false,
            matchedRule: 'MULTI_PROPERTY',
          });
        }
      }
    }

    console.log(`DOCUMENTS_SCANNED: ${documentsScanned}`);
    console.log(`DOCUMENTS_WITH_USABLE_TEXT: ${documentsWithUsableText}`);
    console.log(`DOCUMENTS_WITHOUT_USABLE_TEXT: ${documentsWithoutUsableText}`);
    console.log(`EXISTING_PROPERTY_MENTIONS: ${existingPropertyMentions}`);
    console.log(
      `RAW_PROPERTY_MENTIONS_AFTER_REEXTRACTION: ${rawMentionsAfterReextraction}`,
    );
    console.log(`NEW_RAW_MENTIONS: ${newRawMentions}`);
    console.log(`NEW_STRONG_MENTIONS: ${newStrongMentions}`);
    console.log(`UNIQUE_BRF_WITH_NEW_STRONG_MENTION: ${brfWithNewStrong.size}`);
    console.log('\nYIELD PER RULE:');
    for (const [rule, count] of Object.entries(perRuleYield)) {
      if (count > 0) console.log(`  ${rule}: ${count}`);
    }

    const outputArg = process.argv.find((a) => a.startsWith('--output='));
    if (outputArg) {
      const outputPath = outputArg.slice('--output='.length);
      writeFileSync(
        outputPath,
        JSON.stringify(
          {
            documentsTargeted: documents.length,
            documentsScanned,
            documentsWithUsableText,
            documentsWithoutUsableText,
            existingPropertyMentions,
            rawMentionsAfterReextraction,
            newRawMentions,
            newStrongMentions,
            uniqueBrfWithNewStrongMention: brfWithNewStrong.size,
            perRuleYield,
            newMentionRows,
          },
          null,
          2,
        ),
      );
      console.log(`\nFullständig rapport skriven till ${outputPath}.`);
    }
    console.log('\nRESULTAT: KLART');
  } finally {
    await prisma.$disconnect();
  }
}

void main();

import * as cheerio from 'cheerio';

/**
 * Delad HTML → strukturerat-innehåll-parsning (BRF-015 DEL A/B). Byggd för
 * att återanvändas av BÅDE den generiska extraktorn och kommande
 * källspecifika connectors (DEL B) - en och samma "DOM → text/block"-
 * primitiv istället för att varje anropare gör sin egen cheerio-parsning.
 */

export interface PageLink {
  href: string;
  text: string;
}

/**
 * Ett semantiskt textblock (typiskt en <p>/<li>/<td>/rubrik). `label`, om
 * satt, kommer från en föregående <dt>/<th> - t.ex. <dt>Förvaltare</dt>
 * <dd>HSB</dd> ger block {text: "HSB", label: "Förvaltare"}. Detta ger
 * extraktorn en mycket säkrare gräns än ett godtyckligt teckenfönster i
 * hela sidans platta text.
 */
export interface ContentBlock {
  text: string;
  label?: string;
  /**
   * BRF-016 §2: `text` slår ihop ALL whitespace (inkl. radbrytningar och
   * <br>) till enkla mellanslag - bra för de flesta extraktioner, men det
   * gör en riktig radbrytning ("två personer, en per rad") omöjlig att
   * skilja från ett vanligt mellanslag mellan ord. `lines` bevarar därför
   * blockets faktiska radindelning (källans egna radbrytningar OCH <br>)
   * separat, ENDAST för namnsplittring - `text` är oförändrad och alla
   * befintliga extraktioner (RENOVATION_INFO/PARKING/MANAGING_AGENT m.fl.)
   * fortsätter använda den som tidigare. [text] om blocket bara har en rad.
   */
  lines: string[];
  /**
   * Text för varje <a>-länk INOM blocket, i dokumentordning - ger
   * namnsplittring en strukturell signal ("flera länkar under samma roll",
   * BRF-016 §2) utan att behöva gissa utifrån fri text.
   */
  linkTexts: string[];
}

export interface ParsedPageContent {
  title: string | null;
  /**
   * HELA <body>-textens flödestext (nav/header/footer INKLUDERAT) - kontakt-
   * info (t.ex. telefon/e-post) hamnar ofta just i en footer, så den
   * informationen får INTE filtreras bort här. Används av de extraktioner
   * som redan var tillförlitliga (e-post/telefon/lägenhetsantal/byggår/
   * bredband/TV) - deras beteende ska vara oförändrat.
   */
  pageText: string;
  /**
   * Block-segmenterat innehåll MED navigation/header/footer/skript borttaget
   * - används av de tre extraktioner som tidigare fångade menytext
   * (RENOVATION_INFO/PARKING/MANAGING_AGENT, se generic-field-extractor.ts).
   */
  blocks: ContentBlock[];
  links: PageLink[];
}

// Skript/stil och tydliga navigations-/sidhuvud-/sidfotsregioner - detta är
// EXAKT var alla brusexempel piloten hittade kom ifrån (menyer, "Primär
// meny", cookie-banners m.m.), se BRF-015 DEL A.
const EXCLUDED_SELECTOR =
  'nav, header, footer, script, style, noscript, [role="navigation"], [role="banner"], [role="contentinfo"], .menu, .nav, .navbar, .navigation, .breadcrumb, .cookie, .cookies, .cookie-banner';

const BLOCK_SELECTOR =
  'p, li, td, th, dt, dd, blockquote, figcaption, caption, h1, h2, h3, h4, h5, h6';
const LABEL_TAGS = new Set(['dt', 'th']);
const VALUE_TAGS = new Set(['dd', 'td']);

export function parsePageContent(
  html: string,
  baseUrl: string,
): ParsedPageContent {
  const $ = cheerio.load(html);
  const title = $('title').first().text().trim() || null;

  const links: PageLink[] = [];
  $('a[href]')
    .toArray()
    .forEach((el) => {
      const href = $(el).attr('href');
      if (!href) return;
      try {
        links.push({
          href: new URL(href, baseUrl).toString(),
          text: $(el).text().trim(),
        });
      } catch {
        // ogiltig/oupplösbar länk - hoppas bara över
      }
    });

  // BRF-016: script/style/noscript-innehåll är rå kod, inte sidtext - att
  // låta det ligga kvar i pageText är en konkret falsk-positiv-risk (t.ex.
  // ett spårningsskripts Unix-tidsstämpel som råkar ha samma siffermönster
  // som ett organisationsnummer, se svenskbrf.se-benchmarken i BRF-016).
  // Ta bara bort DESSA tre innan pageText beräknas - nav/header/footer ska
  // fortsatt vara kvar i pageText (se kommentar på pageText ovan).
  $('script, style, noscript').remove();
  const pageText = $('body').text().replace(/\s+/g, ' ').trim();

  $(EXCLUDED_SELECTOR).remove();
  const blocks: ContentBlock[] = [];
  let pendingLabel: string | undefined;
  $(BLOCK_SELECTOR)
    .toArray()
    .forEach((el) => {
      const tag = el.tagName?.toLowerCase();
      const text = $(el).text().replace(/\s+/g, ' ').trim();
      if (!text) return;
      // <br> behandlad som radbrytning (cheerios .text() infogar ANNARS
      // ingen avgränsare alls för <br> - "Anna<br>Erik" skulle annars bli
      // "AnnaErik" ihopklistrat). Arbetar på en KLONAD nod så detta aldrig
      // påverkar `text` ovan (BRF-016 §2 - namnsplittring, se ContentBlock).
      const lineClone = $(el).clone();
      lineClone.find('br').replaceWith('\n');
      const lines = lineClone
        .text()
        .split(/\n+/)
        .map((s) => s.replace(/[ \t]+/g, ' ').trim())
        .filter(Boolean);
      const linkTexts = $(el)
        .find('a')
        .toArray()
        .map((a) => $(a).text().replace(/\s+/g, ' ').trim())
        .filter(Boolean);

      if (tag && LABEL_TAGS.has(tag)) {
        pendingLabel = text;
        return;
      }
      if (tag && VALUE_TAGS.has(tag) && pendingLabel) {
        blocks.push({ text, label: pendingLabel, lines, linkTexts });
        pendingLabel = undefined;
        return;
      }
      pendingLabel = undefined;
      blocks.push({ text, lines, linkTexts });
    });

  return { title, pageText, blocks, links };
}

/** Delar ett textblock i meningar - ger extraktionen en "mening/stycke"-gräns istället för ett fast teckenfönster. */
export function splitIntoSentences(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

const CONTACT_FORM_URL_OR_TITLE_PATTERN = /kontakt/i;

/**
 * BRF-021C DEL 10: en sida räknas som ett "kontaktformulär" ENDAST om den
 * BÅDE har ett faktiskt HTML `<form>`-element OCH sidans URL/titel
 * uttryckligen signalerar att det är en kontaktsida - ett formulär utan
 * kontaktsignal kan lika gärna vara ett nyhetsbrevs- eller sökformulär, och
 * en kontaktsida utan `<form>` är bara vanlig kontaktinformation (redan
 * täckt av e-post/telefon-extraktionen).
 */
export function looksLikeContactFormPage(
  html: string,
  url: string,
  title: string | null,
): boolean {
  if (!/<form[\s>]/i.test(html)) return false;
  let path = '';
  try {
    path = new URL(url).pathname;
  } catch {
    // ogiltig URL - förlita oss bara på titeln nedan
  }
  return (
    CONTACT_FORM_URL_OR_TITLE_PATTERN.test(path) ||
    CONTACT_FORM_URL_OR_TITLE_PATTERN.test(title ?? '')
  );
}

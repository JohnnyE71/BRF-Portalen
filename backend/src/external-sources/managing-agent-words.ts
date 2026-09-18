/**
 * BRF-045 DEL 2: EN delad källa för de kanoniska förvaltarnamnens
 * enskilda, gemena ORD (inte hela juridiska namn - se
 * `managing-agent-normalizer.ts`:s `CANONICAL_MANAGING_AGENTS` för det).
 *
 * Bakgrund: samma fem namn (HSB/Riksbyggen/SBC/Nabo/Bredablick) fanns
 * redan, oberoende av varandra, i minst två ställen
 * (`annual-report-board-extractor.ts`:s `NAME_ROLE_EXCLUDED_WORD` och
 * `annual-report-contact-extractor.ts`:s `DENYLIST_PATTERN`) - men INTE i
 * `board-contact-extractor.ts`:s `looksLikeName()`, vilket var den
 * konkreta, bekräftade rotorsaken till BRF-045:s organisationsnamn-läcka
 * (se `board-contact-extractor.ts`:s filkommentar för hela fyndet).
 *
 * Denna lista är den GEMENSAMMA källan alla tre ställena nu bygger sina
 * egna, mekaniskt olika kontroller från (ett `Set` för exakt ord-
 * medlemskap i `looksLikeName()`, en regex-fragment-sträng för de två
 * `annual-report-*`-motorerna) - värdena är identiska, mekanismen skiljer
 * sig av nödvändighet (olika matchningsstil per motor), inte av misstag.
 *
 * Endast ORGANISATIONSNAMN här - INTE roll-/yrkesord (revisor/förvaltare/
 * valberedning/vaktmästare/jour/mäklare/redovisning). De kategorierna
 * hanteras redan strukturellt av respektive motors rollordsigenkänning
 * (ett rollord som inte är en av de åtta kända `BoardRole`-rollerna
 * triggar aldrig en extraktion överhuvudtaget) - att ÄVEN lägga dem här
 * skulle vara en gissad, obekräftad breddning utan stöd i verklig data
 * (BRF-045 DEL 2:s uttryckliga instruktion: "bredda inte filtret med
 * gissade organisationer utan stöd i verklig data"). Se BRF-045 DEL 3
 * (regressionstester C/D/E) för verifiering att revisor/valberedning/
 * förvaltare redan är säkert hanterade utan en ordlista.
 */
export const MANAGING_AGENT_WORDS = [
  'HSB',
  'Riksbyggen',
  'SBC',
  'Nabo',
  'Bredablick',
] as const;

/** Gemena varianter, färdiga för `Set`-baserad exakt-ord-jämförelse. */
export const MANAGING_AGENT_WORDS_LOWERCASE: ReadonlySet<string> = new Set(
  MANAGING_AGENT_WORDS.map((w) => w.toLowerCase()),
);

/** Regex-alternering (utan gruppering/ankare) för inbäddning i en större regex-källsträng. */
export const MANAGING_AGENT_WORDS_REGEX_SOURCE = MANAGING_AGENT_WORDS.join('|');

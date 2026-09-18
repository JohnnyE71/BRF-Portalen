/**
 * Maskering av secrets i text som är på väg mot en logg, ett felmeddelande,
 * en CLI-utskrift eller en rapport.
 *
 * Kodbasens primära strategi är strukturell: felmeddelanden byggs så att de
 * aldrig citerar headers eller request-body (se
 * lantmateriet-api.errors.ts). `redactSecrets()` är en oberoende ANDRA
 * skyddsnivå för det fall ett secret ändå tar sig in i en sträng - t.ex.
 * om en token-endpoint ekar tillbaka delar av requesten i sitt felsvar,
 * eller om en framtida ändring loggar ett objekt bredare än avsett.
 *
 * Tomma/mycket korta värden ignoreras medvetet: att söka-och-ersätta en
 * kort sträng skulle träffa godtycklig text och göra utdata obegriplig
 * utan att skydda något verkligt secret.
 */
export const REDACTED = '<REDACTED>';

const MIN_REDACTABLE_LENGTH = 8;

/**
 * Ersätter varje förekomst av de angivna hemliga värdena med `<REDACTED>`.
 * Värden kortare än 8 tecken hoppas över (se modulkommentaren ovan).
 *
 * Använder split/join i stället för ett RegExp: ett secret är godtycklig
 * text som mycket väl kan innehålla regex-metatecken, och en split/join
 * behöver därför ingen eskapering alls - den kan inte misslyckas på ett
 * tecken som råkar vara syntaktiskt betydelsefullt i ett mönster.
 */
export function redactSecrets(
  text: string,
  secrets: ReadonlyArray<string | undefined | null>,
): string {
  let result = text;
  for (const secret of secrets) {
    const trimmed = secret?.trim();
    if (!trimmed || trimmed.length < MIN_REDACTABLE_LENGTH) continue;
    result = result.split(trimmed).join(REDACTED);
  }
  return result;
}

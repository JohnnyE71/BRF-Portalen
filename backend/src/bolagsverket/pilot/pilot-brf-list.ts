/**
 * Samma 10 pilot-BRF:er som använts genomgående sedan BRF-004/004B/004C-A -
 * återanvänds här för direkt jämförbarhet mellan sprintarna (etablerad
 * praxis i detta projekt). Organisationsnummer är den stabila nyckeln
 * (cuid-id:n kan i teorin skilja sig mellan databaser); piloten slår upp
 * Brf-raden via organisationNumber, inte ett hårdkodat id.
 */
export const DEFAULT_PILOT_ORGANISATION_NUMBERS: string[] = [
  '757201-7684', // Brf Antennen
  '769609-5228', // Brf Linnégatan 41-45
  '716408-5370', // Brf Masthugget
  '757200-9186', // HSB Brf Kallkällan i Göteborg
  '752000-0527', // HSB Brf Korndahl i Mölndal
  '716408-6626', // HSB Brf Slottsskogen i Göteborg
  '716408-5628', // HSB Brf Storängen i Partille
  '757201-7544', // Riksbyggen Brf Sagogången
  '757202-6578', // Riksbyggens Brf Göteborgshus nr 37
  '757201-7502', // Riksbyggens Brf Mölndalshus nr 2
];

/**
 * BRF-102 (tillägg) — REGISTRET över mäklarkällor.
 *
 * Detta är sanningen om vad som FAKTISKT finns byggt. Katalogen ligger i kod,
 * inte i databasen, av en avgörande anledning: implementationsstatus är en
 * egenskap hos KODEN. En administratör ska aldrig kunna kryssa i en ruta som
 * påstår att en connector finns när den inte gör det, och en databaspost ska
 * aldrig kunna hamna i otakt med vad som är byggt.
 *
 * Databasen lagrar därför BARA administratörens val (på/av, prioritet) - och
 * bara för de förmågor registret här säger är möjliga.
 *
 * INGEN databas- eller nätverksåtkomst i denna fil.
 */

export type BrokerImplementationStatus =
  /** Riktig, fungerande connector som hämtar och tolkar data. */
  | 'IMPLEMENTED'
  /** Kan bidra till upptäckt/identitet, men är ingen auktoritativ källa. */
  | 'DISCOVERY_ONLY'
  /** Finns i registret för framtiden. Ingen kod hämtar något härifrån. */
  | 'NOT_IMPLEMENTED'
  /** Tekniskt möjlig men avstängd av policy-/villkorsskäl. */
  | 'POLICY_DISABLED';

export interface BrokerCapabilities {
  /** Kan hämta en hel kommuns annonsindex. */
  municipalityDiscovery: boolean;
  /** Kan knyta en annons till en förening med kontrollerad identitet. */
  identityCheck: boolean;
  /** Kan extrahera TV/bredbandsuppgifter med fältnivå-evidens. */
  telecom: boolean;
  /** Kan hitta föreningsdokument. */
  documents: boolean;
}

export interface BrokerSourceDefinition {
  id: string;
  name: string;
  status: BrokerImplementationStatus;
  /** Vad källan KAN göra i dagens kod. Allt annat går inte att slå på. */
  supports: BrokerCapabilities;
  /** Lägre tal körs först när flera implementerade källor finns. */
  defaultPriority: number;
  /** Om källan får vara påslagen alls som utgångsläge. */
  defaultEnabled: boolean;
  /** Ärlig förklaring - visas i gränssnittet. */
  note: string;
}

const NO_CAPABILITIES: BrokerCapabilities = {
  municipalityDiscovery: false,
  identityCheck: false,
  telecom: false,
  documents: false,
};

/**
 * Registret. Ordningen här är den föreslagna körordningen; `defaultPriority`
 * är det som faktiskt styr.
 *
 * Endast Bjurfors är IMPLEMENTED. Övriga finns med för att göra kartan över
 * mäklarlandskapet synlig och för att en framtida sprint ska kunna fylla i
 * dem - inte för att antyda att de fungerar i dag.
 */
export const BROKER_SOURCE_REGISTRY: readonly BrokerSourceDefinition[] = [
  {
    id: 'BJURFORS',
    name: 'Bjurfors',
    status: 'IMPLEMENTED',
    supports: {
      municipalityDiscovery: true,
      identityCheck: true,
      telecom: true,
      documents: true,
    },
    defaultPriority: 1,
    defaultEnabled: true,
    note: 'Kommunbaserad discovery via Bjurfors egen sitemap. Dokument hittas men kan inte hämtas - mäklarens robots.txt blockerar /contentassets/*.pdf.',
  },
  {
    id: 'LUNDIN',
    name: 'Lundin Fastighetsbyrå',
    status: 'IMPLEMENTED',
    supports: {
      municipalityDiscovery: true,
      identityCheck: true,
      telecom: false,
      documents: true,
    },
    defaultPriority: 15,
    defaultEnabled: true,
    note: 'BRF-115: kommunbaserad discovery via Lundins egen sitemap (områdessidor -> annonser). Dokument hittas men kan inte hämtas - robots.txt blockerar /fil/pdf/. Ingen telekomextraktion.',
  },
  {
    id: 'SVENSK_FASTIGHETSFORMEDLING',
    name: 'Svensk Fastighetsförmedling',
    status: 'NOT_IMPLEMENTED',
    supports: NO_CAPABILITIES,
    defaultPriority: 2,
    defaultEnabled: false,
    note: 'Föreslagen nästa källa efter Bjurfors. Ingen connector byggd.',
  },
  {
    id: 'LANSFORSAKRINGAR_FASTIGHETSFORMEDLING',
    name: 'Länsförsäkringar Fastighetsförmedling',
    status: 'NOT_IMPLEMENTED',
    supports: NO_CAPABILITIES,
    defaultPriority: 3,
    defaultEnabled: false,
    note: 'Ingen connector byggd.',
  },
  {
    // BRF-140 (efter BRF-139): status korrigerad från NOT_IMPLEMENTED till
    // POLICY_DISABLED. BRF-139 verifierade LIVE att objektsidorna är
    // server-renderade (ingen JS/headless browser krävs, den tidigare
    // BRF-098-slutsatsen om "tom sida" var alltså tekniskt inaktuell) och att
    // "Dokument & länkar"-sektionen innehåller publika, direkt hämtningsbara
    // dokumentlänkar. Källan är alltså TEKNISKT MÖJLIG - exakt den situation
    // POLICY_DISABLED-statusen (se typdefinitionen ovan) är till för.
    // Ändringen har ingen funktionell sidoeffekt: `mayEnableSource()` och
    // `mayEnableCapability()` gav redan false/NO_CAPABILITIES under
    // NOT_IMPLEMENTED (supports var redan NO_CAPABILITIES) - detta är en ren
    // semantisk korrigering, ingen beteendeförändring.
    id: 'FASTIGHETSBYRAN',
    name: 'Fastighetsbyrån',
    status: 'POLICY_DISABLED',
    supports: NO_CAPABILITIES,
    defaultPriority: 4,
    defaultEnabled: false,
    note: 'Tekniskt läsbar (server-renderad HTML, publika dokumentlänkar - verifierat BRF-139) men avstängd av policy: robots.txt förbjuder explicit automatiserad åtkomst till objektsidor och samtliga API-vägar (HemsidanAPI/ObjektAPI/ObjektPresentationAPI), samt innehåller en uttrycklig textklausul mot sökrobotar/automatiska metoder. Connector byggs och aktiveras inte utan ett nytt, uttryckligt godkännande/dataavtal.',
  },
  {
    id: 'MAKLARHUSET',
    name: 'Mäklarhuset',
    status: 'NOT_IMPLEMENTED',
    supports: NO_CAPABILITIES,
    defaultPriority: 5,
    defaultEnabled: false,
    note: 'Ingen connector byggd.',
  },
  {
    id: 'NOTAR',
    name: 'Notar',
    status: 'NOT_IMPLEMENTED',
    supports: NO_CAPABILITIES,
    defaultPriority: 6,
    defaultEnabled: false,
    note: 'Ingen connector byggd.',
  },
  {
    id: 'SKANDIAMAKLARNA',
    name: 'SkandiaMäklarna',
    status: 'NOT_IMPLEMENTED',
    supports: NO_CAPABILITIES,
    defaultPriority: 7,
    defaultEnabled: false,
    note: 'Ingen connector byggd.',
  },
  {
    id: 'ERIK_OLSSON',
    name: 'Erik Olsson',
    status: 'NOT_IMPLEMENTED',
    supports: NO_CAPABILITIES,
    defaultPriority: 8,
    defaultEnabled: false,
    note: 'Ingen connector byggd.',
  },
  {
    id: 'HUSMANHAGBERG',
    name: 'HusmanHagberg',
    status: 'NOT_IMPLEMENTED',
    supports: NO_CAPABILITIES,
    defaultPriority: 9,
    defaultEnabled: false,
    note: 'Ingen connector byggd.',
  },
  {
    id: 'BOOLI',
    name: 'Booli',
    status: 'DISCOVERY_ONLY',
    supports: {
      municipalityDiscovery: false,
      identityCheck: true,
      telecom: false,
      documents: false,
    },
    defaultPriority: 20,
    defaultEnabled: false,
    note: 'Får endast användas för upptäckt och identitetsstöd. Booli återpublicerar mäklarnas uppgifter och räknas därför som en härledd källa - aldrig som oberoende evidens för samma telekomfält.',
  },
  {
    id: 'HEMNET',
    name: 'Hemnet',
    status: 'POLICY_DISABLED',
    supports: NO_CAPABILITIES,
    defaultPriority: 30,
    defaultEnabled: false,
    note: 'Avstängd av policy: Hemnets användarvillkor förbjuder uttryckligen automatiserad skrapning. Kan inte aktiveras här.',
  },
];

export function findBrokerSource(id: string): BrokerSourceDefinition | null {
  return BROKER_SOURCE_REGISTRY.find((source) => source.id === id) ?? null;
}

export type BrokerCapabilityKey = keyof BrokerCapabilities;

/**
 * Får administratören slå PÅ en viss förmåga för en viss källa?
 *
 * Nej om koden inte stödjer den, och nej för en policy-avstängd källa. Detta
 * är hela poängen med tillägget: gränssnittet ska aldrig kunna ge intryck av
 * att något fungerar bara för att det finns en kryssruta.
 */
export function mayEnableCapability(
  source: BrokerSourceDefinition,
  capability: BrokerCapabilityKey,
): boolean {
  if (source.status === 'POLICY_DISABLED') return false;
  return source.supports[capability];
}

/** Får källan över huvud taget aktiveras? */
export function mayEnableSource(source: BrokerSourceDefinition): boolean {
  return source.status === 'IMPLEMENTED' || source.status === 'DISCOVERY_ONLY';
}

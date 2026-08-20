/**
 * Per-host-artighet (BRF-017 §12): förhindrar att flera BRF:er som råkar
 * dela samma domän (t.ex. flera BRF:er vars kandidater kommer från
 * allabrf.se) bearbetas SAMTIDIGT, plus ett minsta mellanrum mellan två
 * bearbetningar av samma host.
 *
 * OMFATTNING - viktigt att vara tydlig om: detta är en grov,
 * BRF-item-nivå-spärr (en hel BRF:s bearbetning reserverar sina relevanta
 * hostnamn under HELA sin körning), inte en spärr på enskilda HTTP-anrop
 * inuti DocumentDiscoveryService/ExternalSourcesService/BoardContactService
 * (vars interna fetch-anrop INTE ändras av denna sprint - se
 * sprintuppdraget: "återanvänd befintlig discoverylogik"). Det täcker
 * exakt det scenario sprintuppdraget beskriver ("allabrf.se ska inte få
 * ett stort antal samtidiga requests bara för att många BRF:er använder
 * källan") utan att röra de tre befintliga tjänsternas interna hämtningar.
 *
 * Implementation: en promise-kedja per hostnamn. `acquire(host)` väntar på
 * den föregående innehavarens `release()` + den konfigurerade mellanrums-
 * tiden innan den återvänder.
 */
export class HostThrottle {
  private readonly queues = new Map<string, Promise<void>>();

  constructor(private readonly minSpacingMs: number = 1000) {}

  /**
   * Reserverar SAMTLIGA angivna hostnamn (en BRF-item kan beröra flera,
   * t.ex. både `Brf.website` och en redan godkänd extern källas domän).
   * Returnerar en release-funktion som MÅSTE anropas när bearbetningen av
   * BRF:en är klar, annars blockeras alla efterföljande item för samma host
   * permanent.
   */
  async acquireAll(hostnames: readonly string[]): Promise<() => void> {
    const unique = [...new Set(hostnames)].filter(Boolean);
    const releases = await Promise.all(unique.map((h) => this.acquireOne(h)));
    let released = false;
    return () => {
      if (released) return;
      released = true;
      for (const release of releases) release();
    };
  }

  private acquireOne(hostname: string): Promise<() => void> {
    const previous = this.queues.get(hostname) ?? Promise.resolve();

    let releaseGate!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseGate = resolve;
    });

    // Nästa acquireOne() för SAMMA host väntar på att den HÄR innehavaren
    // släpper (gate), inte bara på att den föregående väntan (previous) var
    // klar - så kön blir en äkta, ordnad kedja.
    this.queues.set(
      hostname,
      previous.then(() => gate),
    );

    return previous.then(() => {
      let called = false;
      return () => {
        if (called) return;
        called = true;
        setTimeout(releaseGate, this.minSpacingMs);
      };
    });
  }
}

/**
 * Härleder de hostnamn en BRF-items bearbetning rimligen kan beröra -
 * `Brf.website` (Document Discovery + External Source Discoverys första
 * steg) och domänerna för redan godkända/crawlade `ExternalSourceCandidate`-
 * rader (t.ex. allabrf.se, dit "Sök styrelse & kontakt" annars skulle gå
 * direkt utan att `website` alls berörs). Ren funktion - inget nätverk.
 */
export function relevantHostnames(input: {
  website: string | null;
  existingCandidateDomains: readonly string[];
}): string[] {
  const hosts = new Set<string>();
  if (input.website) {
    try {
      hosts.add(new URL(input.website).hostname.toLowerCase());
    } catch {
      // Ogiltig webbplats-URL - inget hostnamn att reservera för den; de
      // befintliga tjänsterna hanterar redan detta fall (se url-guard.ts).
    }
  }
  for (const domain of input.existingCandidateDomains) {
    if (domain) hosts.add(domain.toLowerCase());
  }
  return [...hosts];
}

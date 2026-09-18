/**
 * BRF-101: regressionstester för händelsemodellen och pipeline-mappningen.
 * Rena enhetstester - ingen databas, inget nätverk, egna fixturer per test.
 */

import {
  createEvent,
  sortEvents,
  currentActiveSource,
  isRequestResolved,
  pipelineNodeStatus,
  PIPELINE_NODES,
  DeepCheckEvent,
} from './deep-check-events';
import { DEEP_CHECK_STEPS, DeepCheckStep } from './deep-check-steps';

function evt(
  overrides: Partial<DeepCheckEvent> & { at: string },
): DeepCheckEvent {
  return {
    type: 'SOURCE_REQUEST',
    step: 'BOLAGSVERKET',
    source: null,
    status: 'INFO',
    message: '',
    metadata: {},
    ...overrides,
  };
}

describe('BRF-101: händelsemodell', () => {
  it('bär struktur, inte bara en färdig mening', () => {
    const e = createEvent({
      type: 'SOURCE_RESULT',
      step: 'BROKER',
      status: 'SUCCESS',
      message: '3 annonser',
      source: 'BJURFORS',
      metadata: { listings: 3 },
    });
    expect(e.type).toBe('SOURCE_RESULT');
    expect(e.step).toBe('BROKER');
    expect(e.source).toBe('BJURFORS');
    expect(e.metadata.listings).toBe(3);
    expect(Number.isNaN(Date.parse(e.at))).toBe(false);
  });

  it('använder den tidpunkt händelsen faktiskt inträffade', () => {
    const at = new Date('2026-09-05T19:14:03.000Z');
    expect(
      createEvent({
        type: 'STEP_STARTED',
        step: 'IDENTITY',
        status: 'RUNNING',
        message: '',
        at,
      }).at,
    ).toBe('2026-09-05T19:14:03.000Z');
  });

  it('sorterar stigande på tid', () => {
    const sorted = sortEvents([
      evt({ at: '2026-09-05T19:14:05.000Z', message: 'c' }),
      evt({ at: '2026-09-05T19:14:03.000Z', message: 'a' }),
      evt({ at: '2026-09-05T19:14:04.000Z', message: 'b' }),
    ]);
    expect(sorted.map((e) => e.message)).toEqual(['a', 'b', 'c']);
  });

  it('behåller inbördes ordning inom samma millisekund', () => {
    // Ett snabbt, cachat steg hinner starta och sluta samma millisekund -
    // då får STEP_FINISHED aldrig hamna före sitt eget STEP_STARTED.
    const same = '2026-09-05T19:14:03.000Z';
    const sorted = sortEvents([
      evt({ at: same, type: 'STEP_STARTED', message: 'start' }),
      evt({ at: same, type: 'STEP_FINISHED', message: 'slut' }),
    ]);
    expect(sorted.map((e) => e.message)).toEqual(['start', 'slut']);
  });

  it('tom lista ger tom lista', () => {
    expect(sortEvents([])).toEqual([]);
  });
});

describe('BRF-101: aktuell källa', () => {
  it('är källan för det senaste påbörjade, ej avslutade anropet', () => {
    expect(
      currentActiveSource([
        evt({
          at: '2026-09-05T19:14:03.000Z',
          type: 'SOURCE_REQUEST',
          source: 'BOLAGSVERKET',
        }),
      ]),
    ).toBe('BOLAGSVERKET');
  });

  it('nollställs när källan svarat', () => {
    expect(
      currentActiveSource([
        evt({
          at: '2026-09-05T19:14:03.000Z',
          type: 'SOURCE_REQUEST',
          source: 'BOLAGSVERKET',
        }),
        evt({
          at: '2026-09-05T19:14:04.000Z',
          type: 'SOURCE_RESULT',
          source: 'BOLAGSVERKET',
        }),
      ]),
    ).toBeNull();
  });

  it('nollställs även när källan var otillgänglig', () => {
    expect(
      currentActiveSource([
        evt({
          at: '2026-09-05T19:14:03.000Z',
          type: 'SOURCE_REQUEST',
          source: 'BJURFORS',
        }),
        evt({
          at: '2026-09-05T19:14:04.000Z',
          type: 'SOURCE_UNAVAILABLE',
          source: 'BJURFORS',
        }),
      ]),
    ).toBeNull();
  });

  it('STEP_FINISHED avslutar källan även när händelsen saknar source', () => {
    // Regression: STEP_FINISHED bär source: null och kunde tidigare aldrig
    // matcha på källa. Saknade en källa sin avslutande händelse fastnade UI:t
    // i "hämtar" för alltid - exakt det som observerades för SCB.
    expect(
      currentActiveSource([
        evt({
          at: '2026-09-05T19:14:03.000Z',
          type: 'SOURCE_REQUEST',
          step: 'SCB',
          source: 'SCB',
        }),
        evt({
          at: '2026-09-05T19:14:04.000Z',
          type: 'STEP_FINISHED',
          step: 'SCB',
          source: null,
        }),
      ]),
    ).toBeNull();
  });

  it('ett ANNAT stegs STEP_FINISHED avslutar inte en pågående källa', () => {
    expect(
      currentActiveSource([
        evt({
          at: '2026-09-05T19:14:03.000Z',
          type: 'SOURCE_REQUEST',
          step: 'SCB',
          source: 'SCB',
        }),
        evt({
          at: '2026-09-05T19:14:04.000Z',
          type: 'STEP_FINISHED',
          step: 'BOLAGSVERKET',
          source: null,
        }),
      ]),
    ).toBe('SCB');
  });

  it('utan pågående anrop finns ingen aktiv källa - UI får inte påstå något', () => {
    expect(currentActiveSource([])).toBeNull();
    expect(
      currentActiveSource([
        evt({ at: '2026-09-05T19:14:03.000Z', type: 'STEP_STARTED' }),
      ]),
    ).toBeNull();
  });
});

describe('BRF-101: pipeline-noder', () => {
  it('täcker samtliga tolv tekniska steg exakt en gång', () => {
    const mapped = PIPELINE_NODES.flatMap(
      (n) => n.steps as readonly DeepCheckStep[],
    );
    expect([...mapped].sort()).toEqual([...DEEP_CHECK_STEPS].sort());
    expect(new Set(mapped).size).toBe(DEEP_CHECK_STEPS.length);
  });

  it('en nod utan känd status är PENDING', () => {
    expect(pipelineNodeStatus({}, ['WEBSITE', 'MANAGER'])).toBe('PENDING');
  });

  it('pågår något delsteg är hela noden RUNNING', () => {
    expect(
      pipelineNodeStatus({ WEBSITE: 'SUCCESS', MANAGER: 'RUNNING' }, [
        'WEBSITE',
        'MANAGER',
      ]),
    ).toBe('RUNNING');
  });

  it('ett misslyckat delsteg kan aldrig gömmas bakom ett lyckat', () => {
    expect(
      pipelineNodeStatus({ WEBSITE: 'SUCCESS', MANAGER: 'FAILED' }, [
        'WEBSITE',
        'MANAGER',
      ]),
    ).toBe('FAILED');
  });

  it('PARTIAL väger tyngre än SUCCESS men lättare än FAILED', () => {
    expect(
      pipelineNodeStatus({ WEBSITE: 'SUCCESS', MANAGER: 'PARTIAL' }, [
        'WEBSITE',
        'MANAGER',
      ]),
    ).toBe('PARTIAL');
  });

  it('en nod vars samtliga steg hoppades över är SKIPPED', () => {
    expect(
      pipelineNodeStatus({ WEBSITE: 'SKIPPED', MANAGER: 'SKIPPED' }, [
        'WEBSITE',
        'MANAGER',
      ]),
    ).toBe('SKIPPED');
  });

  it('en nod med ett kvarvarande PENDING-steg är inte klar', () => {
    expect(
      pipelineNodeStatus({ WEBSITE: 'SUCCESS', MANAGER: 'PENDING' }, [
        'WEBSITE',
        'MANAGER',
      ]),
    ).toBe('PENDING');
  });

  it('alla delsteg lyckade ger SUCCESS', () => {
    expect(
      pipelineNodeStatus({ BOLAGSVERKET: 'SUCCESS', SCB: 'SUCCESS' }, [
        'BOLAGSVERKET',
        'SCB',
      ]),
    ).toBe('SUCCESS');
  });
});

describe('BRF-101: upplösta anrop i aktivitetsloggen', () => {
  it('ett anrop med efterföljande resultat är avslutat', () => {
    const events = [
      evt({
        at: '2026-09-05T19:14:03.000Z',
        type: 'SOURCE_REQUEST',
        step: 'BOLAGSVERKET',
        source: 'BOLAGSVERKET',
      }),
      evt({
        at: '2026-09-05T19:14:04.000Z',
        type: 'SOURCE_RESULT',
        step: 'BOLAGSVERKET',
        source: 'BOLAGSVERKET',
      }),
    ];
    expect(isRequestResolved(events, 0)).toBe(true);
  });

  it('ett anrop utan avslut är fortfarande pågående', () => {
    const events = [
      evt({
        at: '2026-09-05T19:14:03.000Z',
        type: 'SOURCE_REQUEST',
        step: 'SCB',
        source: 'SCB',
      }),
    ];
    expect(isRequestResolved(events, 0)).toBe(false);
  });

  it('stegets avslut räknas som avslut även utan källspecifikt svar', () => {
    const events = [
      evt({
        at: '2026-09-05T19:14:03.000Z',
        type: 'SOURCE_REQUEST',
        step: 'SCB',
        source: 'SCB',
      }),
      evt({
        at: '2026-09-05T19:14:04.000Z',
        type: 'STEP_FINISHED',
        step: 'SCB',
        source: null,
      }),
    ];
    expect(isRequestResolved(events, 0)).toBe(true);
  });

  it('en rad som inte är ett anrop räknas alltid som avslutad', () => {
    const events = [
      evt({ at: '2026-09-05T19:14:03.000Z', type: 'FINDING', source: null }),
    ];
    expect(isRequestResolved(events, 0)).toBe(true);
  });
});

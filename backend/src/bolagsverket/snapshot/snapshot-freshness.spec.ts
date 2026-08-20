import { classifySnapshotFreshness } from './snapshot-freshness';

const NOW = new Date('2026-08-17T12:00:00.000Z');

function daysAgo(days: number): Date {
  return new Date(NOW.getTime() - days * 24 * 60 * 60 * 1000);
}

describe('classifySnapshotFreshness', () => {
  it('FRESH när fetchedAt är idag', () => {
    expect(classifySnapshotFreshness(NOW, NOW)).toBe('FRESH');
  });

  it('FRESH exakt på gränsen (30 dagar)', () => {
    expect(classifySnapshotFreshness(daysAgo(30), NOW)).toBe('FRESH');
  });

  it('NEEDS_UPDATE strax över 30-dagarsgränsen', () => {
    expect(classifySnapshotFreshness(daysAgo(31), NOW)).toBe('NEEDS_UPDATE');
  });

  it('NEEDS_UPDATE exakt på 90-dagarsgränsen', () => {
    expect(classifySnapshotFreshness(daysAgo(90), NOW)).toBe('NEEDS_UPDATE');
  });

  it('OLD strax över 90-dagarsgränsen', () => {
    expect(classifySnapshotFreshness(daysAgo(91), NOW)).toBe('OLD');
  });

  it('OLD långt tillbaka i tiden', () => {
    expect(classifySnapshotFreshness(daysAgo(400), NOW)).toBe('OLD');
  });
});

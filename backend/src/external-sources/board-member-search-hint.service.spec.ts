import { BoardMemberSearchHintService } from './board-member-search-hint.service';
import type { PhysicalIdentity } from '../physical-address/physical-identity-types';

/**
 * BRF-142 STEG 10/11 — bevisar prioritetsordningen (VERIFIED fysisk adress
 * FÖRE kommun) och, viktigast, att en postal-/korrespondensadress ALDRIG kan
 * komma in här - `prisma.brf.findUnique()` nedan `select`:ar uttryckligen
 * BARA `municipality`, aldrig `correspondence*`, vilket denna mockade
 * `PrismaService` gör synligt/verifierbart (BRF-141-principen, se
 * board-member-search-hint.service.ts).
 */
describe('BoardMemberSearchHintService', () => {
  function buildService(
    identity: Partial<PhysicalIdentity>,
    municipality: string | null,
  ) {
    const physicalIdentity = {
      getStored: jest.fn().mockResolvedValue(identity),
    };
    const prisma = {
      brf: {
        findUnique: jest.fn().mockResolvedValue({ municipality }),
      },
    };
    const service = new BoardMemberSearchHintService(
      prisma as never,
      physicalIdentity as never,
    );
    return { service, prisma, physicalIdentity };
  }

  it('använder VERIFIED fysisk adress när den finns', async () => {
    const { service } = buildService(
      {
        status: 'VERIFIED',
        primaryAddress: {
          street: 'Växthusgatan 20B',
          postalCode: '431 37',
          city: 'Mölndal',
          latitude: null,
          longitude: null,
          objectId: null,
          isPrimary: true,
        },
      },
      'Mölndal',
    );
    const hint = await service.getSearchHint('brf-1');
    expect(hint).toEqual({ street: 'Växthusgatan 20B', city: 'Mölndal' });
  });

  it('faller tillbaka på kommun när fysisk adress inte är VERIFIED', async () => {
    const { service, prisma } = buildService(
      { status: 'CANDIDATE', primaryAddress: null },
      'Göteborg',
    );
    const hint = await service.getSearchHint('brf-2');
    expect(hint).toEqual({ street: null, city: 'Göteborg' });
    // BRF-141-principen: endast municipality efterfrågas - aldrig en
    // korrespondens-/postadress.
    expect(prisma.brf.findUnique).toHaveBeenCalledWith({
      where: { id: 'brf-2' },
      select: { municipality: true },
    });
  });

  it('faller tillbaka på kommun när ingen fysisk identitet alls finns (UNRESOLVED)', async () => {
    const { service } = buildService(
      { status: 'UNRESOLVED', primaryAddress: null },
      'Partille',
    );
    const hint = await service.getSearchHint('brf-3');
    expect(hint).toEqual({ street: null, city: 'Partille' });
  });

  it('ger {street: null, city: null} om varken fysisk adress eller kommun finns', async () => {
    const { service } = buildService(
      { status: 'UNRESOLVED', primaryAddress: null },
      null,
    );
    const hint = await service.getSearchHint('brf-4');
    expect(hint).toEqual({ street: null, city: null });
  });
});

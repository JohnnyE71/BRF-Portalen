import 'dotenv/config';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';

interface PriceRecordBody {
  amount: number;
  unit: string;
  derivedPrices: { unit: string; amount: number }[];
}
interface AgreementServiceBody {
  id: string;
  serviceType: string;
  currentPrice: PriceRecordBody | null;
}
interface AgreementBody {
  id: string;
  status: string;
  services: AgreementServiceBody[];
}
interface SupplierBody {
  id: string;
  name: string;
}

/**
 * HTTP-nivå-tester för BRF-006 (Agreement/AgreementService/pris). Fokuserar
 * på det som bara går att verifiera på HTTP-gränsen: DTO-validering (400)
 * och 404 för okända resurser. Affärslogiken (evidens, prisberäkning,
 * status) täcks av agreement.integration.spec.ts.
 */
describe('Agreements (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let testBrfId: string;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, transform: true }),
    );
    await app.init();

    prisma = app.get(PrismaService);
    const brf = await prisma.brf.create({
      data: {
        name: `E2E BRF-006 Testfixtur ${Date.now()}`,
        organisationNumber: `E2E006-${Date.now()}`,
        apartmentCount: 100,
      },
    });
    testBrfId = brf.id;
  }, 30000);

  afterAll(async () => {
    await prisma.brf.delete({ where: { id: testBrfId } });
    await app.close();
  }, 30000);

  it('POST /brfs/:brfId/agreements avvisar ogiltigt datum med 400', async () => {
    await request(app.getHttpServer())
      .post(`/brfs/${testBrfId}/agreements`)
      .send({ name: 'Test', startDate: 'inte-ett-datum' })
      .expect(400);
  });

  it('POST /brfs/:brfId/agreements avvisar okänt/extra fält INTE i sig, men fel typ på känt fält', async () => {
    await request(app.getHttpServer())
      .post(`/brfs/${testBrfId}/agreements`)
      .send({ noticePeriodMonths: 'tolv' })
      .expect(400);
  });

  it('POST /brfs/:brfId/agreements ger 404 för okänt BRF-id', async () => {
    await request(app.getHttpServer())
      .post('/brfs/does-not-exist/agreements')
      .send({ name: 'Test' })
      .expect(404);
  });

  it('GET /agreements/:id ger 404 för okänt id', async () => {
    await request(app.getHttpServer())
      .get('/agreements/does-not-exist')
      .expect(404);
  });

  it('skapar ett avtal, en tjänst med pris, och läser tillbaka via HTTP', async () => {
    const createRes = await request(app.getHttpServer())
      .post(`/brfs/${testBrfId}/agreements`)
      .send({ name: 'HTTP-testavtal', startDate: '2024-01-01' })
      .expect(201);

    const agreement = createRes.body as AgreementBody;
    expect(agreement.id).toBeDefined();

    await request(app.getHttpServer())
      .post(`/agreements/${agreement.id}/services`)
      .send({
        serviceType: 'BROADBAND',
        speedDownMbps: 500,
        speedUpMbps: 500,
        price: {
          amount: 100,
          unit: 'PER_APARTMENT_MONTH',
          dataQuality: 'VERIFIED',
        },
      })
      .expect(201);

    const getRes = await request(app.getHttpServer())
      .get(`/agreements/${agreement.id}`)
      .expect(200);

    const full = getRes.body as AgreementBody;
    expect(full.services).toHaveLength(1);
    expect(full.services[0].currentPrice?.amount).toBe(100);
    const totalMonth = full.services[0].currentPrice?.derivedPrices.find(
      (d) => d.unit === 'TOTAL_MONTH',
    );
    expect(totalMonth?.amount).toBe(10000);
  });

  it('POST /agreement-services/:id avvisar ogiltig serviceType med 400', async () => {
    const createRes = await request(app.getHttpServer())
      .post(`/brfs/${testBrfId}/agreements`)
      .send({ name: 'Avtal för valideringstest' })
      .expect(201);
    const agreement = createRes.body as AgreementBody;
    await request(app.getHttpServer())
      .post(`/agreements/${agreement.id}/services`)
      .send({ serviceType: 'NOT_A_REAL_TYPE' })
      .expect(400);
  });

  it('GET /brfs/:brfId/agreements listar avtal för BRF:en', async () => {
    const res = await request(app.getHttpServer())
      .get(`/brfs/${testBrfId}/agreements`)
      .expect(200);
    const list = res.body as AgreementBody[];
    expect(Array.isArray(list)).toBe(true);
    expect(list.length).toBeGreaterThan(0);
  });

  it('POST /agreements/:id/terminate sätter status TERMINATED', async () => {
    const createRes = await request(app.getHttpServer())
      .post(`/brfs/${testBrfId}/agreements`)
      .send({ name: 'Avtal att avsluta' })
      .expect(201);
    const agreement = createRes.body as AgreementBody;
    const res = await request(app.getHttpServer())
      .post(`/agreements/${agreement.id}/terminate`)
      .send({ comment: 'Test' })
      .expect(201);
    const terminated = res.body as AgreementBody;
    expect(terminated.status).toBe('TERMINATED');
  });

  it('GET /suppliers och POST /suppliers fungerar över HTTP', async () => {
    const name = `E2E Leverantör ${Date.now()}`;
    const createRes = await request(app.getHttpServer())
      .post('/suppliers')
      .send({ name })
      .expect(201);
    const supplier = createRes.body as SupplierBody;
    expect(supplier.name).toBe(name);

    const listRes = await request(app.getHttpServer())
      .get(`/suppliers?search=${encodeURIComponent(name)}`)
      .expect(200);
    const list = listRes.body as SupplierBody[];
    expect(list.some((s) => s.name === name)).toBe(true);

    await prisma.supplier.delete({ where: { id: supplier.id } });
  });
});

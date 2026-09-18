import * as fs from 'node:fs';
import * as path from 'node:path';

/**
 * BRF-024E1 DEL 22/23: en enkel, avsiktlig källkodsvakt - INTE ett test av
 * körningsbeteende (det redan täcks av work-queue.integration.spec.ts).
 * Syftet är att INTE tyst kunna koppla WorkQueueExecutorService till någon
 * Search API-kostnad utan att någon aktivt tar bort/uppdaterar detta test.
 * "En WorkQueue-executor får inte själv börja spendera Search API-budget
 * utan att ett användargodkännande/kostnadsbeslut finns kopplat till
 * runnen" - se filens egen kommentar ovanför EXECUTABLE_ACTION_TYPES för
 * den fulla motiveringen.
 */
describe('WorkQueueExecutorService (BRF-024E1 DEL 22/23 - källkodsvakt)', () => {
  it('importerar ALDRIG SearchDiscoveryService/SearchDiscoveryPipelineService/SEARCH_PROVIDER', () => {
    const filePath = path.join(__dirname, 'work-queue-executor.service.ts');
    const source = fs.readFileSync(filePath, 'utf-8');
    expect(source).not.toContain('SearchDiscoveryService');
    expect(source).not.toContain('SearchDiscoveryPipelineService');
    expect(source).not.toContain('SEARCH_PROVIDER');
    expect(source).not.toContain('search-discovery');
  });
});

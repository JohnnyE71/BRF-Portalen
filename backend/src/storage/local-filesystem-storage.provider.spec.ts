import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { LocalFilesystemStorageProvider } from './local-filesystem-storage.provider';

describe('LocalFilesystemStorageProvider', () => {
  let rootDir: string;
  let provider: LocalFilesystemStorageProvider;

  beforeEach(async () => {
    rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'brf-storage-test-'));
    provider = new LocalFilesystemStorageProvider(rootDir);
  });

  afterEach(async () => {
    await fs.rm(rootDir, { recursive: true, force: true });
  });

  it('sparar och läser tillbaka samma bytes via en genererad, säker key', async () => {
    const data = Buffer.from('%PDF-1.4 test content');
    const key = await provider.save({
      brfId: 'brf123',
      documentId: 'doc456',
      fileName: 'original.pdf',
      data,
    });

    expect(key).toBe('brfs/brf123/documents/doc456/original.pdf');
    expect(await provider.exists(key)).toBe(true);
    const readBack = await provider.read(key);
    expect(readBack.equals(data)).toBe(true);
  });

  it('exists() returnerar false för en fil som inte finns', async () => {
    expect(await provider.exists('brfs/x/documents/y/original.pdf')).toBe(
      false,
    );
  });

  it('avvisar brfId med path traversal-tecken', async () => {
    await expect(
      provider.save({
        brfId: '../../etc',
        documentId: 'doc1',
        fileName: 'original.pdf',
        data: Buffer.from('x'),
      }),
    ).rejects.toThrow();
  });

  it('avvisar documentId med path traversal-tecken', async () => {
    await expect(
      provider.save({
        brfId: 'brf1',
        documentId: '../../../etc/passwd',
        fileName: 'original.pdf',
        data: Buffer.from('x'),
      }),
    ).rejects.toThrow();
  });

  it('avvisar okänt filnamn (skyddar mot att originalFilename används direkt)', async () => {
    await expect(
      provider.save({
        brfId: 'brf1',
        documentId: 'doc1',
        fileName: '../../../evil.sh',
        data: Buffer.from('x'),
      }),
    ).rejects.toThrow();
  });

  it('avvisar en manipulerad key med ".." vid läsning', async () => {
    await expect(provider.read('brfs/../../../etc/passwd')).rejects.toThrow();
  });

  it('skriver aldrig utanför rootDir även om key konstrueras för att peka utåt', async () => {
    // Detta kan inte hända via save() (som alltid bygger key:en själv), men
    // vi verifierar ändå resolvePath-skyddet direkt via read() med en
    // absolut-liknande key.
    await expect(provider.read('/etc/passwd')).rejects.toThrow();
  });
});

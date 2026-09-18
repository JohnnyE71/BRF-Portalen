import 'dotenv/config';
const { loadLantmaterietConfig } = await import('./dist/src/lantmateriet/config/lantmateriet-config.js');
const { LantmaterietAuthService } = await import('./dist/src/lantmateriet/auth/lantmateriet-auth.service.js');
const { LantmaterietHttpClient, buildLantmaterietUrl } = await import('./dist/src/lantmateriet/http/lantmateriet-http-client.js');

const config = loadLantmaterietConfig();
const auth = new LantmaterietAuthService(config);
const http = new LantmaterietHttpClient(config, auth);
const url = buildLantmaterietUrl(config.byggnadBaseUrl, 'fce1c0ea-dabb-4da6-a5e6-797224586bfe') + '?includeData=basinformation%2Cgeometri&srid=3006';
const res = await http.getJson(url);
console.log(JSON.stringify(res.data, null, 2).slice(0, 2500));

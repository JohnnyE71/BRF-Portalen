import 'dotenv/config';
const { loadLantmaterietConfig } = await import('./dist/src/lantmateriet/config/lantmateriet-config.js');
const { LantmaterietAuthService } = await import('./dist/src/lantmateriet/auth/lantmateriet-auth.service.js');
const { LantmaterietHttpClient } = await import('./dist/src/lantmateriet/http/lantmateriet-http-client.js');
const { buildLantmaterietUrl } = await import('./dist/src/lantmateriet/http/lantmateriet-http-client.js');

const config = loadLantmaterietConfig();
const auth = new LantmaterietAuthService(config);
const http = new LantmaterietHttpClient(config, auth);
const id = '5eab6b06-7610-4c59-9fc7-b9a3c4f203f0';
const url = buildLantmaterietUrl(config.belagenhetsadressBaseUrl, id) + '?srid=3006&includeData=total';
const res = await http.getJson(url);
console.log(JSON.stringify(res.data, null, 2));

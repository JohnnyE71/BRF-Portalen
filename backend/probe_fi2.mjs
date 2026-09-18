import 'dotenv/config';
const { loadLantmaterietConfig } = await import('./dist/src/lantmateriet/config/lantmateriet-config.js');
const { LantmaterietAuthService } = await import('./dist/src/lantmateriet/auth/lantmateriet-auth.service.js');

const config = loadLantmaterietConfig();
const auth = new LantmaterietAuthService(config);
const token = await auth.getAccessToken();
const url = config.ogcFeaturesBaseUrl + '/fastighetsindelning/collections/registerenhetsomradesytor/items?registerenhetsreferens=909a6a65-b80c-90ec-e040-ed8f66444c3f';
const res = await fetch(url, { headers: { Authorization: 'Bearer ' + token, Accept: 'application/geo+json' } });
const data = await res.json();
console.log(JSON.stringify(data, null, 2).slice(0, 3000));

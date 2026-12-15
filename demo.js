// `npm run demo`: the site with sample data, for working on its look without an Owlets server.
//
// It starts a pretend data service on this machine that answers from the recordings in
// test/fixtures (real answers from 2026-12-15, cut down to a few games), and the site reading it.
// The prices are old, so the site's clock starts at the moment they were recorded and runs
// from there, and the service moves the feed's own times on with it (demoRoutes in
// test/helpers.js), so the sample never reads as "not updating". This is for development,
// never for a public site.

import http from 'node:http';
import { demoRoutes, RECORDED_AT } from './test/helpers.js';
import { createApp } from './src/app.js';

const started = Date.now();
const service = http.createServer((req, res) => {
  const answer = demoRoutes(Date.now() - started)[req.url] ?? { status: 404, body: { success: false, error: 'Not found' } };
  // The answer's Date is the data service's clock (see sentAt in src/normalize.js): the demo's.
  res.writeHead(answer.status ?? 200, { 'content-type': 'application/json', date: new Date(RECORDED_AT + (Date.now() - started)).toUTCString() });
  res.end(JSON.stringify(answer.body));
});
await new Promise((resolve) => service.listen(0, '127.0.0.1', resolve));

const sample = { SITE_NAME: 'Sample data', SPORTS: 'nba,nhl,mlb,soccer', FOOTER_NOTE: 'Sample data recorded on 2026-12-15. These are not current prices.' };
const now = () => RECORDED_AT + (Date.now() - started);
const app = createApp({ now, env: { ...sample, ...process.env, OWLS_INSIGHT_BASE_URL: `http://127.0.0.1:${service.address().port}` } });
const port = await app.listen();
console.log(`[demo] Sample data, not current prices. Open http://127.0.0.1:${port}`);

for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => process.exit(0));

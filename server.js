// The website. `npm start` runs this file.
//
// It reads its settings from environment variables (README.md lists them), keeps the latest
// odds in memory, and serves the pages on PORT (3000 unless set).

import { createApp } from './src/app.js';

const app = createApp();

app.listen().then(
  (port) => console.log(`[site] ${app.config.siteName} is listening on http://${app.config.host}:${port}`),
  (error) => {
    console.error(`[site] could not start: ${error.message}`);
    process.exit(1);
  },
);

// A deploy or restart sends SIGTERM: finish the requests in flight, then leave.
for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => {
    console.log(`[site] ${signal}: closing`);
    setTimeout(() => process.exit(0), 5000).unref();
    app.close().then(() => process.exit(0));
  });
}

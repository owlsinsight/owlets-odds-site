// Puts the pieces together: settings -> poller -> web server.
// server.js starts it; the tests start it too, against a pretend data source.

import http from 'node:http';
import { loadConfig } from './config.js';
import { createUpstream } from './upstream.js';
import { createPoller } from './poller.js';
import { createSite } from './site.js';
import { createMembers } from './members.js';

export function createApp({ env = process.env, now = Date.now, log = console.log, config = loadConfig(env, log), gate, fetchImpl = fetch } = {}) {
  const get = createUpstream(config.source);
  const poller = createPoller({ config, get, now, log, gate });
  const members = createMembers({ members: config.members, siteName: config.siteName, siteUrl: config.siteUrl, now, log, fetchImpl });
  const { handle, site } = createSite({ config, cache: poller.cache, paused: poller.paused, members, now, log });
  const server = http.createServer(handle);
  server.headersTimeout = 10_000;
  server.requestTimeout = 15_000;
  server.keepAliveTimeout = 30_000;

  return {
    config,
    poller,
    site,
    server,
    // Starts polling and listening. Resolves with the port once the site is up.
    listen() {
      poller.start();
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(config.port, config.host, () => {
          server.off('error', reject);
          server.on('error', (error) => log(`[site] ${error.message}`)); // logged, never a crash
          resolve(server.address().port);
        });
      });
    },
    // Stops polling and closes the server, letting requests in flight finish.
    close() {
      poller.stop();
      get.close();
      return new Promise((resolve) => {
        server.close(() => resolve());
        server.closeIdleConnections();
      });
    },
  };
}

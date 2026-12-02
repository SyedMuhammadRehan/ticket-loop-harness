'use strict';
// Serves the API over HTTP: node src/api/server.js [port]
const http = require('http');
const { seedStore } = require('../store.js');
const { createApp } = require('./app.js');

const DEFAULT_PORT = 4100;
const MAX_BODY_BYTES = 1024 * 1024;

function start(port = DEFAULT_PORT, store = seedStore()) {
  const handle = createApp(store);
  const server = http.createServer((req, res) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        res.writeHead(413, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'TOO_LARGE' }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (res.writableEnded) return;
      const url = new URL(req.url, 'http://localhost');
      const result = handle({ method: req.method, path: url.pathname, headers: req.headers, body: Buffer.concat(chunks).toString('utf8') });
      res.writeHead(result.status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(result.body));
    });
  });
  return new Promise((resolve) => server.listen(port, () => resolve(server)));
}

if (require.main === module) {
  const port = Number(process.argv[2]) || DEFAULT_PORT;
  start(port).then(() => process.stdout.write(`ledgerline listening on ${port}\n`));
}

module.exports = { start };

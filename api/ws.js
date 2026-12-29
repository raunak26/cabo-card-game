const http = require('node:http');
const { PollingQueueClient } = require('@vercel/queue');
const { attachRooms } = require('../rooms');

const server = http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify({ service: 'cabo', transport: 'websocket' }));
});

// All connections must use the same region, including across deployments.
const queue = new PollingQueueClient({ region: 'iad1', deploymentId: null });
attachRooms(server, queue);
module.exports = server;

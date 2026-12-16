#!/usr/bin/env node
/* MawaeNet HOF sidecar — no dependencies.
   GET  /api/hof → JSON array of Hall of Fame record lines.
   POST /api/hof → append one record (raw body line) to the persistent file.
   File: app/persistent/NPC_Hall_of_Fame.txt (created from seeds if missing). */
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');

const FILE = path.join(__dirname, '..', 'persistent', 'NPC_Hall_of_Fame.txt');
fs.mkdirSync(path.dirname(FILE), { recursive: true });
if (!fs.existsSync(FILE)) fs.writeFileSync(FILE, '');

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

const server = http.createServer((req, res) => {
  if (req.method === 'OPTIONS') { res.writeHead(204, CORS); return res.end(); }
  if (req.url.split('?')[0] === '/api/hof') {
    if (req.method === 'GET') {
      const lines = fs.readFileSync(FILE, 'utf8').split('\n').filter(l => l.trim());
      res.writeHead(200, Object.assign({ 'Content-Type': 'application/json' }, CORS));
      return res.end(JSON.stringify({ entries: lines }));
    }
    if (req.method === 'POST') {
      let body = '';
      req.on('data', c => { body += c; if (body.length > 10000) req.destroy(); });
      req.on('end', () => {
        const line = body.trim();
        if (!line) { res.writeHead(400, CORS); return res.end('empty'); }
        fs.appendFileSync(FILE, line + '\n');
        res.writeHead(201, CORS);
        res.end('ok');
      });
      return;
    }
  }
  res.writeHead(404, CORS);
  res.end('not found');
});

const PORT = parseInt(process.env.HOF_PORT || '8731', 10);
server.listen(PORT, '127.0.0.1', () => console.log('hof-sidecar on :' + PORT));
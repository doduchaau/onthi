'use strict';

const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { createDatabase } = require('./src/db');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
};

const MAX_BODY_BYTES = 2 * 1024 * 1024; // 2 MB

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function readRequestBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let totalBytes = 0;

    req.on('data', (chunk) => {
      totalBytes += chunk.length;
      if (totalBytes > MAX_BODY_BYTES) {
        const err = new Error('Dữ liệu gửi lên quá lớn.');
        err.statusCode = 413;
        reject(err);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch {
        const err = new Error('Định dạng JSON không hợp lệ.');
        err.statusCode = 400;
        reject(err);
      }
    });

    req.on('error', reject);
  });
}

function serveStaticFile(reqPath, publicDir, res) {
  const normalized = reqPath === '/' ? '/index.html' : reqPath;
  const safePath = path.normalize(normalized).replace(/^(\.\.[/\\])+/, '');
  const fullPath = path.join(publicDir, safePath);

  if (!fullPath.startsWith(publicDir)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }

  fs.stat(fullPath, (err, stat) => {
    if (err || !stat.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }

    const ext = path.extname(fullPath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream'
    });
    fs.createReadStream(fullPath).pipe(res);
  });
}

function createAppServer(options = {}) {
  const publicDir = options.publicDir || path.join(__dirname, 'public');
  const dbOptions = {
    forceJson: process.env.DB_ENGINE !== 'sqlite',
    ...(options.dbOptions || {})
  };
  const db = options.db || createDatabase(dbOptions);

  const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const pathname = reqUrl.pathname;
    const method = req.method || 'GET';

    try {
      if (pathname === '/api/health' && method === 'GET') {
        const letters = db.listLetters();
        sendJson(res, 200, {
          ok: true,
          engine: db.engine,
          count: letters.length
        });
        return;
      }

      if (pathname === '/api/letters' && method === 'GET') {
        const items = db.listLetters();
        sendJson(res, 200, { items, engine: db.engine });
        return;
      }

      if (pathname === '/api/letters' && method === 'POST') {
        const body = await readRequestBody(req);
        const created = db.createLetter(body);
        sendJson(res, 201, { item: created });
        return;
      }

      if (pathname === '/api/letters/import' && method === 'POST') {
        const body = await readRequestBody(req);
        const items = Array.isArray(body) ? body : body.items;
        const result = db.importLetters(items);
        sendJson(res, 200, result);
        return;
      }

      if (pathname.startsWith('/api/letters/')) {
        const id = decodeURIComponent(pathname.slice('/api/letters/'.length));
        if (!id || id.includes('/')) {
          sendJson(res, 404, { error: 'Không tìm thấy bài viết.' });
          return;
        }

        if (method === 'GET') {
          const item = db.getLetter(id);
          if (!item) {
            sendJson(res, 404, { error: 'Không tìm thấy bài ôn tập.' });
            return;
          }
          sendJson(res, 200, { item });
          return;
        }

        if (method === 'PUT') {
          const body = await readRequestBody(req);
          const updated = db.updateLetter(id, body);
          if (!updated) {
            sendJson(res, 404, { error: 'Không tìm thấy bài để cập nhật.' });
            return;
          }
          sendJson(res, 200, { item: updated });
          return;
        }

        if (method === 'DELETE') {
          const deleted = db.deleteLetter(id);
          if (!deleted) {
            sendJson(res, 404, { error: 'Không tìm thấy bài để xóa.' });
            return;
          }
          sendJson(res, 200, { ok: true, id });
          return;
        }
      }

      if (pathname.startsWith('/api/')) {
        sendJson(res, 404, { error: 'API endpoint không tồn tại.' });
        return;
      }

      if (method !== 'GET' && method !== 'HEAD') {
        res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Method Not Allowed');
        return;
      }

      serveStaticFile(pathname, publicDir, res);
    } catch (err) {
      const status = err.statusCode || 500;
      sendJson(res, status, { error: err.message || 'Lỗi máy chủ nội bộ.' });
    }
  });

  server.db = db;
  return server;
}

if (require.main === module) {
  const port = Number(process.env.PORT) || 3000;
  const host = process.env.HOST || '127.0.0.1';
  const server = createAppServer();

  server.listen(port, host, () => {
    console.log(`Server running at http://${host}:${port} (DB engine: ${server.db.engine})`);
  });

  const shutdown = () => {
    server.close(() => {
      server.db.close();
      process.exit(0);
    });
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

module.exports = {
  createAppServer
};

const { createServer } = require('node:http');
const { DatabaseSync } = require('node:sqlite');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const appDir = path.resolve(__dirname);
const port = Number(process.env.PORT) || 3000;
const host = process.env.HOST || (process.env.NODE_ENV === 'production' ? '0.0.0.0' : '127.0.0.1');
const dataDir = path.resolve(process.env.ADMISSIONS_DATA_DIR || path.join(appDir, 'private'));

if (process.env.NODE_ENV === 'production') {
  const dataIsPublic = dataDir === appDir || dataDir.startsWith(appDir + path.sep);
  if (!process.env.ADMISSIONS_DATA_DIR || dataIsPublic) {
    throw new Error('Set ADMISSIONS_DATA_DIR to a private persistent directory outside the website files before production use.');
  }
}

fs.mkdirSync(dataDir, { recursive: true });
const db = new DatabaseSync(path.join(dataDir, 'admissions.sqlite'));
db.exec(`
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS applications (
    id TEXT PRIMARY KEY,
    reference TEXT NOT NULL UNIQUE,
    parent_name TEXT NOT NULL,
    parent_email TEXT NOT NULL,
    parent_phone TEXT NOT NULL,
    child_name TEXT NOT NULL,
    level TEXT NOT NULL,
    school_type TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'received',
    created_at TEXT NOT NULL
  )
`);

const allowedLevels = new Set(['Crèche', 'Primary', 'Secondary']);
const allowedTypes = new Set(['Day', 'Boarding']);
const mimeTypes = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon'
};
const recentSubmissions = new Map();
const clean = value => typeof value === 'string' ? value.trim() : '';

function sendJson(res, status, body) {
  const bytes = Buffer.from(JSON.stringify(body));
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': bytes.length,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  res.end(bytes);
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', chunk => {
      body += chunk;
      if (Buffer.byteLength(body) > 20_000) {
        reject(Object.assign(new Error('Request is too large.'), { status: 413 }));
        req.destroy();
      }
    });
    req.on('end', () => {
      try { resolve(JSON.parse(body || '{}')); }
      catch { reject(Object.assign(new Error('Please send a valid application form.'), { status: 400 })); }
    });
    req.on('error', reject);
  });
}

function rateLimited(req) {
  const now = Date.now();
  const key = req.socket.remoteAddress || 'unknown';
  const entries = (recentSubmissions.get(key) || []).filter(time => now - time < 15 * 60 * 1000);
  if (entries.length >= 5) return true;
  entries.push(now);
  recentSubmissions.set(key, entries);
  return false;
}

async function handleApplication(req, res) {
  if (rateLimited(req)) {
    return sendJson(res, 429, { error: 'Too many applications were sent from this connection. Please try again later.' });
  }

  let body;
  try { body = await readJson(req); }
  catch (error) { return sendJson(res, error.status || 400, { error: error.message }); }

  if (clean(body.website)) return sendJson(res, 202, { received: true });

  const application = {
    parentName: clean(body.parentName),
    parentEmail: clean(body.parentEmail).toLowerCase(),
    parentPhone: clean(body.parentPhone),
    childName: clean(body.childName),
    level: clean(body.level),
    schoolType: clean(body.schoolType)
  };
  const fields = [];
  if (!application.parentName || application.parentName.length > 100) fields.push('parentName');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(application.parentEmail) || application.parentEmail.length > 254) fields.push('parentEmail');
  if (application.parentPhone.length < 7 || application.parentPhone.length > 30) fields.push('parentPhone');
  if (!application.childName || application.childName.length > 100) fields.push('childName');
  if (!allowedLevels.has(application.level)) fields.push('level');
  if (!allowedTypes.has(application.schoolType)) fields.push('schoolType');
  if (fields.length) return sendJson(res, 400, { error: 'Please check the highlighted fields.', fields });

  const id = crypto.randomUUID();
  const reference = `MG-${new Date().getUTCFullYear()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  const createdAt = new Date().toISOString();

  try {
    db.prepare(`
      INSERT INTO applications
        (id, reference, parent_name, parent_email, parent_phone, child_name, level, school_type, created_at)
      VALUES
        (@id, @reference, @parentName, @parentEmail, @parentPhone, @childName, @level, @schoolType, @createdAt)
    `).run({ id, reference, ...application, createdAt });
  } catch (error) {
    console.error('Could not save an admissions application:', error.message);
    return sendJson(res, 500, { error: 'We could not save your application. Please try again or contact the school.' });
  }

  return sendJson(res, 201, { received: true, reference });
}

const server = createServer(async (req, res) => {
  const requestUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  if (req.method === 'POST' && requestUrl.pathname === '/api/applications') {
    return handleApplication(req, res);
  }
  if (requestUrl.pathname.startsWith('/api/')) {
    return sendJson(res, 404, { error: 'This service is not available.' });
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return sendJson(res, 405, { error: 'Method not allowed.' });
  }

  let pathname;
  try { pathname = decodeURIComponent(requestUrl.pathname); }
  catch { return sendJson(res, 400, { error: 'Invalid path.' }); }
  if (pathname === '/') pathname = '/index.html';
  if (pathname.startsWith('/private/') || pathname.startsWith('/server.js')) {
    res.writeHead(404).end();
    return;
  }

  const filePath = path.resolve(appDir, `.${pathname}`);
  if (!filePath.startsWith(appDir + path.sep) || !mimeTypes[path.extname(filePath).toLowerCase()]) {
    res.writeHead(404).end();
    return;
  }

  fs.readFile(filePath, (error, file) => {
    if (error) {
      res.writeHead(error.code === 'ENOENT' ? 404 : 500).end();
      return;
    }
    res.writeHead(200, {
      'Content-Type': mimeTypes[path.extname(filePath).toLowerCase()],
      'Content-Length': file.length,
      'X-Content-Type-Options': 'nosniff'
    });
    if (req.method === 'HEAD') return res.end();
    res.end(file);
  });
});

server.listen(port, host, () => {
  console.log(`MaryGold admissions prototype listening on http://${host}:${port}`);
});

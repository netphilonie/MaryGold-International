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
    email_updates INTEGER NOT NULL DEFAULT 0,
    last_weekly_email_at TEXT,
    created_at TEXT NOT NULL
  )
`);

const applicationColumns = new Set(db.prepare('PRAGMA table_info(applications)').all().map(column => column.name));
if (!applicationColumns.has('email_updates')) db.exec('ALTER TABLE applications ADD COLUMN email_updates INTEGER NOT NULL DEFAULT 0');
if (!applicationColumns.has('last_weekly_email_at')) db.exec('ALTER TABLE applications ADD COLUMN last_weekly_email_at TEXT');

const allowedLevels = new Set(['Crèche', 'Primary', 'Secondary']);
const allowedTypes = new Set(['Day', 'Boarding']);
const allowedStatuses = new Set(['received', 'under_review', 'assessment_scheduled', 'accepted', 'declined']);
const statusLabels = {
  received: 'Received',
  under_review: 'Under review',
  assessment_scheduled: 'Assessment scheduled',
  accepted: 'Accepted',
  declined: 'Not accepted'
};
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
const emailReady = Boolean(process.env.RESEND_API_KEY && process.env.EMAIL_FROM);
const weeklyInterval = 60 * 60 * 1000;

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

async function sendParentEmail(to, subject, text, idempotencyKey) {
  if (!emailReady) return false;
  try {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${process.env.RESEND_API_KEY}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': idempotencyKey
      },
      body: JSON.stringify({ from: process.env.EMAIL_FROM, to: [to], subject, text })
    });
    if (!response.ok) {
      const details = await response.text();
      console.error('Parent email provider returned an error:', response.status, details.slice(0, 500));
      return false;
    }
    return true;
  } catch (error) {
    console.error('Could not send parent email:', error.message);
    return false;
  }
}

function emailText(status, reference, kind = 'status') {
  const label = statusLabels[status];
  if (kind === 'received') {
    return `Hello,\n\nWe have received your MaryGold International admissions application. Your reference number is ${reference}. We will send a weekly progress update and an email when the application status changes.\n\nPlease contact the school office if you have questions.\nMaryGold International`;
  }
  if (kind === 'weekly') {
    return `Hello,\n\nThis is your weekly MaryGold International admissions progress update for application ${reference}. Its current status is: ${label}.\n\nPlease contact the school office if you have questions.\nMaryGold International`;
  }
  return `Hello,\n\nThe status of the MaryGold International admissions application with reference ${reference} has changed to: ${label}.\n\nPlease contact the school office for any next steps or questions.\nMaryGold International`;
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
    schoolType: clean(body.schoolType),
    emailUpdates: body.emailUpdates === 'yes'
  };
  const fields = [];
  if (!application.parentName || application.parentName.length > 100) fields.push('parentName');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(application.parentEmail) || application.parentEmail.length > 254) fields.push('parentEmail');
  if (application.parentPhone.length < 7 || application.parentPhone.length > 30) fields.push('parentPhone');
  if (!application.childName || application.childName.length > 100) fields.push('childName');
  if (!allowedLevels.has(application.level)) fields.push('level');
  if (!allowedTypes.has(application.schoolType)) fields.push('schoolType');
  if (!application.emailUpdates) fields.push('emailUpdates');
  if (fields.length) return sendJson(res, 400, { error: 'Please check the highlighted fields.', fields });

  const id = crypto.randomUUID();
  const reference = `MG-${new Date().getUTCFullYear()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  const createdAt = new Date().toISOString();

  try {
    db.prepare(`
      INSERT INTO applications
        (id, reference, parent_name, parent_email, parent_phone, child_name, level, school_type, email_updates, last_weekly_email_at, created_at)
      VALUES
        (@id, @reference, @parentName, @parentEmail, @parentPhone, @childName, @level, @schoolType, 1, @createdAt, @createdAt)
    `).run({ id, reference, parentName: application.parentName, parentEmail: application.parentEmail, parentPhone: application.parentPhone, childName: application.childName, level: application.level, schoolType: application.schoolType, createdAt });
  } catch (error) {
    console.error('Could not save an admissions application:', error.message);
    return sendJson(res, 500, { error: 'We could not save your application. Please try again or contact the school.' });
  }

  const emailSent = await sendParentEmail(
    application.parentEmail,
    'MaryGold admissions application received',
    emailText('received', reference),
    `application-received/${reference}`
  );
  return sendJson(res, 201, { received: true, reference, emailSent, emailConfigured: emailReady });
}

function adminAuthorized(req) {
  const expected = process.env.ADMIN_API_TOKEN || '';
  const supplied = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!expected || !supplied) return false;
  const expectedBytes = Buffer.from(expected);
  const suppliedBytes = Buffer.from(supplied);
  return expectedBytes.length === suppliedBytes.length && crypto.timingSafeEqual(expectedBytes, suppliedBytes);
}

async function handleStatusUpdate(req, res, reference) {
  if (!process.env.ADMIN_API_TOKEN) return sendJson(res, 503, { error: 'Status updates are not configured on this server.' });
  if (!adminAuthorized(req)) return sendJson(res, 401, { error: 'Admin authorization is required.' });
  if (!/^MG-\d{4}-[A-F0-9]{6}$/.test(reference)) return sendJson(res, 400, { error: 'Invalid application reference.' });

  let body;
  try { body = await readJson(req); }
  catch (error) { return sendJson(res, error.status || 400, { error: error.message }); }
  const nextStatus = clean(body.status);
  if (!allowedStatuses.has(nextStatus)) return sendJson(res, 400, { error: 'Choose a valid application status.' });

  const application = db.prepare('SELECT id, reference, parent_email, status, email_updates FROM applications WHERE reference = ?').get(reference);
  if (!application) return sendJson(res, 404, { error: 'Application not found.' });
  if (application.status === nextStatus) return sendJson(res, 200, { updated: false, status: nextStatus });

  db.prepare('UPDATE applications SET status = ? WHERE reference = ?').run(nextStatus, reference);
  let emailSent = false;
  if (application.email_updates) {
    emailSent = await sendParentEmail(
      application.parent_email,
      'MaryGold admissions application update',
      emailText(nextStatus, reference),
      `status/${reference}/${nextStatus}`
    );
  }
  return sendJson(res, 200, { updated: true, status: nextStatus, emailSent, emailConfigured: emailReady });
}

let weeklyCheckRunning = false;
async function sendDueWeeklyUpdates() {
  if (weeklyCheckRunning || !emailReady) return;
  weeklyCheckRunning = true;
  try {
    const dueBefore = Date.now() - 7 * 24 * 60 * 60 * 1000;
    const applications = db.prepare(`
      SELECT id, reference, parent_email, status, last_weekly_email_at
      FROM applications WHERE email_updates = 1
    `).all();
    for (const application of applications) {
      const lastSent = Date.parse(application.last_weekly_email_at || '');
      if (Number.isFinite(lastSent) && lastSent > dueBefore) continue;
      const sentAt = new Date().toISOString();
      const sent = await sendParentEmail(
        application.parent_email,
        'Weekly MaryGold admissions progress update',
        emailText(application.status, application.reference, 'weekly'),
        `weekly/${application.reference}/${sentAt.slice(0, 10)}`
      );
      if (sent) db.prepare('UPDATE applications SET last_weekly_email_at = ? WHERE id = ?').run(sentAt, application.id);
    }
  } catch (error) {
    console.error('Could not process weekly parent updates:', error.message);
  } finally {
    weeklyCheckRunning = false;
  }
}

if (!emailReady) {
  console.warn('Parent email delivery is disabled. Set RESEND_API_KEY and EMAIL_FROM to enable it.');
}

const server = createServer(async (req, res) => {
  const requestUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  if (req.method === 'POST' && requestUrl.pathname === '/api/applications') {
    return handleApplication(req, res);
  }
  const statusMatch = requestUrl.pathname.match(/^\/api\/applications\/([^/]+)\/status$/);
  if (req.method === 'PATCH' && statusMatch) {
    return handleStatusUpdate(req, res, decodeURIComponent(statusMatch[1]));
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
  void sendDueWeeklyUpdates();
});
setInterval(() => void sendDueWeeklyUpdates(), weeklyInterval).unref();

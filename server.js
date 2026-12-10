const express = require('express');
const rateLimit = require('express-rate-limit');
const Database = require('better-sqlite3');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const app = express();
const port = Number(process.env.PORT) || 3000;
const host = process.env.HOST || (process.env.NODE_ENV === 'production' ? '0.0.0.0' : '127.0.0.1');
const privateDir = path.resolve(process.env.ADMISSIONS_DATA_DIR || path.join(__dirname, 'private'));
const projectDir = path.resolve(__dirname);

if (process.env.NODE_ENV === 'production') {
  const insidePublicProject = privateDir === projectDir || privateDir.startsWith(projectDir + path.sep);
  if (!process.env.ADMISSIONS_DATA_DIR || insidePublicProject) {
    throw new Error('Set ADMISSIONS_DATA_DIR to a private persistent directory outside the website files before production use.');
  }
}

fs.mkdirSync(privateDir, { recursive: true });
const db = new Database(path.join(privateDir, 'admissions.sqlite'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.exec(`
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

app.disable('x-powered-by');
app.use(express.json({ limit: '20kb' }));

// Keep the database directory unreachable through the public static website.
app.use('/private', (_req, res) => res.sendStatus(404));

const applicationLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Too many applications were sent from this connection. Please try again later.' }
});

const allowedLevels = new Set(['Crèche', 'Primary', 'Secondary']);
const allowedTypes = new Set(['Day', 'Boarding']);
const clean = value => typeof value === 'string' ? value.trim() : '';

app.post('/api/applications', applicationLimiter, (req, res) => {
  const body = req.body || {};

  // Quietly accept bot traps without storing the submitted content.
  if (clean(body.website)) return res.status(202).json({ received: true });

  const application = {
    parentName: clean(body.parentName),
    parentEmail: clean(body.parentEmail).toLowerCase(),
    parentPhone: clean(body.parentPhone),
    childName: clean(body.childName),
    level: clean(body.level),
    schoolType: clean(body.schoolType)
  };

  const errors = [];
  if (!application.parentName || application.parentName.length > 100) errors.push('parentName');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(application.parentEmail) || application.parentEmail.length > 254) errors.push('parentEmail');
  if (application.parentPhone.length < 7 || application.parentPhone.length > 30) errors.push('parentPhone');
  if (!application.childName || application.childName.length > 100) errors.push('childName');
  if (!allowedLevels.has(application.level)) errors.push('level');
  if (!allowedTypes.has(application.schoolType)) errors.push('schoolType');

  if (errors.length) return res.status(400).json({ error: 'Please check the highlighted fields.', fields: errors });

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
    return res.status(500).json({ error: 'We could not save your application. Please try again or contact the school.' });
  }

  return res.status(201).json({ received: true, reference });
});

app.use(express.static(__dirname, { index: 'index.html', dotfiles: 'deny' }));

app.use((error, _req, res, _next) => {
  if (error instanceof SyntaxError && 'body' in error) {
    return res.status(400).json({ error: 'Please send a valid application form.' });
  }
  console.error('Request failed:', error.message);
  return res.status(500).json({ error: 'Something went wrong. Please try again later.' });
});

app.listen(port, host, () => {
  console.log(`MaryGold admissions prototype listening on http://${host}:${port}`);
});

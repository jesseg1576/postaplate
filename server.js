'use strict';

/**
 * Post a Plate — standalone public web app.
 *
 * A conversation platform: anyone posts a "plate" (photo, short video,
 * question, lesson, or take) at a category "table"; the public responds
 * with star ratings, one-line reviews, caption remixes, upvotes, and
 * verdict votes. 3 reports hide a plate.
 *
 * A separate Book & Movie Reviews section holds long-form reviews: a title
 * (book or movie) carries the host's featured review and star rating plus
 * community reviews with their own average. 3 reports hide a review.
 *
 * Stack: Node.js + Express + SQLite (built-in node:sqlite) + multer.
 * No build step. Run: npm install && npm start
 */

const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const express = require('express');
const multer = require('multer');
const { DatabaseSync } = require('node:sqlite');

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------

const PORT = process.env.PORT || 3000;
const ROOT = __dirname;
const DATA_DIR = path.join(ROOT, 'data');
const UPLOAD_DIR = process.env.UPLOADS_DIR
  ? path.resolve(process.env.UPLOADS_DIR)
  : path.join(ROOT, 'uploads');
const DB_PATH = process.env.DATABASE_PATH || path.join(DATA_DIR, 'postaplate.db');
const MAX_VIDEO_BYTES = 30 * 1024 * 1024; // 30 MB
const MAX_IMAGE_BYTES = 15 * 1024 * 1024; // 15 MB
const REPORT_HIDE_THRESHOLD = 3;
const MAX_REVIEW_CHARS = 5000; // long-form book/movie reviews

const TABLES = [
  'Books & Movies',
  'Dating',
  'Vacations',
  'Work',
  'Dress Tips',
  'Cooking & Grilling',
  'Collectibles',
  'Stock Trading',
  'Family Holidays',
  'Wild Card',
];

const DAILY_QUESTIONS = [
  "What's one life lesson you wish you learned at 20?",
  "If money wasn't a factor, what would you do tomorrow?",
  "What's the most underrated skill for success?",
  "What's one thing AI won't replace?",
  "What's the best advice you've ever received?",
];

const IMAGE_TYPES = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'image/avif': '.avif',
};
const VIDEO_TYPES = {
  'video/mp4': '.mp4',
  'video/webm': '.webm',
};

// ---------------------------------------------------------------------------
// Storage setup
// ---------------------------------------------------------------------------

fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL;');
db.exec(`
  CREATE TABLE IF NOT EXISTS plates (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    title       TEXT    NOT NULL,
    body        TEXT    NOT NULL DEFAULT '',
    table_name  TEXT    NOT NULL,
    media_type  TEXT    CHECK (media_type IN ('image', 'video') OR media_type IS NULL),
    media_file  TEXT,
    reports     INTEGER NOT NULL DEFAULT 0,
    hidden      INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT    NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS ratings (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    plate_id   INTEGER NOT NULL REFERENCES plates(id) ON DELETE CASCADE,
    stars      INTEGER NOT NULL CHECK (stars BETWEEN 1 AND 5),
    created_at TEXT    NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS reviews (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    plate_id   INTEGER NOT NULL REFERENCES plates(id) ON DELETE CASCADE,
    kind       TEXT    NOT NULL CHECK (kind IN ('review', 'remix')),
    text       TEXT    NOT NULL,
    upvotes    INTEGER NOT NULL DEFAULT 0,
    created_at TEXT    NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS verdict_votes (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    plate_id   INTEGER NOT NULL REFERENCES plates(id) ON DELETE CASCADE,
    choice     TEXT    NOT NULL CHECK (choice IN ('serve', 'sendback')),
    created_at TEXT    NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_ratings_plate  ON ratings(plate_id);
  CREATE INDEX IF NOT EXISTS idx_reviews_plate  ON reviews(plate_id);
  CREATE INDEX IF NOT EXISTS idx_verdicts_plate ON verdict_votes(plate_id);

  -- Book & Movie Reviews: a title (book or movie) plus its long-form reviews.
  -- Exactly one featured host review per title in practice (the first
  -- host-flagged one); community reviews carry the community average.
  CREATE TABLE IF NOT EXISTS titles (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    title      TEXT    NOT NULL,
    type       TEXT    NOT NULL CHECK (type IN ('Book', 'Movie')),
    creator    TEXT    NOT NULL,
    year       INTEGER,
    cover_file TEXT,
    created_at TEXT    NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS title_reviews (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    title_id   INTEGER NOT NULL REFERENCES titles(id) ON DELETE CASCADE,
    is_host    INTEGER NOT NULL DEFAULT 0,
    name       TEXT    NOT NULL DEFAULT '',
    rating     INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
    text       TEXT    NOT NULL,
    spoiler    INTEGER NOT NULL DEFAULT 0,
    upvotes    INTEGER NOT NULL DEFAULT 0,
    reports    INTEGER NOT NULL DEFAULT 0,
    hidden     INTEGER NOT NULL DEFAULT 0,
    created_at TEXT    NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_title_reviews_title ON title_reviews(title_id);
`);

// ---------------------------------------------------------------------------
// Uploads (multer) — one file per plate: a photo OR a video, never both.
// Type is validated from the multipart mimetype AND the file extension, and
// the stored file gets a fresh random name with a canonical extension.
// ---------------------------------------------------------------------------

const EXT_TO_KIND = {};
for (const [mime, ext] of Object.entries(IMAGE_TYPES)) EXT_TO_KIND[ext] = { kind: 'image', mime };
for (const [mime, ext] of Object.entries(VIDEO_TYPES)) EXT_TO_KIND[ext] = { kind: 'video', mime };

const upload = multer({
  storage: multer.diskStorage({
    destination: UPLOAD_DIR,
    filename: (req, file, cb) => {
      const ext = path.extname(file.originalname || '').toLowerCase();
      const canonical = (EXT_TO_KIND[ext] && EXT_TO_KIND[ext].mime === file.mimetype)
        ? ext
        : (IMAGE_TYPES[file.mimetype] || VIDEO_TYPES[file.mimetype] || '.bin');
      cb(null, `${Date.now()}-${crypto.randomBytes(8).toString('hex')}${canonical}`);
    },
  }),
  limits: { fileSize: MAX_VIDEO_BYTES, files: 1 },
  fileFilter: (req, file, cb) => {
    const isImage = Object.prototype.hasOwnProperty.call(IMAGE_TYPES, file.mimetype);
    const isVideo = Object.prototype.hasOwnProperty.call(VIDEO_TYPES, file.mimetype);
    if (!isImage && !isVideo) {
      return cb(new Error('Only image files (JPG, PNG, GIF, WebP, AVIF) or videos (MP4, WebM) are allowed.'));
    }
    const ext = path.extname(file.originalname || '').toLowerCase();
    if (EXT_TO_KIND[ext] && EXT_TO_KIND[ext].mime !== file.mimetype) {
      return cb(new Error('File extension does not match its type.'));
    }
    req._uploadKind = isImage ? 'image' : 'video';
    cb(null, true);
  },
});

// Cover uploads for Book & Movie titles: images only, same size limit and
// random-name storage as plate photos.
const coverUpload = multer({
  storage: multer.diskStorage({
    destination: UPLOAD_DIR,
    filename: (req, file, cb) => {
      const ext = IMAGE_TYPES[file.mimetype] || '.bin';
      cb(null, `cover-${Date.now()}-${crypto.randomBytes(8).toString('hex')}${ext}`);
    },
  }),
  limits: { fileSize: MAX_IMAGE_BYTES, files: 1 },
  fileFilter: (req, file, cb) => {
    if (!Object.prototype.hasOwnProperty.call(IMAGE_TYPES, file.mimetype)) {
      return cb(new Error('Cover must be an image file (JPG, PNG, GIF, WebP, AVIF).'));
    }
    const ext = path.extname(file.originalname || '').toLowerCase();
    if (EXT_TO_KIND[ext] && EXT_TO_KIND[ext].mime !== file.mimetype) {
      return cb(new Error('File extension does not match its type.'));
    }
    cb(null, true);
  },
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function cleanText(value, maxLen) {
  if (typeof value !== 'string') return '';
  return value.replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

// Long-form review text: keep paragraph breaks, cap the length.
function cleanLongText(value, maxLen) {
  if (typeof value !== 'string') return '';
  return value
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, maxLen);
}

function parseBool(value) {
  return value === true || value === 1 || value === '1' || value === 'true' || value === 'on';
}

function parseStars(value) {
  const n = Number(value);
  return Number.isInteger(n) && n >= 1 && n <= 5 ? n : null;
}

function parseYear(value) {
  if (value === undefined || value === null || String(value).trim() === '') return { year: null };
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1000 || n > 2100) return { error: 'Year must be a four-digit year.' };
  return { year: n };
}

function getPlateRow(id) {
  return db.prepare('SELECT * FROM plates WHERE id = ?').get(id);
}

function plateToJson(row) {
  const rating = db.prepare(
    'SELECT COUNT(*) AS n, AVG(stars) AS avg FROM ratings WHERE plate_id = ?'
  ).get(row.id);
  const verdicts = db.prepare(
    `SELECT choice, COUNT(*) AS n FROM verdict_votes WHERE plate_id = ? GROUP BY choice`
  ).all(row.id);
  const verdict = { serve: 0, sendback: 0 };
  for (const v of verdicts) verdict[v.choice] = v.n;

  const items = db.prepare(
    'SELECT id, kind, text, upvotes, created_at FROM reviews WHERE plate_id = ? ORDER BY upvotes DESC, id ASC'
  ).all(row.id);

  return {
    id: row.id,
    title: row.title,
    body: row.body,
    table: row.table_name,
    mediaType: row.media_type,
    mediaUrl: row.media_file ? `/uploads/${row.media_file}` : null,
    createdAt: row.created_at,
    ratingCount: rating.n,
    ratingAvg: rating.avg ? Math.round(rating.avg * 10) / 10 : null,
    verdict,
    reviews: items.filter((i) => i.kind === 'review'),
    remixes: items.filter((i) => i.kind === 'remix'),
  };
}

function titleReviewToJson(row) {
  return {
    id: row.id,
    isHost: row.is_host === 1,
    name: row.name,
    rating: row.rating,
    text: row.text,
    spoiler: row.spoiler === 1,
    upvotes: row.upvotes,
    createdAt: row.created_at,
  };
}

function getTitleRow(id) {
  return db.prepare('SELECT * FROM titles WHERE id = ?').get(id);
}

function titleSummary(row) {
  const host = db.prepare(
    'SELECT rating FROM title_reviews WHERE title_id = ? AND is_host = 1 AND hidden = 0 ORDER BY id ASC LIMIT 1'
  ).get(row.id);
  const community = db.prepare(
    'SELECT COUNT(*) AS n, AVG(rating) AS avg FROM title_reviews WHERE title_id = ? AND is_host = 0 AND hidden = 0'
  ).get(row.id);
  const total = db.prepare(
    'SELECT COUNT(*) AS n FROM title_reviews WHERE title_id = ? AND hidden = 0'
  ).get(row.id);
  return {
    id: row.id,
    title: row.title,
    type: row.type,
    creator: row.creator,
    year: row.year,
    coverUrl: row.cover_file ? `/uploads/${row.cover_file}` : null,
    createdAt: row.created_at,
    hostRating: host ? host.rating : null,
    communityAvg: community.avg ? Math.round(community.avg * 10) / 10 : null,
    communityCount: community.n,
    reviewCount: total.n,
  };
}

function titleDetail(row) {
  const hostRow = db.prepare(
    'SELECT * FROM title_reviews WHERE title_id = ? AND is_host = 1 AND hidden = 0 ORDER BY id ASC LIMIT 1'
  ).get(row.id);
  const reviewRows = db.prepare(
    'SELECT * FROM title_reviews WHERE title_id = ? AND hidden = 0 AND id IS NOT ? ORDER BY upvotes DESC, id ASC'
  ).all(row.id, hostRow ? hostRow.id : -1);
  return {
    ...titleSummary(row),
    hostReview: hostRow ? titleReviewToJson(hostRow) : null,
    reviews: reviewRows.map(titleReviewToJson),
  };
}

function requireTitle(req, res, next) {
  const id = Number.parseInt(req.params.id, 10);
  const row = Number.isInteger(id) ? getTitleRow(id) : undefined;
  if (!row) return res.status(404).json({ error: 'Title not found.' });
  req.titleRow = row;
  next();
}

function requireVisiblePlate(req, res, next) {
  const id = Number.parseInt(req.params.id, 10);
  const row = Number.isInteger(id) ? getPlateRow(id) : undefined;
  if (!row || row.hidden) {
    return res.status(404).json({ error: 'Plate not found.' });
  }
  req.plate = row;
  next();
}

function todaysQuestion(date = new Date()) {
  // Rotate by UTC day so every visitor sees the same question on the same day.
  const dayIndex = Math.floor(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()) / 86400000);
  return DAILY_QUESTIONS[dayIndex % DAILY_QUESTIONS.length];
}

// ---------------------------------------------------------------------------
// App
// ---------------------------------------------------------------------------

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '64kb' }));
app.use(express.urlencoded({ extended: false, limit: '64kb' }));

app.use('/uploads', express.static(UPLOAD_DIR, {
  maxAge: '7d',
  setHeaders: (res) => res.setHeader('X-Content-Type-Options', 'nosniff'),
}));
app.use(express.static(path.join(ROOT, 'public'), {
  maxAge: '1h',
  setHeaders(res, filePath) {
    // Pages, scripts and styles must refresh soon after a deploy; media can cache longer.
    if (/\.(html|js|css)$/.test(filePath)) res.setHeader('Cache-Control', 'public, max-age=300');
  },
}));

// --- API -------------------------------------------------------------------

app.get('/api/meta', (req, res) => {
  res.json({ tables: TABLES, question: todaysQuestion() });
});

app.get('/api/plates', (req, res) => {
  const table = typeof req.query.table === 'string' ? req.query.table : '';
  const rows = table && TABLES.includes(table)
    ? db.prepare('SELECT * FROM plates WHERE hidden = 0 AND table_name = ? ORDER BY id DESC').all(table)
    : db.prepare('SELECT * FROM plates WHERE hidden = 0 ORDER BY id DESC').all();
  res.json({ plates: rows.map(plateToJson) });
});

app.post('/api/plates', (req, res) => {
  upload.single('media')(req, res, (err) => {
    if (err) {
      const status = err.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
      return res.status(status).json({
        error: err.code === 'LIMIT_FILE_SIZE'
          ? 'That file is too large. Videos can be up to 30 MB.'
          : err.message,
      });
    }

    const title = cleanText(req.body.title, 200);
    const body = cleanText(req.body.body, 1000);
    const table = typeof req.body.table === 'string' ? req.body.table : '';

    const fail = (msg) => {
      if (req.file) fs.unlink(req.file.path, () => {});
      return res.status(400).json({ error: msg });
    };

    if (!title) return fail('Give your plate a title or caption.');
    if (!TABLES.includes(table)) return fail('Pick one of the tables.');

    let mediaType = null;
    let mediaFile = null;
    if (req.file) {
      mediaType = req._uploadKind;
      if (mediaType === 'image' && req.file.size > MAX_IMAGE_BYTES) {
        return fail('That image is too large (15 MB max).');
      }
      mediaFile = req.file.filename;
    } else if (!body) {
      return fail('A text-only plate needs something written — a question, a lesson, or a take.');
    }

    const info = db.prepare(
      'INSERT INTO plates (title, body, table_name, media_type, media_file) VALUES (?, ?, ?, ?, ?)'
    ).run(title, body, table, mediaType, mediaFile);

    res.status(201).json({ plate: plateToJson(getPlateRow(Number(info.lastInsertRowid))) });
  });
});

// ---------------------------------------------------------------------------
// TEMPORARY maintenance endpoint: replace a plate's video file in place
// (same stored filename, so URLs, posters and reviews are untouched).
// Guarded by a one-off token header; removed after the re-encode pass.
// ---------------------------------------------------------------------------
const MEDIA_SWAP_TOKEN = 'd9e89baa7924e7423aa7909b3e185f81d0698974';
app.post('/api/plates/:id/media-swap', (req, res) => {
  if (req.get('x-swap-token') !== MEDIA_SWAP_TOKEN) {
    return res.status(404).json({ error: 'Not found.' });
  }
  const row = getPlateRow(Number(req.params.id));
  if (!row || row.media_type !== 'video' || !row.media_file) {
    return res.status(404).json({ error: 'No video on this plate.' });
  }
  upload.single('media')(req, res, (err) => {
    if (err) {
      const status = err.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
      return res.status(status).json({ error: err.message });
    }
    if (!req.file || req._uploadKind !== 'video') {
      if (req.file) fs.unlink(req.file.path, () => {});
      return res.status(400).json({ error: 'Send a video file as media.' });
    }
    const target = path.join(UPLOAD_DIR, row.media_file);
    fs.rename(req.file.path, target, (renameErr) => {
      if (renameErr) return res.status(500).json({ error: 'Could not store the replacement.' });
      fs.stat(target, (statErr, st) => {
        res.json({ ok: true, id: row.id, mediaUrl: `/uploads/${row.media_file}`, bytes: statErr ? null : st.size });
      });
    });
  });
});

app.post('/api/plates/:id/rate', requireVisiblePlate, (req, res) => {
  const stars = Number(req.body && req.body.stars);
  if (!Number.isInteger(stars) || stars < 1 || stars > 5) {
    return res.status(400).json({ error: 'Rating must be a whole number of stars from 1 to 5.' });
  }
  db.prepare('INSERT INTO ratings (plate_id, stars) VALUES (?, ?)').run(req.plate.id, stars);
  res.json({ plate: plateToJson(getPlateRow(req.plate.id)) });
});

function addReview(kind) {
  return (req, res) => {
    const text = cleanText(req.body && req.body.text, 280);
    if (!text) {
      return res.status(400).json({ error: kind === 'review' ? 'Write a one-line review first.' : 'Write your remix first.' });
    }
    const info = db.prepare('INSERT INTO reviews (plate_id, kind, text) VALUES (?, ?, ?)').run(req.plate.id, kind, text);
    const item = db.prepare('SELECT id, kind, text, upvotes, created_at FROM reviews WHERE id = ?').get(Number(info.lastInsertRowid));
    res.status(201).json({ item });
  };
}

app.post('/api/plates/:id/reviews', requireVisiblePlate, addReview('review'));
app.post('/api/plates/:id/remixes', requireVisiblePlate, addReview('remix'));

app.post('/api/reviews/:id/upvote', (req, res) => {
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(id)) return res.status(404).json({ error: 'Not found.' });
  const info = db.prepare('UPDATE reviews SET upvotes = upvotes + 1 WHERE id = ?').run(id);
  if (info.changes === 0) return res.status(404).json({ error: 'Not found.' });
  const item = db.prepare('SELECT id, kind, text, upvotes, created_at FROM reviews WHERE id = ?').get(id);
  res.json({ item });
});

app.post('/api/plates/:id/verdict', requireVisiblePlate, (req, res) => {
  const choice = req.body && req.body.choice;
  if (choice !== 'serve' && choice !== 'sendback') {
    return res.status(400).json({ error: 'Verdict must be "serve" or "sendback".' });
  }
  db.prepare('INSERT INTO verdict_votes (plate_id, choice) VALUES (?, ?)').run(req.plate.id, choice);
  res.json({ plate: plateToJson(getPlateRow(req.plate.id)) });
});

app.post('/api/plates/:id/report', (req, res) => {
  const id = Number.parseInt(req.params.id, 10);
  const row = Number.isInteger(id) ? getPlateRow(id) : undefined;
  if (!row) return res.status(404).json({ error: 'Plate not found.' });
  const reports = row.reports + 1;
  const hidden = reports >= REPORT_HIDE_THRESHOLD ? 1 : row.hidden;
  db.prepare('UPDATE plates SET reports = ?, hidden = ? WHERE id = ?').run(reports, hidden, id);
  res.json({ reported: true, hidden: hidden === 1 });
});

// --- Book & Movie Reviews ---------------------------------------------------

app.get('/api/titles', (req, res) => {
  const rows = db.prepare('SELECT * FROM titles ORDER BY id DESC').all();
  res.json({ titles: rows.map(titleSummary) });
});

app.get('/api/titles/:id', requireTitle, (req, res) => {
  res.json({ title: titleDetail(req.titleRow) });
});

app.post('/api/titles', (req, res) => {
  coverUpload.single('cover')(req, res, (err) => {
    if (err) {
      const status = err.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
      return res.status(status).json({
        error: err.code === 'LIMIT_FILE_SIZE'
          ? 'That cover image is too large (15 MB max).'
          : err.message,
      });
    }

    const fail = (msg) => {
      if (req.file) fs.unlink(req.file.path, () => {});
      return res.status(400).json({ error: msg });
    };

    const title = cleanText(req.body.title, 200);
    const creator = cleanText(req.body.creator, 200);
    const type = req.body.type;
    const { year, error: yearError } = parseYear(req.body.year);
    const isHost = parseBool(req.body.isHost);
    const rating = parseStars(req.body.rating);
    const text = cleanLongText(req.body.text, MAX_REVIEW_CHARS);
    let name = cleanText(req.body.name, 80);
    if (isHost && !name) name = 'Jesse';

    if (!title) return fail('Give the book or movie a title.');
    if (type !== 'Book' && type !== 'Movie') return fail('Type must be Book or Movie.');
    if (!creator) return fail(type === 'Book' ? 'Who wrote it? Add the author.' : 'Who directed it? Add the director.');
    if (yearError) return fail(yearError);
    if (rating === null) return fail('Give it a star rating from 1 to 5.');
    if (!text) return fail('Write your review first.');

    const info = db.prepare(
      'INSERT INTO titles (title, type, creator, year, cover_file) VALUES (?, ?, ?, ?, ?)'
    ).run(title, type, creator, year, req.file ? req.file.filename : null);
    const titleId = Number(info.lastInsertRowid);

    db.prepare(
      'INSERT INTO title_reviews (title_id, is_host, name, rating, text, spoiler) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(titleId, isHost ? 1 : 0, name, rating, text, parseBool(req.body.spoiler) ? 1 : 0);

    res.status(201).json({ title: titleDetail(getTitleRow(titleId)) });
  });
});

app.post('/api/titles/:id/reviews', requireTitle, (req, res) => {
  const rating = parseStars(req.body && req.body.rating);
  const text = cleanLongText(req.body && req.body.text, MAX_REVIEW_CHARS);
  const name = cleanText(req.body && req.body.name, 80);
  if (rating === null) {
    return res.status(400).json({ error: 'Give it a star rating from 1 to 5.' });
  }
  if (!text) {
    return res.status(400).json({ error: 'Write your review first.' });
  }
  const info = db.prepare(
    'INSERT INTO title_reviews (title_id, is_host, name, rating, text, spoiler) VALUES (?, 0, ?, ?, ?, ?)'
  ).run(req.titleRow.id, name, rating, text, parseBool(req.body && req.body.spoiler) ? 1 : 0);
  const row = db.prepare('SELECT * FROM title_reviews WHERE id = ?').get(Number(info.lastInsertRowid));
  res.status(201).json({ review: titleReviewToJson(row), title: titleDetail(req.titleRow) });
});

app.post('/api/title-reviews/:id/upvote', (req, res) => {
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(id)) return res.status(404).json({ error: 'Not found.' });
  const info = db.prepare('UPDATE title_reviews SET upvotes = upvotes + 1 WHERE id = ? AND hidden = 0').run(id);
  if (info.changes === 0) return res.status(404).json({ error: 'Not found.' });
  const row = db.prepare('SELECT * FROM title_reviews WHERE id = ?').get(id);
  res.json({ review: titleReviewToJson(row) });
});

app.post('/api/title-reviews/:id/report', (req, res) => {
  const id = Number.parseInt(req.params.id, 10);
  const row = Number.isInteger(id)
    ? db.prepare('SELECT * FROM title_reviews WHERE id = ?').get(id)
    : undefined;
  if (!row) return res.status(404).json({ error: 'Review not found.' });
  const reports = row.reports + 1;
  const hidden = reports >= REPORT_HIDE_THRESHOLD ? 1 : row.hidden;
  db.prepare('UPDATE title_reviews SET reports = ?, hidden = ? WHERE id = ?').run(reports, hidden, id);
  res.json({ reported: true, hidden: hidden === 1 });
});

// Unknown API routes -> JSON 404 (never the SPA fallback).
app.use('/api', (req, res) => res.status(404).json({ error: 'Not found.' }));

// Upload errors that escape multer's wrapper still get JSON, not HTML.
app.use((err, req, res, next) => {
  if (err && err.code && String(err.code).startsWith('LIMIT')) {
    return res.status(413).json({ error: 'Upload too large.' });
  }
  if (err) return res.status(400).json({ error: err.message || 'Bad request.' });
  next();
});

app.listen(PORT, () => {
  console.log(`Post a Plate is serving on http://localhost:${PORT}`);
  console.log(`Database: ${DB_PATH}`);
  console.log(`Uploads:  ${UPLOAD_DIR}`);
});

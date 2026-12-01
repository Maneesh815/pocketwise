// server.js - the Pocketwise backend.
//
//   Browser (public/index.html)  <--JSON over HTTP-->  this server  <-->  SQLite (db.js)
//
// It does two jobs:
//   1. serves the website files from the /public folder
//   2. answers the /api/... requests that the website's JavaScript makes

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const db = require('./db');
const auth = require('./auth');

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');

// same lists the frontend uses
const EXPENSE_CATEGORIES = ['Food', 'Travel', 'Education', 'Shopping', 'Other'];
const INCOME_CATEGORY = 'Income';
const MAX_AMOUNT = 1_000_000_000;

/* ======================= small helpers ======================= */

// an error that carries the HTTP status code to send back (400, 401, 404 ...)
class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function send(res, status, data) {
  if (status === 204) {                 // 204 = success, nothing to send back
    res.writeHead(204);
    return res.end();
  }
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(JSON.stringify(data));
}

// reads the request body and turns the JSON text into a JavaScript object
function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let tooBig = false;
    req.on('data', (chunk) => {
      if (tooBig) return;
      size += chunk.length;
      if (size > 100_000) {
        tooBig = true;
        return reject(new HttpError(413, 'Request is too large'));
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (tooBig) return;
      if (!chunks.length) return resolve({});
      try {
        const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        resolve(value && typeof value === 'object' ? value : {});
      } catch {
        reject(new HttpError(400, 'Request body is not valid JSON'));
      }
    });
    req.on('error', reject);
  });
}

/* ======================= validation ======================= */
// The browser already checks the form, but anyone can bypass the browser,
// so the server must check everything again.

function validateCredentials(body) {
  const email = String(body.email || '').trim().toLowerCase();
  const password = String(body.password || '');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
    throw new HttpError(400, 'Please enter a valid email address');
  }
  if (password.length < 6 || password.length > 100) {
    throw new HttpError(400, 'Password must be between 6 and 100 characters');
  }
  return { email, password };
}

function validateTransaction(body) {
  const type = body.type;
  if (type !== 'income' && type !== 'expense') {
    throw new HttpError(400, 'Type must be "income" or "expense"');
  }

  const description = String(body.description || '').trim();
  if (description.length < 2 || description.length > 60) {
    throw new HttpError(400, 'Description must be 2 to 60 characters');
  }

  const amount = Number(body.amount);
  if (!Number.isFinite(amount) || amount <= 0 || amount > MAX_AMOUNT) {
    throw new HttpError(400, 'Amount must be greater than 0');
  }

  const allowed = type === 'income' ? [INCOME_CATEGORY] : EXPENSE_CATEGORIES;
  if (!allowed.includes(body.category)) {
    throw new HttpError(400, 'Category must be one of: ' + allowed.join(', '));
  }

  const date = String(body.date || '');
  const parsed = new Date(date + 'T00:00:00Z');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || isNaN(parsed) || parsed.toISOString().slice(0, 10) !== date) {
    throw new HttpError(400, 'Date must be a valid date (YYYY-MM-DD)');
  }

  return { type, description, amount: Math.round(amount * 100) / 100, category: body.category, date };
}

/* ======================= login check ======================= */

// reads "Authorization: Bearer <token>" and returns the logged-in user's id
function requireUser(req) {
  const header = req.headers.authorization || '';
  const userId = header.startsWith('Bearer ') ? auth.verifyToken(header.slice(7)) : null;
  const user = userId ? db.prepare('SELECT id FROM users WHERE id = ?').get(userId) : null;
  if (!user) throw new HttpError(401, 'Please sign in again');
  return user.id;
}

/* ======================= API routes ======================= */

async function handleApi(req, res, pathname) {
  const method = req.method;

  // ---- public routes (no login needed) ----
  if (pathname === '/api/health' && method === 'GET') {
    return send(res, 200, { ok: true });
  }

  if (pathname === '/api/register' && method === 'POST') {
    const { email, password } = validateCredentials(await readJson(req));
    if (db.prepare('SELECT id FROM users WHERE email = ?').get(email)) {
      throw new HttpError(409, 'An account with this email already exists');
    }
    const result = db
      .prepare('INSERT INTO users (email, password_hash) VALUES (?, ?)')
      .run(email, auth.hashPassword(password));
    return send(res, 201, { token: auth.createToken(Number(result.lastInsertRowid)), email });
  }

  if (pathname === '/api/login' && method === 'POST') {
    const { email, password } = validateCredentials(await readJson(req));
    const user = db.prepare('SELECT id, password_hash FROM users WHERE email = ?').get(email);
    // same message for "no such user" and "wrong password" so attackers learn nothing
    if (!user || !auth.verifyPassword(password, user.password_hash)) {
      throw new HttpError(401, 'Incorrect email or password');
    }
    return send(res, 200, { token: auth.createToken(user.id), email });
  }

  // ---- everything below needs a logged-in user ----
  const userId = requireUser(req);

  if (pathname === '/api/me' && method === 'GET') {
    const me = db.prepare('SELECT email FROM users WHERE id = ?').get(userId);
    return send(res, 200, { email: me.email });
  }

  // ---- transactions ----
  if (pathname === '/api/transactions') {
    if (method === 'GET') {
      const rows = db
        .prepare(
          `SELECT id, type, description, amount, category, date
             FROM transactions WHERE user_id = ?
            ORDER BY date DESC, created_at DESC`
        )
        .all(userId);
      return send(res, 200, rows);
    }

    if (method === 'POST') {
      const t = validateTransaction(await readJson(req));
      const id = crypto.randomUUID();
      db.prepare(
        `INSERT INTO transactions (id, user_id, type, description, amount, category, date)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      ).run(id, userId, t.type, t.description, t.amount, t.category, t.date);
      return send(res, 201, { id, ...t });
    }

    if (method === 'DELETE') {                       // "Clear all data"
      db.prepare('DELETE FROM transactions WHERE user_id = ?').run(userId);
      return send(res, 204);
    }
  }

  const one = pathname.match(/^\/api\/transactions\/([\w-]{1,64})$/);
  if (one) {
    const id = one[1];

    if (method === 'PUT') {
      const t = validateTransaction(await readJson(req));
      // "AND user_id = ?" makes sure you can only change YOUR OWN rows
      const result = db
        .prepare(
          `UPDATE transactions
              SET type = ?, description = ?, amount = ?, category = ?, date = ?
            WHERE id = ? AND user_id = ?`
        )
        .run(t.type, t.description, t.amount, t.category, t.date, id, userId);
      if (result.changes === 0) throw new HttpError(404, 'Transaction not found');
      return send(res, 200, { id, ...t });
    }

    if (method === 'DELETE') {
      const result = db.prepare('DELETE FROM transactions WHERE id = ? AND user_id = ?').run(id, userId);
      if (result.changes === 0) throw new HttpError(404, 'Transaction not found');
      return send(res, 204);
    }
  }

  // ---- monthly budget ----
  if (pathname === '/api/budget') {
    if (method === 'GET') {
      const row = db.prepare('SELECT amount FROM budgets WHERE user_id = ?').get(userId);
      return send(res, 200, { amount: row ? row.amount : 0 });
    }
    if (method === 'PUT') {
      const amount = Number((await readJson(req)).amount);
      if (!Number.isFinite(amount) || amount < 0 || amount > MAX_AMOUNT) {
        throw new HttpError(400, 'Budget must be 0 or more');
      }
      db.prepare(
        `INSERT INTO budgets (user_id, amount) VALUES (?, ?)
         ON CONFLICT(user_id) DO UPDATE SET amount = excluded.amount`
      ).run(userId, amount);
      return send(res, 200, { amount });
    }
  }

  throw new HttpError(404, 'Not found');
}

/* ======================= serving the website files ======================= */

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
};

function serveStatic(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405);
    return res.end();
  }
  let rel;
  try { rel = decodeURIComponent(pathname); } catch { rel = null; }
  if (rel === null) {
    res.writeHead(400);
    return res.end('Bad request');
  }
  if (rel.endsWith('/')) rel += 'index.html';

  // stop people asking for things like /../server.js
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) {
    res.writeHead(403);
    return res.end('Forbidden');
  }

  fs.readFile(file, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('404 - Page not found');
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(req.method === 'HEAD' ? undefined : data);
  });
}

/* ======================= start the server ======================= */

const server = http.createServer(async (req, res) => {
  try {
    const { pathname } = new URL(req.url, 'http://localhost');
    if (pathname.startsWith('/api/')) {
      await handleApi(req, res, pathname);
    } else {
      serveStatic(req, res, pathname);
    }
  } catch (err) {
    if (err instanceof HttpError) return send(res, err.status, { error: err.message });
    console.error(err);                      // real bug: show it in the terminal
    send(res, 500, { error: 'Something went wrong on the server' });
  }
});

server.listen(PORT, () => {
  console.log('Pocketwise is running at http://localhost:' + PORT);
});

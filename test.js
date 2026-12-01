// test.js - a quick automatic check of the whole API.  Run with:  npm test
// It starts the server on port 3456 with a throw-away database, calls every route,
// and prints PASS / FAIL for each check.

const { spawn } = require('node:child_process');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');

const PORT = 3456;
const BASE = 'http://localhost:' + PORT;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pocketwise-'));

const server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server.js'], {
  cwd: __dirname,
  env: { ...process.env, PORT: String(PORT), DB_FILE: path.join(tmp, 'test.db'), JWT_SECRET: 'test-secret' },
  stdio: 'inherit',
});

let passed = 0, failed = 0;
function check(name, condition) {
  console.log((condition ? 'PASS  ' : 'FAIL  ') + name);
  condition ? passed++ : failed++;
}

async function call(method, url, body, token) {
  const res = await fetch(BASE + url, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let data = null;
  if (res.status !== 204) { try { data = await res.json(); } catch {} }
  return { status: res.status, data };
}

async function waitForServer() {
  for (let i = 0; i < 50; i++) {
    try { await fetch(BASE + '/api/health'); return; } catch { await new Promise((r) => setTimeout(r, 100)); }
  }
  throw new Error('Server did not start');
}

async function run() {
  await waitForServer();

  // ---- register / login ----
  let r = await call('POST', '/api/register', { email: 'Asha@Example.com', password: 'secret1' });
  check('register works (201 + token)', r.status === 201 && !!r.data.token);
  const asha = r.data.token;

  r = await call('POST', '/api/register', { email: 'asha@example.com', password: 'secret1' });
  check('duplicate email is rejected (409)', r.status === 409);

  r = await call('POST', '/api/register', { email: 'not-an-email', password: 'secret1' });
  check('bad email is rejected (400)', r.status === 400);

  r = await call('POST', '/api/register', { email: 'x@example.com', password: '123' });
  check('short password is rejected (400)', r.status === 400);

  r = await call('POST', '/api/login', { email: 'asha@example.com', password: 'wrong-pass' });
  check('wrong password is rejected (401)', r.status === 401);

  r = await call('POST', '/api/login', { email: 'asha@example.com', password: 'secret1' });
  check('login works', r.status === 200 && !!r.data.token);

  // ---- protected routes ----
  r = await call('GET', '/api/transactions');
  check('no token -> 401', r.status === 401);
  r = await call('GET', '/api/transactions', undefined, asha + 'x');
  check('tampered token -> 401', r.status === 401);

  // ---- transactions CRUD ----
  r = await call('POST', '/api/transactions',
    { type: 'expense', description: 'Lunch', amount: 120, category: 'Food', date: '2026-12-01' }, asha);
  check('add transaction (201 + id)', r.status === 201 && !!r.data.id);
  const id = r.data.id;

  await call('POST', '/api/transactions',
    { type: 'income', description: 'Pocket money', amount: 5000, category: 'Income', date: '2026-12-02' }, asha);

  r = await call('GET', '/api/transactions', undefined, asha);
  check('list returns 2 items, newest date first', r.data.length === 2 && r.data[0].description === 'Pocket money');

  r = await call('PUT', '/api/transactions/' + id,
    { type: 'expense', description: 'Dinner', amount: 250.5, category: 'Food', date: '2026-12-01' }, asha);
  check('edit transaction', r.status === 200 && r.data.description === 'Dinner' && r.data.amount === 250.5);

  // ---- validation ----
  const bad = [
    ['amount 0', { type: 'expense', description: 'Lunch', amount: 0, category: 'Food', date: '2026-12-01' }],
    ['negative amount', { type: 'expense', description: 'Lunch', amount: -5, category: 'Food', date: '2026-12-01' }],
    ['text amount', { type: 'expense', description: 'Lunch', amount: 'abc', category: 'Food', date: '2026-12-01' }],
    ['bad type', { type: 'gift', description: 'Lunch', amount: 5, category: 'Food', date: '2026-12-01' }],
    ['bad category', { type: 'expense', description: 'Lunch', amount: 5, category: 'Income', date: '2026-12-01' }],
    ['short description', { type: 'expense', description: 'x', amount: 5, category: 'Food', date: '2026-12-01' }],
    ['impossible date', { type: 'expense', description: 'Lunch', amount: 5, category: 'Food', date: '2026-02-31' }],
  ];
  for (const [name, body] of bad) {
    r = await call('POST', '/api/transactions', body, asha);
    check('rejects ' + name + ' (400)', r.status === 400);
  }

  // ---- users cannot see or touch each other's data ----
  r = await call('POST', '/api/register', { email: 'ravi@example.com', password: 'secret2' });
  const ravi = r.data.token;
  r = await call('GET', '/api/transactions', undefined, ravi);
  check("second user sees none of the first user's data", r.status === 200 && r.data.length === 0);
  r = await call('DELETE', '/api/transactions/' + id, undefined, ravi);
  check("second user cannot delete first user's entry (404)", r.status === 404);
  r = await call('PUT', '/api/transactions/' + id,
    { type: 'expense', description: 'Hacked', amount: 1, category: 'Food', date: '2026-12-01' }, ravi);
  check("second user cannot edit first user's entry (404)", r.status === 404);

  // ---- budget ----
  r = await call('GET', '/api/budget', undefined, asha);
  check('budget starts at 0', r.data.amount === 0);
  r = await call('PUT', '/api/budget', { amount: 5000 }, asha);
  r = await call('GET', '/api/budget', undefined, asha);
  check('budget can be set and read back', r.data.amount === 5000);
  r = await call('PUT', '/api/budget', { amount: -1 }, asha);
  check('negative budget rejected (400)', r.status === 400);
  r = await call('GET', '/api/budget', undefined, ravi);
  check("budget is per user", r.data.amount === 0);

  // ---- delete ----
  r = await call('DELETE', '/api/transactions/' + id, undefined, asha);
  check('delete one (204)', r.status === 204);
  r = await call('DELETE', '/api/transactions', undefined, asha);
  r = await call('GET', '/api/transactions', undefined, asha);
  check('clear all leaves an empty list', r.data.length === 0);

  // ---- website files ----
  let page = await fetch(BASE + '/');
  check('GET / serves the website', page.status === 200 && (await page.text()).includes('Pocketwise'));
  page = await fetch(BASE + '/..%2fserver.js');
  check('cannot read server files (no path traversal)', page.status === 403 || page.status === 404);
  page = await fetch(BASE + '/nope.html');
  check('unknown page -> 404', page.status === 404);

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
}

run()
  .catch((err) => { console.error(err); failed++; })
  .finally(() => {
    server.kill();
    fs.rmSync(tmp, { recursive: true, force: true });
    process.exit(failed ? 1 : 0);
  });

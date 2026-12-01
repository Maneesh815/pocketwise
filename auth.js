// auth.js - password hashing and login tokens, using only Node's built-in "crypto".
//
//  * Passwords are NEVER stored. We store a salted scrypt hash instead.
//  * After login the server gives the browser a token (a JWT, signed with HMAC-SHA256).
//    The browser sends it back on every request so the server knows who is calling.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

// ---- secret key used to sign tokens -------------------------------------
// Use JWT_SECRET from the environment if set, otherwise create one once and keep it
// in data/secret.key (so logins survive a server restart).
function loadSecret() {
  if (process.env.JWT_SECRET) return process.env.JWT_SECRET;
  const dir = path.join(__dirname, 'data');
  const file = path.join(dir, 'secret.key');
  fs.mkdirSync(dir, { recursive: true });
  if (fs.existsSync(file)) return fs.readFileSync(file, 'utf8').trim();
  const secret = crypto.randomBytes(48).toString('hex');
  fs.writeFileSync(file, secret, { mode: 0o600 });
  return secret;
}
const SECRET = loadSecret();
const TOKEN_LIFETIME_SECONDS = 7 * 24 * 60 * 60;   // 7 days

// ---- passwords ------------------------------------------------------------
function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 64);
  return salt.toString('hex') + ':' + hash.toString('hex');
}

function verifyPassword(password, stored) {
  const [saltHex, hashHex] = String(stored).split(':');
  if (!saltHex || !hashHex) return false;
  const expected = Buffer.from(hashHex, 'hex');
  const actual = crypto.scryptSync(password, Buffer.from(saltHex, 'hex'), expected.length);
  return crypto.timingSafeEqual(actual, expected);
}

// ---- tokens (JWT, HS256) --------------------------------------------------
const b64 = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
const sign = (data) => crypto.createHmac('sha256', SECRET).update(data).digest('base64url');

function createToken(userId) {
  const now = Math.floor(Date.now() / 1000);
  const head = b64({ alg: 'HS256', typ: 'JWT' });
  const body = b64({ sub: userId, iat: now, exp: now + TOKEN_LIFETIME_SECONDS });
  return head + '.' + body + '.' + sign(head + '.' + body);
}

// returns the user id if the token is genuine and not expired, otherwise null
function verifyToken(token) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3) return null;
  const given = Buffer.from(parts[2]);
  const wanted = Buffer.from(sign(parts[0] + '.' + parts[1]));
  if (given.length !== wanted.length || !crypto.timingSafeEqual(given, wanted)) return null;
  try {
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    if (!payload.exp || payload.exp < Date.now() / 1000) return null;
    return payload.sub;
  } catch {
    return null;
  }
}

module.exports = { hashPassword, verifyPassword, createToken, verifyToken };

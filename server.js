'use strict';
/*
 * Wallet Demo App (বিকাশ/নগদ-ধাঁচের পেমেন্ট-অর্ডার ডেমো)
 * Zero-dependency Node server (http + crypto only).
 *
 * IMPORTANT HONESTY NOTE: This is NOT a licensed MFS. It does not hold or
 * move real money through bKash/Nagad. Users submit a "deposit request"
 * after sending money manually (send-money) to the owner's number; the
 * admin verifies the TrxID and approves, which credits the in-app demo
 * balance. Real MFS operation in Bangladesh requires a Bangladesh Bank
 * licence; real gateway payments require merchant credentials from
 * bKash/Nagad. A gateway module stub is included for that future step.
 *
 * Features:
 *  - Register / login (username OR phone + password, scrypt-hashed)
 *  - Dashboard with balance
 *  - Deposit request form (bKash/Nagad, amount, sender number, TrxID)
 *  - Own transaction history (pending / approved / rejected)
 *  - Admin panel: approve / reject deposit requests; approve credits balance
 *  - Change password
 *  - Data in one JSON file under DATA_DIR (atomic writes).
 *    On Render free plan there is no persistent disk, so data resets on
 *    restart/redeploy. Set DATA_DIR to a persistent disk path on a paid plan.
 *
 * Env: PORT (default 10000), DATA_DIR (default ./data),
 *      ADMIN_USERNAME (default "admin"),
 *      ADMIN_PASSWORD (used only when seeding the first admin account;
 *                      if unset, a built-in demo default is used and the
 *                      owner MUST change it from the admin panel).
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = parseInt(process.env.PORT || '10000', 10);
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const PUBLIC_DIR = path.join(__dirname, 'public');
const ADMIN_USERNAME = String(process.env.ADMIN_USERNAME || 'admin').toLowerCase();
const ADMIN_SEED_PASSWORD = process.env.ADMIN_PASSWORD || 'WalletAdmin2026';
const OWNER_RECEIVE_NUMBER = '01400724141'; // owner's bKash/Nagad send-money number
const SESSION_TTL_MS = 30 * 24 * 3600 * 1000;
const MAX_BODY = 1024 * 1024;

/* ---------------- store ---------------- */
const DB_FILE = path.join(DATA_DIR, 'db.json');
let db = { users: [], sessions: [], deposits: [] };
function loadDb() {
  try {
    const raw = fs.readFileSync(DB_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && Array.isArray(parsed.users)) db = parsed;
  } catch (e) { /* fresh start */ }
  db.sessions = db.sessions || [];
  db.deposits = db.deposits || [];
}
function saveDb() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = DB_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
  fs.renameSync(tmp, DB_FILE);
}
function id() { return crypto.randomBytes(9).toString('hex'); }
function now() { return Date.now(); }

/* ---------------- auth ---------------- */
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return salt + ':' + hash;
}
function verifyPassword(password, stored) {
  const [salt, hash] = String(stored || '').split(':');
  if (!salt || !hash) return false;
  const test = crypto.scryptSync(password, salt, 64).toString('hex');
  const a = Buffer.from(hash, 'hex'), b = Buffer.from(test, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
function hashToken(token) { return crypto.createHash('sha256').update(token).digest('hex'); }
function seedAdmin() {
  if (!db.users.some(u => u.username === ADMIN_USERNAME)) {
    db.users.push({
      id: id(), name: 'Admin', username: ADMIN_USERNAME, phone: '',
      passwordHash: hashPassword(ADMIN_SEED_PASSWORD),
      balance: 0, isAdmin: true, createdAt: now()
    });
    saveDb();
    console.log('[seed] admin account created:', ADMIN_USERNAME);
  }
}

/* ---------------- http helpers ---------------- */
class ApiError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(body);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => {
      size += c.length;
      if (size > MAX_BODY) { reject(new ApiError(413, 'Request too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch (e) { reject(new ApiError(400, 'Invalid JSON')); }
    });
    req.on('error', reject);
  });
}
function getSessionUser(req) {
  const cookie = req.headers.cookie || '';
  const m = cookie.match(/(?:^|;\s*)sid=([A-Za-z0-9_-]+)/);
  if (!m) return null;
  const th = hashToken(m[1]);
  const s = db.sessions.find(x => x.tokenHash === th);
  if (!s || s.expiresAt < now()) return null;
  return db.users.find(u => u.id === s.userId) || null;
}
function requireUser(req) {
  const u = getSessionUser(req);
  if (!u) throw new ApiError(401, 'Login required');
  return u;
}
function requireAdmin(req) {
  const u = requireUser(req);
  if (!u.isAdmin) throw new ApiError(403, 'Admin only');
  return u;
}
function publicUser(u) {
  return { id: u.id, name: u.name, username: u.username, phone: u.phone || '', balance: u.balance, isAdmin: !!u.isAdmin, createdAt: u.createdAt };
}
function publicDeposit(d) {
  return { id: d.id, userId: d.userId, username: d.username, method: d.method, amount: d.amount, senderNumber: d.senderNumber, trxId: d.trxId, status: d.status, createdAt: d.createdAt, decidedAt: d.decidedAt || null };
}

/* ---------------- gateway stub (future) ----------------
 * When the owner obtains official merchant credentials from bKash / Nagad,
 * implement createGatewayPayment() here using those credentials (kept in
 * env vars BKASH_APP_KEY etc.) and add routes:
 *   POST /api/gateway/create  -> returns provider payment URL
 *   POST /api/gateway/callback-> verifies and credits balance
 * Until then the manual send-money + admin verification flow is used.
 * No fake "auto payment success" is ever shown.
 */

/* ---------------- routes ---------------- */
async function handleApi(req, res, url) {
  const p = url.pathname;
  if (p === '/api/health') return sendJson(res, 200, { ok: true, app: 'wallet-demo', time: now() });

  if (p === '/api/register' && req.method === 'POST') {
    const b = await readBody(req);
    const name = String(b.name || '').trim();
    const identifier = String(b.identifier || '').trim().toLowerCase();
    const password = String(b.password || '');
    if (!name) throw new ApiError(400, 'Name is required');
    if (identifier.length < 3) throw new ApiError(400, 'Username or phone must be at least 3 characters');
    if (password.length < 6) throw new ApiError(400, 'Password must be at least 6 characters');
    if (db.users.some(u => u.username === identifier || (u.phone && u.phone === identifier)))
      throw new ApiError(409, 'This username/phone is already registered');
    const isPhone = /^01\d{9}$/.test(identifier);
    const user = {
      id: id(), name, username: identifier, phone: isPhone ? identifier : '',
      passwordHash: hashPassword(password), balance: 0, isAdmin: false, createdAt: now()
    };
    db.users.push(user); saveDb();
    return sendJson(res, 201, { user: publicUser(user) });
  }

  if (p === '/api/login' && req.method === 'POST') {
    const b = await readBody(req);
    const identifier = String(b.identifier || '').trim().toLowerCase();
    const password = String(b.password || '');
    const user = db.users.find(u => u.username === identifier || (u.phone && u.phone === identifier));
    if (!user || !verifyPassword(password, user.passwordHash))
      throw new ApiError(401, 'Wrong username/phone or password');
    const token = crypto.randomBytes(32).toString('base64url');
    db.sessions = db.sessions.filter(s => s.expiresAt > now());
    db.sessions.push({ tokenHash: hashToken(token), userId: user.id, expiresAt: now() + SESSION_TTL_MS });
    saveDb();
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Set-Cookie': `sid=${token}; HttpOnly; Path=/; Max-Age=${SESSION_TTL_MS / 1000}; SameSite=Lax`
    });
    return res.end(JSON.stringify({ user: publicUser(user) }));
  }

  if (p === '/api/logout' && req.method === 'POST') {
    const cookie = req.headers.cookie || '';
    const m = cookie.match(/(?:^|;\s*)sid=([A-Za-z0-9_-]+)/);
    if (m) { db.sessions = db.sessions.filter(s => s.tokenHash !== hashToken(m[1])); saveDb(); }
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Set-Cookie': 'sid=; HttpOnly; Path=/; Max-Age=0' });
    return res.end(JSON.stringify({ ok: true }));
  }

  if (p === '/api/me' && req.method === 'GET') {
    const u = requireUser(req);
    return sendJson(res, 200, { user: publicUser(u), receiveNumber: OWNER_RECEIVE_NUMBER });
  }

  if (p === '/api/change-password' && req.method === 'POST') {
    const u = requireUser(req);
    const b = await readBody(req);
    if (!verifyPassword(String(b.currentPassword || ''), u.passwordHash))
      throw new ApiError(400, 'Current password is wrong');
    const np = String(b.newPassword || '');
    if (np.length < 6) throw new ApiError(400, 'New password must be at least 6 characters');
    u.passwordHash = hashPassword(np); saveDb();
    return sendJson(res, 200, { ok: true });
  }

  if (p === '/api/deposit' && req.method === 'POST') {
    const u = requireUser(req);
    const b = await readBody(req);
    const method = String(b.method || '');
    const amount = Number(b.amount);
    const senderNumber = String(b.senderNumber || '').trim();
    const trxId = String(b.trxId || '').trim().toUpperCase();
    if (!['bkash', 'nagad'].includes(method)) throw new ApiError(400, 'Choose bKash or Nagad');
    if (!Number.isFinite(amount) || amount <= 0) throw new ApiError(400, 'Enter a valid amount');
    if (!/^01\d{9}$/.test(senderNumber)) throw new ApiError(400, 'Sender number must be a valid 11-digit mobile number');
    if (trxId.length < 6) throw new ApiError(400, 'Enter the transaction ID (TrxID)');
    if (db.deposits.some(d => d.trxId === trxId && d.status !== 'rejected'))
      throw new ApiError(409, 'This TrxID has already been submitted');
    const d = { id: id(), userId: u.id, username: u.username, method, amount, senderNumber, trxId, status: 'pending', createdAt: now(), decidedAt: null };
    db.deposits.push(d); saveDb();
    return sendJson(res, 201, { deposit: publicDeposit(d) });
  }

  if (p === '/api/transactions' && req.method === 'GET') {
    const u = requireUser(req);
    const list = db.deposits.filter(d => d.userId === u.id).sort((a, b) => b.createdAt - a.createdAt).map(publicDeposit);
    return sendJson(res, 200, { transactions: list, balance: u.balance });
  }

  if (p === '/api/admin/deposits' && req.method === 'GET') {
    requireAdmin(req);
    const list = db.deposits.slice().sort((a, b) => b.createdAt - a.createdAt).map(publicDeposit);
    return sendJson(res, 200, { deposits: list });
  }

  const decideMatch = p.match(/^\/api\/admin\/deposits\/([a-z0-9]+)\/(approve|reject)$/);
  if (decideMatch && req.method === 'POST') {
    requireAdmin(req);
    const d = db.deposits.find(x => x.id === decideMatch[1]);
    if (!d) throw new ApiError(404, 'Request not found');
    if (d.status !== 'pending') throw new ApiError(409, 'Already decided');
    d.status = decideMatch[2] === 'approve' ? 'approved' : 'rejected';
    d.decidedAt = now();
    if (d.status === 'approved') {
      const target = db.users.find(u => u.id === d.userId);
      if (target) target.balance += d.amount;
    }
    saveDb();
    return sendJson(res, 200, { deposit: publicDeposit(d) });
  }

  throw new ApiError(404, 'Not found');
}

/* ---------------- server ---------------- */
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml' };
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
    let file = url.pathname === '/' ? '/index.html' : url.pathname;
    const fp = path.join(PUBLIC_DIR, path.normalize(file).replace(/^(\.\.[\/\\])+/, ''));
    fs.readFile(fp, (err, data) => {
      if (err) { res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('Not found'); }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(fp)] || 'application/octet-stream' });
      res.end(data);
    });
  } catch (e) {
    if (e instanceof ApiError) return sendJson(res, e.status, { error: e.message });
    console.error(e);
    return sendJson(res, 500, { error: 'Server error' });
  }
});

loadDb(); seedAdmin();
server.listen(PORT, () => console.log(`wallet-demo listening on ${PORT}, data dir: ${DATA_DIR}`));

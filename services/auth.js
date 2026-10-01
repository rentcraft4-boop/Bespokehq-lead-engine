/**
 * BeSpokeHQ Lead Engine — authentication & multi-admin.
 *
 * Model: email + password + emailed OTP (6 digits), single active session per admin.
 *  - Two-step sign-in: password → emailed code → session cookie (HttpOnly, SameSite=Strict)
 *  - Failures-only throttling (per-account + per-IP), honest Retry-After, no user enumeration
 *  - New admins start on the default password with a forced change at first sign-in
 *  - Forgot password = another admin resets it (temp password goes to the owner's inbox)
 *  - All state lives in the db layer: local users.json, or TiDB in cloud mode
 *
 * No bypass flags in production: AUTH_DEV_OTP only works when NODE_ENV !== 'production'
 * and exists so automated rigs can complete the OTP step without a real inbox.
 */
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const db = require('./db');
const emailer = require('./emailer');

const SESSION_TTL_MS = 7 * 24 * 3600 * 1000;
const OTP_TTL_MS = 10 * 60 * 1000;
const OTP_MAX_ATTEMPTS = 5;
const OTP_COOLDOWN_MS = 60 * 1000;
const THROTTLE_WINDOW_MS = 15 * 60 * 1000;
const THROTTLE_MAX = 8;
const DEFAULT_TEMP_PASSWORD = 'Admin@123';
const COOKIE = 'bq_engine_session';

const devMode = () => process.env.AUTH_DEV_OTP === '1' && process.env.NODE_ENV !== 'production';
const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const normEmail = (e) => String(e || '').trim().toLowerCase();
const maskEmail = (e) => { const [a, b] = normEmail(e).split('@'); return (a ? a[0] + '***' : '***') + '@' + (b || ''); };
const now = () => Date.now();

/* ── failures-only throttle: counts only FAILED attempts, resets on success ── */
const fails = new Map();
function throttleRetrySec(key) {
  const f = fails.get(key);
  if (!f) return THROTTLE_WINDOW_MS / 1000;
  return Math.max(1, Math.ceil((THROTTLE_WINDOW_MS - (now() - f.first)) / 1000));
}
function assertThrottle(key) {
  const f = fails.get(key);
  if (f && f.count >= THROTTLE_MAX && now() - f.first < THROTTLE_WINDOW_MS) {
    const e = new Error(`Too many attempts. Try again in ${Math.ceil(throttleRetrySec(key) / 60)} minute(s).`);
    e.status = 429; e.retryAfter = throttleRetrySec(key);
    throw e;
  }
}
function throttleBump(key) {
  const f = fails.get(key);
  if (!f || now() - f.first > THROTTLE_WINDOW_MS) fails.set(key, { count: 1, first: now() });
  else f.count += 1;
}

function newUser(email) {
  return {
    email: normEmail(email),
    passwordHash: bcrypt.hashSync(DEFAULT_TEMP_PASSWORD, 10),
    role: 'admin',
    status: 'active',
    mustChange: 1,
    createdAt: new Date().toISOString(),
    otpHash: null, otpExpires: null, otpAttempts: 0, lastOtpAt: null,
    sessionHash: null, sessionExpires: null,
  };
}
const safeUser = (u) => ({ email: u.email, role: u.role, status: u.status, mustChange: !!u.mustChange, createdAt: u.createdAt });

/* ── first boot: seed admins from ADMIN_EMAILS (comma-separated) ── */
function seedAdmins() {
  const users = db.readUsers();
  if (users.length) return 0;
  const emails = [...new Set((process.env.ADMIN_EMAILS || '').split(',').map(normEmail).filter((e) => /.+@.+\..+/.test(e)))];
  if (!emails.length) {
    console.log('[auth] no users exist and ADMIN_EMAILS is unset — set it (comma-separated emails) to create the first admins.');
    return 0;
  }
  for (const email of emails) users.push(newUser(email));
  db.writeUsers(users);
  console.log(`[auth] seeded ${emails.length} admin(s): ${emails.join(', ')} — default password active, change forced at first sign-in.`);
  return emails.length;
}

/* ── step 1: email + password → emailed code ── */
async function loginStep1(emailRaw, password, ip) {
  const email = normEmail(emailRaw);
  assertThrottle(`ip|${ip}`);
  assertThrottle(`em|${email}`);
  const users = db.readUsers();
  const user = users.find((u) => u.email === email && u.status === 'active');
  const ok = user && typeof password === 'string' && password.length <= 200 && bcrypt.compareSync(password, user.passwordHash);
  if (!ok) {
    // unknown accounts: bump the IP only (no per-account lockout oracle for attackers)
    throttleBump(`ip|${ip}`);
    if (user) throttleBump(`em|${email}`);
    const e = new Error('Invalid email or password.');
    e.status = 401;
    throw e;
  }
  if (user.lastOtpAt && now() - new Date(user.lastOtpAt).getTime() < OTP_COOLDOWN_MS) {
    const wait = Math.ceil((OTP_COOLDOWN_MS - (now() - new Date(user.lastOtpAt).getTime())) / 1000);
    const e = new Error(`A code was just sent. Request a new one in ${wait}s.`);
    e.status = 429; e.retryAfter = wait;
    throw e;
  }
  const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
  user.otpHash = sha256(code);
  user.otpExpires = new Date(now() + OTP_TTL_MS).toISOString();
  user.otpAttempts = 0;
  user.lastOtpAt = new Date().toISOString();
  db.writeUsers(users);
  if (!devMode()) {
    const sent = await emailer.sendRawMail(
      email,
      'Your BeSpokeHQ Console sign-in code',
      `Your BeSpokeHQ Console sign-in code is: ${code}\n\nIt expires in 10 minutes.\nIf you didn't try to sign in, you can safely ignore this email.\n\n— BeSpokeHQ Lead Engine`
    );
    if (!sent.ok) {
      user.otpHash = null; user.otpExpires = null;
      db.writeUsers(users);
      const e = new Error('Sign-in code could not be emailed (mail not configured or failed). ' + (sent.error || ''));
      e.status = 503;
      throw e;
    }
  } else {
    console.log(`[auth][DEV] OTP for ${email}: ${code}`);
  }
  const out = { ok: true, step: 'otp', sentTo: maskEmail(email), cooldownSec: OTP_COOLDOWN_MS / 1000 };
  if (devMode()) out.devCode = code;
  return out;
}

/* ── step 2: code → session (single active session per admin) ── */
function verifyOtp(emailRaw, code, ip) {
  const email = normEmail(emailRaw);
  assertThrottle(`ip|${ip}`);
  assertThrottle(`em|${email}`);
  const users = db.readUsers();
  const user = users.find((u) => u.email === email && u.status === 'active');
  if (!user || !user.otpHash) { const e = new Error('No sign-in pending — start again.'); e.status = 400; throw e; }
  if (new Date(user.otpExpires).getTime() < now()) {
    user.otpHash = null; db.writeUsers(users);
    const e = new Error('Code expired — start again for a fresh one.'); e.status = 400; throw e;
  }
  if ((user.otpAttempts || 0) >= OTP_MAX_ATTEMPTS) {
    user.otpHash = null; db.writeUsers(users);
    const e = new Error('Too many wrong codes — start again for a fresh one.'); e.status = 429; throw e;
  }
  if (sha256(String(code || '')) !== user.otpHash) {
    user.otpAttempts = (user.otpAttempts || 0) + 1;
    throttleBump(`ip|${ip}`); throttleBump(`em|${email}`);
    db.writeUsers(users);
    const e = new Error(`Incorrect code — ${Math.max(0, OTP_MAX_ATTEMPTS - user.otpAttempts)} attempt(s) left.`);
    e.status = 400;
    throw e;
  }
  user.otpHash = null; user.otpExpires = null; user.otpAttempts = 0; user.lastOtpAt = null;
  const token = crypto.randomBytes(32).toString('hex');
  user.sessionHash = sha256(token);
  user.sessionExpires = new Date(now() + SESSION_TTL_MS).toISOString();
  db.writeUsers(users);
  fails.delete(`em|${email}`);
  return { token, user };
}

/* ── session resolution (cookie → user) + middleware ── */
function sessionFrom(req) {
  const m = String(req.headers.cookie || '').match(/(?:^|;\s*)bq_engine_session=([a-f0-9]{64})/);
  if (!m) return null;
  const u = db.readUsers().find((x) => x.sessionHash && x.sessionHash === sha256(m[1]) && x.status === 'active');
  if (!u || new Date(u.sessionExpires).getTime() < now()) return null;
  return u;
}
function requireAuth(req, res, next) {
  const u = sessionFrom(req);
  if (!u) return res.status(401).json({ ok: false, error: 'Sign in required.' });
  req.user = u;
  next();
}
function logout(user) {
  user.sessionHash = null;
  user.sessionExpires = null;
  db.writeUsers(db.readUsers());
}

/* ── passwords ── */
function changePassword(user, pw1, pw2) {
  if (typeof pw1 !== 'string' || pw1.length < 8) { const e = new Error('New password must be at least 8 characters.'); e.status = 400; throw e; }
  if (pw1 !== pw2) { const e = new Error('Passwords do not match.'); e.status = 400; throw e; }
  user.passwordHash = bcrypt.hashSync(pw1, 10);
  user.mustChange = 0;
  db.writeUsers(db.readUsers());
  db.logEvent('admin', `Password changed for ${user.email}`);
  return true;
}

/* ── admin management ── */
function listAdmins() { return db.readUsers().map(safeUser); }

function addAdmin(actor, emailRaw) {
  const email = normEmail(emailRaw);
  if (!/.+@.+\..+/.test(email)) { const e = new Error('Enter a valid email address.'); e.status = 400; throw e; }
  const users = db.readUsers();
  if (users.some((u) => u.email === email)) { const e = new Error('That admin already exists.'); e.status = 400; throw e; }
  const u = newUser(email);
  users.push(u);
  db.writeUsers(users);
  db.logEvent('admin', `Admin added by ${actor.email}: ${email}`);
  return safeUser(u);
}

async function resetAdminPassword(actor, emailRaw) {
  const email = normEmail(emailRaw);
  if (email === normEmail(actor.email)) {
    const e = new Error('You cannot reset your own password — ask another admin (the temp password is emailed to the owner).');
    e.status = 403;
    throw e;
  }
  const users = db.readUsers();
  const user = users.find((u) => u.email === email);
  if (!user) { const e = new Error('No such admin.'); e.status = 404; throw e; }
  const temp = 'BQ-' + crypto.randomBytes(5).toString('hex').toUpperCase();
  const prev = { hash: user.passwordHash, mustChange: user.mustChange };
  user.passwordHash = bcrypt.hashSync(temp, 10);
  user.mustChange = 1;
  user.otpHash = null; user.otpExpires = null; user.sessionHash = null; user.sessionExpires = null;
  db.writeUsers(users);
  const sent = await emailer.sendRawMail(
    email,
    'Your BeSpokeHQ Console password was reset',
    `An admin reset your BeSpokeHQ Console password.\n\nTemporary password: ${temp}\n\nSign in with it (plus the email code) and you'll be asked to set a new password right away.\n\n— BeSpokeHQ Lead Engine`
  );
  if (!sent.ok) {
    // fail closed: nothing changes if the temp password cannot be delivered
    user.passwordHash = prev.hash;
    user.mustChange = prev.mustChange;
    db.writeUsers(users);
    const e = new Error('Reset email could not be sent (SMTP problem) — nothing was changed. ' + (sent.error || ''));
    e.status = 503;
    throw e;
  }
  db.logEvent('admin', `Password reset by ${actor.email} for ${email}`);
  return { ok: true, emailed: maskEmail(email) };
}

module.exports = {
  seedAdmins, loginStep1, verifyOtp, sessionFrom, requireAuth, logout,
  changePassword, listAdmins, addAdmin, resetAdminPassword, safeUser,
  COOKIE, devMode, DEFAULT_TEMP_PASSWORD,
};

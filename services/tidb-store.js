/**
 * TiDB Cloud (MySQL-compatible) persistence backend.
 *
 * Active ONLY when TIDB_URL is set (e.g. mysql://user:pass@host:4000/dbname).
 * Model: the process memory is the working truth; TiDB is the durable snapshot.
 *   - init()  connects, creates tables if missing, loads everything into memory
 *   - writes  mutate memory in db.js, then scheduleFlush(kind) marks a collection
 *   - a 3s loop flushes dirty collections; flushAll() runs on shutdown (SIGTERM)
 * Loss window on a hard kill: ≤3 seconds of writes. Restart reloads the snapshot.
 */
let mysql = null;
const TIDB_URL = (process.env.TIDB_URL || '').trim();

const data = { leads: [], settings: null, activity: [], contacted: [], users: [] };
const dirty = new Set();
let pool = null;
let flushTimer = null;

function cfg() {
  const u = new URL(TIDB_URL);
  return {
    host: u.hostname,
    port: Number(u.port) || 4000,
    user: decodeURIComponent(u.username || ''),
    password: decodeURIComponent(u.password || ''),
    database: (u.pathname || '/').slice(1),
  };
}

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS leads (
    id VARCHAR(64) PRIMARY KEY,
    company_name VARCHAR(255),
    score INT,
    tier VARCHAR(16),
    status VARCHAR(64),
    recommended_plan VARCHAR(32),
    created_at VARCHAR(40),
    updated_at VARCHAR(40),
    data LONGTEXT
  )`,
  `CREATE TABLE IF NOT EXISTS settings_kv (
    k VARCHAR(64) PRIMARY KEY,
    v LONGTEXT
  )`,
  `CREATE TABLE IF NOT EXISTS activity (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    t VARCHAR(40),
    type VARCHAR(32),
    text VARCHAR(1024)
  )`,
  `CREATE TABLE IF NOT EXISTS contacted_domains (
    domain VARCHAR(191) PRIMARY KEY,
    added_at VARCHAR(40)
  )`,
  `CREATE TABLE IF NOT EXISTS users (
    email VARCHAR(191) PRIMARY KEY,
    password_hash VARCHAR(100),
    role VARCHAR(16),
    status VARCHAR(16),
    must_change TINYINT DEFAULT 0,
    created_at VARCHAR(40),
    otp_hash VARCHAR(64) NULL,
    otp_expires VARCHAR(40) NULL,
    otp_attempts INT DEFAULT 0,
    last_otp_at VARCHAR(40) NULL,
    session_hash VARCHAR(64) NULL,
    session_expires VARCHAR(40) NULL
  )`,
];

async function init() {
  if (!TIDB_URL) throw new Error('TIDB_URL not set');
  mysql = require('mysql2/promise');
  const c = cfg();
  pool = mysql.createPool({
    ...c,
    waitForConnections: true,
    connectionLimit: 3,
    connectTimeout: 15000,
    ssl: { minVersion: 'TLSv1.2', rejectUnauthorized: true },
    enableKeepAlive: true,
  });
  await pool.query('SELECT 1');
  for (const stmt of SCHEMA) await pool.query(stmt);
  await loadAll();
  flushTimer = setInterval(() => { if (dirty.size) flushDirty().catch((e) => console.error('[tidb] flush failed:', e.message)); }, 3000);
  flushTimer.unref && flushTimer.unref();
  console.log(`[tidb] connected ${c.host}:${c.port}/${c.database} — leads:${data.leads.length} users:${data.users.length} contacted:${data.contacted.length}`);
}

function rowToUser(r) {
  return {
    email: r.email,
    passwordHash: r.password_hash,
    role: r.role,
    status: r.status,
    mustChange: Number(r.must_change) ? 1 : 0,
    createdAt: r.created_at,
    otpHash: r.otp_hash || null,
    otpExpires: r.otp_expires || null,
    otpAttempts: Number(r.otp_attempts) || 0,
    lastOtpAt: r.last_otp_at || null,
    sessionHash: r.session_hash || null,
    sessionExpires: r.session_expires || null,
  };
}

async function loadAll() {
  const [leads] = await pool.query('SELECT id, data FROM leads');
  data.leads = leads.map((r) => {
    try { return JSON.parse(r.data || '{}'); } catch { return { id: r.id, companyName: '(unreadable row)' }; }
  });
  const [s] = await pool.query(`SELECT v FROM settings_kv WHERE k='settings'`);
  data.settings = s.length ? JSON.parse(s[0].v) : null;
  const [acts] = await pool.query('SELECT t, type, text FROM activity ORDER BY id DESC LIMIT 400');
  data.activity = acts.map((r) => ({ t: r.t, type: r.type, text: r.text }));
  const [c] = await pool.query('SELECT domain, added_at FROM contacted_domains');
  data.contacted = c.map((r) => ({ domain: r.domain, addedAt: r.added_at }));
  const [us] = await pool.query('SELECT * FROM users');
  data.users = us.map(rowToUser);
}

const scheduleFlush = (kind) => dirty.add(kind);

// R30.3 anti-wipe guard: a flush may prune at most 10 rows or 25% of the table,
// whichever is LARGER. Anything bigger means this process's memory disagrees with
// the database (a second instance, a stale boot, human error) — refuse loudly and
// delete nothing. Mass deletes must be explicit (run the SQL by hand on purpose).
const pruneGuard = (what, goneCount, haveCount) => {
  const limit = Math.max(10, Math.floor(haveCount * 0.25));
  if (goneCount <= limit) return true;
  console.error(`[tidb] GUARD: skipped pruning ${goneCount} of ${haveCount} ${what} (limit ${limit}) — this process's copy disagrees with the database (second instance or stale memory?). NOTHING was deleted.`);
  return false;
};

function chunk(arr, n) {
  const out = [];
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
  return out;
}

async function flushLeads() {
  const rows = data.leads.map((l) => [
    l.id, String(l.companyName || '').slice(0, 250), Number(l.score != null ? l.score : (l.leadScore || 0)) || 0,
    String(l.leadTier || l.tier || '').slice(0, 15), String(l.status || '').slice(0, 60),
    String(l.recommendedPlan || '').slice(0, 30), String(l.createdAt || ''), String(l.updatedAt || ''), JSON.stringify(l),
  ]);
  for (const part of chunk(rows, 40)) {
    await pool.query(
      `REPLACE INTO leads (id, company_name, score, tier, status, recommended_plan, created_at, updated_at, data) VALUES ?`,
      [part]
    );
  }
  const [have] = await pool.query('SELECT id FROM leads');
  const keep = new Set(data.leads.map((l) => l.id));
  const gone = have.map((r) => r.id).filter((id) => !keep.has(id));
  if (pruneGuard('leads', gone.length, have.length)) {
    for (const part of chunk(gone, 100)) await pool.query('DELETE FROM leads WHERE id IN (?)', [part]);
  }
}

async function flushSettings() {
  await pool.query(`REPLACE INTO settings_kv (k, v) VALUES ('settings', ?)`, [JSON.stringify(data.settings || {})]);
}

async function flushActivity() {
  await pool.query('DELETE FROM activity');
  const rows = (data.activity || []).slice(0, 400).map((e) => [String(e.t || ''), String(e.type || '').slice(0, 30), String(e.text || '').slice(0, 1000)]);
  for (const part of chunk(rows, 100)) await pool.query('INSERT INTO activity (t, type, text) VALUES ?', [part]);
}

async function flushContacted() {
  const rows = (data.contacted || []).map((x) => [String(x.domain || '').slice(0, 180), String(x.addedAt || '')]);
  for (const part of chunk(rows, 100)) await pool.query('REPLACE INTO contacted_domains (domain, added_at) VALUES ?', [part]);
  const [have] = await pool.query('SELECT domain FROM contacted_domains');
  const keep = new Set(rows.map((r) => r[0]));
  const gone = have.map((r) => r.domain).filter((d) => !keep.has(d));
  if (pruneGuard('contacted domains', gone.length, have.length)) {
    for (const part of chunk(gone, 100)) await pool.query('DELETE FROM contacted_domains WHERE domain IN (?)', [part]);
  }
}

async function flushUsers() {
  const rows = (data.users || []).map((u) => [
    u.email, u.passwordHash, String(u.role || 'admin'), String(u.status || 'active'),
    Number(u.mustChange) ? 1 : 0, String(u.createdAt || ''), u.otpHash, u.otpExpires,
    Number(u.otpAttempts) || 0, u.lastOtpAt, u.sessionHash, u.sessionExpires,
  ]);
  for (const part of chunk(rows, 40)) {
    await pool.query(
      `REPLACE INTO users (email, password_hash, role, status, must_change, created_at, otp_hash, otp_expires, otp_attempts, last_otp_at, session_hash, session_expires) VALUES ?`,
      [part]
    );
  }
  const [have] = await pool.query('SELECT email FROM users');
  const keep = new Set(rows.map((r) => r[0]));
  const gone = have.map((r) => r.email).filter((e) => !keep.has(e));
  if (pruneGuard('users', gone.length, have.length)) {
    for (const part of chunk(gone, 100)) await pool.query('DELETE FROM users WHERE email IN (?)', [part]);
  }
}

const FLUSH = { leads: flushLeads, settings: flushSettings, activity: flushActivity, contacted: flushContacted, users: flushUsers };

async function flushDirty() {
  const kinds = [...dirty];
  dirty.clear();
  for (const k of kinds) {
    if (FLUSH[k]) await FLUSH[k]();
  }
}

async function flushAll() {
  Object.keys(FLUSH).forEach((k) => dirty.add(k));
  if (!pool) return;
  await flushDirty();
}

module.exports = { init, data, scheduleFlush, flushAll, loadAll, pruneGuard };

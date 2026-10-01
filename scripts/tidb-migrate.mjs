/**
 * One-time migration of your Mac's local data up to TiDB (idempotent — safe to re-run):
 *   TIDB_URL="mysql://user:pass@host:4000/dbname" node scripts/tidb-migrate.mjs
 * Carries leads (full documents), the contacted-domain ledger, settings and activity.
 */
import fs from 'node:fs';
import mysql from 'mysql2/promise';
const TIDB_URL = process.env.TIDB_URL || '';
if (!TIDB_URL) { console.error('Set TIDB_URL first.'); process.exit(1); }
const j = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const leads = j('data/leads.json', []);
const contacted = j('data/contacted_domains.json', []).map((x) => (typeof x === 'string' ? { domain: x, addedAt: null } : x));
const settings = j('data/settings.json', null);
const activity = j('data/activity.json', []);
const u = new URL(TIDB_URL);
const pool = mysql.createPool({
  host: u.hostname, port: Number(u.port) || 4000,
  user: decodeURIComponent(u.username), password: decodeURIComponent(u.password),
  database: u.pathname.slice(1), connectionLimit: 2,
  ssl: { minVersion: 'TLSv1.2', rejectUnauthorized: true },
});
let n = 0;
for (const part of leads.length ? [] : []) { void part; }
for (let i = 0; i < leads.length; i += 40) {
  const rows = leads.slice(i, i + 40).map((l) => [l.id, String(l.companyName || '').slice(0, 250), Number(l.score != null ? l.score : (l.leadScore || 0)) || 0, String(l.leadTier || l.tier || '').slice(0, 15), String(l.status || '').slice(0, 60), String(l.recommendedPlan || '').slice(0, 30), String(l.createdAt || ''), String(l.updatedAt || ''), JSON.stringify(l)]);
  if (rows.length) { await pool.query('REPLACE INTO leads (id, company_name, score, tier, status, recommended_plan, created_at, updated_at, data) VALUES ?', [rows]); n += rows.length; }
}
for (const c of contacted) await pool.query('REPLACE INTO contacted_domains (domain, added_at) VALUES (?, ?)', [c.domain, String(c.addedAt || '')]);
if (settings) await pool.query(`REPLACE INTO settings_kv (k, v) VALUES ('settings', ?)`, [JSON.stringify(settings)]);
await pool.query('DELETE FROM activity');
for (let i = 0; i < activity.length; i += 100) {
  const rows = activity.slice(i, i + 100).map((e) => [String(e.t || ''), String(e.type || '').slice(0, 30), String(e.text || '').slice(0, 1000)]);
  if (rows.length) await pool.query('INSERT INTO activity (t, type, text) VALUES ?', [rows]);
}
console.log(`Migrated: ${n} leads · ${contacted.length} contacted domains · settings · ${activity.length} activity events.`);
await pool.end();

/**
 * One-time cleanup: removes test-suite leads that leaked into production TiDB
 * during the un-isolated test run (company names used by npm test fixtures).
 *   node --env-file=.env scripts/cleanup-test-leads.mjs
 * Safe: only deletes rows matching the known test names / test domains.
 */
import mysql from 'mysql2/promise';
const TIDB_URL = process.env.TIDB_URL || '';
if (!TIDB_URL) { console.error('Set TIDB_URL (your .env already has it).'); process.exit(1); }
const u = new URL(TIDB_URL);
const pool = mysql.createPool({
  host: u.hostname, port: Number(u.port) || 4000,
  user: decodeURIComponent(u.username), password: decodeURIComponent(u.password),
  database: u.pathname.slice(1) || 'bespokehq', connectionLimit: 2,
  ssl: { minVersion: 'TLSv1.2', rejectUnauthorized: true },
});
const NAMES = ['Smith Plumbing', 'Brew & Bean', 'Grand Hotels Group'];
const [rows] = await pool.query('SELECT id, company_name, data FROM leads');
const victims = rows.filter((r) => {
  if (NAMES.includes(r.company_name)) return true;
  let site = '';
  try { site = String(JSON.parse(r.data || '{}').website || ''); } catch {}
  return /this-domain-cannot-exist|\.invalid|example\./i.test(site);
});
if (!victims.length) { console.log('Nothing to clean — no test leads found.'); await pool.end(); process.exit(0); }
for (const v of victims) {
  await pool.query('DELETE FROM leads WHERE id = ?', [v.id]);
  console.log(`  deleted: ${v.company_name}`);
}
console.log(`Done — ${victims.length} test lead(s) removed from TiDB.`);
await pool.end();

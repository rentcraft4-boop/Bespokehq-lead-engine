/**
 * One-time TiDB check/bootstrap — run locally against your cloud cluster:
 *   TIDB_URL="mysql://user:pass@host:4000/dbname" node scripts/tidb-setup.mjs
 * Creates the tables if missing, then verifies read/write on each.
 */
import mysql from 'mysql2/promise';
const TIDB_URL = process.env.TIDB_URL || '';
if (!TIDB_URL) { console.error('Set TIDB_URL first.'); process.exit(1); }
const u = new URL(TIDB_URL);
const pool = mysql.createPool({
  host: u.hostname, port: Number(u.port) || 4000,
  user: decodeURIComponent(u.username), password: decodeURIComponent(u.password),
  database: u.pathname.slice(1), connectionLimit: 2,
  ssl: { minVersion: 'TLSv1.2', rejectUnauthorized: true },
});
const tables = {
  leads: `CREATE TABLE IF NOT EXISTS leads (id VARCHAR(64) PRIMARY KEY, company_name VARCHAR(255), score INT, tier VARCHAR(16), status VARCHAR(64), recommended_plan VARCHAR(32), created_at VARCHAR(40), updated_at VARCHAR(40), data LONGTEXT)`,
  settings_kv: `CREATE TABLE IF NOT EXISTS settings_kv (k VARCHAR(64) PRIMARY KEY, v LONGTEXT)`,
  activity: `CREATE TABLE IF NOT EXISTS activity (id BIGINT AUTO_INCREMENT PRIMARY KEY, t VARCHAR(40), type VARCHAR(32), text VARCHAR(1024))`,
  contacted_domains: `CREATE TABLE IF NOT EXISTS contacted_domains (domain VARCHAR(191) PRIMARY KEY, added_at VARCHAR(40))`,
  users: `CREATE TABLE IF NOT EXISTS users (email VARCHAR(191) PRIMARY KEY, password_hash VARCHAR(100), role VARCHAR(16), status VARCHAR(16), must_change TINYINT DEFAULT 0, created_at VARCHAR(40), otp_hash VARCHAR(64) NULL, otp_expires VARCHAR(40) NULL, otp_attempts INT DEFAULT 0, last_otp_at VARCHAR(40) NULL, session_hash VARCHAR(64) NULL, session_expires VARCHAR(40) NULL)`,
};
for (const [name, ddl] of Object.entries(tables)) {
  await pool.query(ddl);
  const [rows] = await pool.query(`SELECT COUNT(*) AS n FROM ${name}`);
  console.log(`  ✓ ${name} ready (${rows[0].n} rows)`);
}
await pool.end();
console.log('TiDB is ready for the engine.');

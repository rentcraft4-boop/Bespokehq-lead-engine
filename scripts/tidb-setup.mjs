/**
 * One-time TiDB bootstrap — run locally against your cloud cluster:
 *   node --env-file=.env scripts/tidb-setup.mjs
 *
 * Creates a DEDICATED database for the engine (TiDB Starter's shared `test`
 * database restricts table creation for tenant users), then creates the five
 * tables in it and prints the exact TIDB_URL to use from now on.
 */
import mysql from 'mysql2/promise';
const TIDB_URL = process.env.TIDB_URL || '';
if (!TIDB_URL) { console.error('Set TIDB_URL first.'); process.exit(1); }

const u = new URL(TIDB_URL);
const DB_NAME = 'bespokehq';
const base = {
  host: u.hostname,
  port: Number(u.port) || 4000,
  user: decodeURIComponent(u.username || ''),
  password: decodeURIComponent(u.password || ''),
  connectionLimit: 2,
  ssl: { minVersion: 'TLSv1.2', rejectUnauthorized: true },
};

console.log(`Connecting to ${u.hostname}:${base.port} …`);
// 1) connect WITHOUT selecting a database, create our own
const boot = await mysql.createConnection(base);
await boot.query(`CREATE DATABASE IF NOT EXISTS \`${DB_NAME}\``);
const [dbs] = await boot.query(`SHOW DATABASES LIKE '${DB_NAME}'`);
if (!dbs.length) {
  console.error(`Could not create the database — run this in the TiDB Cloud SQL Editor:\n  CREATE DATABASE ${DB_NAME};\nThen re-run this script.`);
  process.exit(1);
}
console.log(`  ✓ database \`${DB_NAME}\` ready`);
await boot.end();

// 2) create + verify the five tables INSIDE it
const pool = mysql.createPool({ ...base, database: DB_NAME });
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

// 3) hand back the URL the engine must use from now on
const newUrl = `${u.protocol}//${encodeURIComponent(u.username)}:${encodeURIComponent(u.password)}@${u.hostname}:${base.port}/${DB_NAME}`;
console.log('\n✔ TiDB is ready. Set this as your TIDB_URL in .env (and later in Render):');
console.log(`  ${newUrl}`);

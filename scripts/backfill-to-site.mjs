/**
 * One-off idempotent backfill: push every local lead to the site's ingest endpoint.
 * Safe to re-run (updatedAt-wins upsert on the site ignores unchanged/older rows).
 *
 * Usage:
 *   INGEST_URL=https://bespoke-hq.com/api/leads-ingest INGEST_SECRET=... node scripts/backfill-to-site.mjs
 *   (or: settings.json ingestUrl/ingestSecret; CLI flags override both: --url=... --key=...)
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const db = require(path.join(ROOT, 'services/db.js'));
const bridge = require(path.join(ROOT, 'services/bridge.js'));
const axios = require(path.join(ROOT, 'node_modules/axios'));

const args = Object.fromEntries(process.argv.slice(2).map((a) => {
  const m = a.match(/^--([^=]+)=(.*)$/);
  return m ? [m[1], m[2]] : [a.replace(/^--/, ''), true];
}));
const settings = db.getSettings();
const url = args.url || process.env.INGEST_URL || settings.ingestUrl || '';
const secret = args.key || process.env.INGEST_SECRET || settings.ingestSecret || '';
const keyId = process.env.INGEST_KEY_ID || 'primary';

if (!url || !secret) {
  console.error('Missing ingest URL/secret. Set INGEST_URL and INGEST_SECRET (or settings.json ingestUrl/ingestSecret).');
  process.exit(1);
}

const leads = db.getLeads().map((l) => bridge.sanitizeLead(l)).filter(Boolean);
console.log(`Backfilling ${leads.length} lead(s) → ${url}`);

let accepted = 0, skippedStale = 0, failed = 0;
for (let i = 0; i < leads.length; i += 200) {
  const chunk = leads.slice(i, i + 200);
  const ts = Date.now();
  const rawBody = JSON.stringify({ generatedAt: new Date().toISOString(), leads: chunk, deleted: [] });
  try {
    const res = await axios.post(url, rawBody, {
      headers: {
        'content-type': 'application/json',
        'x-lead-key': keyId,
        'x-lead-timestamp': String(ts),
        'x-lead-signature': crypto.createHmac('sha256', secret).update(`${keyId}.${ts}.${rawBody}`).digest('hex'),
      },
      timeout: 60000,
    });
    accepted += Number(res.data?.accepted || 0);
    skippedStale += Number(res.data?.skippedStale || 0) + Number(res.data?.skippedTombstoned || 0);
    console.log(`  batch ${Math.floor(i / 200) + 1}: ${chunk.length} sent → ${JSON.stringify(res.data)}`);
  } catch (err) {
    failed += chunk.length;
    console.error(`  batch ${Math.floor(i / 200) + 1}: FAILED (${err.response?.status || err.message})`);
  }
}
console.log(`Done. accepted=${accepted} skipped=${skippedStale} failed=${failed}`);
process.exit(failed ? 1 : 0);

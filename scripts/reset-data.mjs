/**
 * BeSpokeHQ Lead Engine — one-command fresh start.
 * Wipes leads, the contacted-domains ledger, and settings back to factory seeds.
 * Usage: npm run reset-data
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const seeds = {
  'data/leads.json': '[]',
  'data/contacted_domains.json': '[]',
  'data/settings.json': '{}',
  'data/bridge-queue.json': '{"leads":[],"deleted":[]}',
  'data/activity.json': '[]',
  'data/users.json': '[]',
};
for (const [rel, seed] of Object.entries(seeds)) {
  fs.writeFileSync(path.join(ROOT, rel), seed, 'utf8');
  console.log(`  reset ${rel}`);
}
console.log('Fresh start ready — zero leads, empty ledger, default settings.');

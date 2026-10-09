#!/usr/bin/env node
/**
 * R28.5 GATE SWEEP — run the quality gate over EVERY lead already in the database.
 *
 * Your Leads list (and the whole Outreach follow-up queue) is full of PRE-R28 rows:
 * homework pages, directories, sports clubs, porn spam domains — scored 70-96 by the
 * OLD scoring and scheduled for follow-ups by the OLD pipeline. The gate now blocks
 * emailing them (correctly), but they still clutter the feed and the Outreach buckets.
 *
 * This sweep applies today's gate to yesterday's data: every lead whose name fails
 * the business-shape rules gets quarantined (score 0, tier QUARANTINED, hidden).
 * Real businesses pass untouched — their follow-up slots stay live.
 *
 *   DRY RUN (recommended first):  node --env-file=.env scripts/gate-sweep.mjs
 *   APPLY:                        node --env-file=.env scripts/gate-sweep.mjs --apply
 */
import db from '../services/db.js';
import gate from '../services/quality-gate.js';

const APPLY = process.argv.includes('--apply');

await db.init();
const leads = db.getLeads();
console.log(`Gate sweep over ${leads.length} leads (${db.storageMode()}) — ${APPLY ? 'APPLY MODE' : 'DRY RUN (nothing changes; add --apply to quarantine)'}`);

let keep = 0, hit = 0;
const samples = [];
for (const l of leads) {
  if (l.status === 'Unreachable' || l.leadTier === 'QUARANTINED') { keep++; continue; }
  const v = gate.classifyLead(l);
  if (v.ok) { keep++; continue; }
  hit++;
  samples.push(`  ✗ ${String(l.companyName || '(no name)').slice(0, 50).padEnd(50)} → ${v.reason}`);
  if (APPLY) {
    db.updateLead(l.id, {
      status: 'Unreachable',
      leadTier: 'QUARANTINED',
      leadScore: 0,
      notes: `${l.notes ? l.notes + ' | ' : ''}Quarantined by R28.5 gate sweep: ${v.reason}`,
    });
  }
}
console.log('\n' + samples.slice(0, 30).join('\n'));
if (samples.length > 30) console.log(`  … and ${samples.length - 30} more`);
console.log(`\nResult: ${hit} would be quarantined, ${keep} stay untouched.`);
if (!APPLY && hit > 0) console.log('Re-run with --apply to quarantine them for real.');
if (APPLY) { await db.flushAll(); console.log('Applied and flushed to storage.'); }
process.exit(0);

/**
 * BeSpokeHQ Lead Engine — bridge to the site (services/bridge.js).
 *
 * Pushes new/changed/deleted leads to bespoke-hq.com's signed ingest endpoint, which
 * upserts them into the Neon `leads` table. The site NEVER gets database credentials —
 * this module speaks only HTTPS + HMAC to one URL.
 *
 * Design:
 *  - db.js calls bridge.markDirty(id) on every create/update and bridge.markDeleted(id, snap)
 *    on every delete. Dirty-set lives in memory; a failed flush persists to
 *    data/bridge-queue.json so offline gaps and restarts never lose a change.
 *  - One flush every BRIDGE_INTERVAL_MS (default 60s): batches of ≤200 leads + tombstones,
 *    signed with x-lead-key / x-lead-timestamp / x-lead-signature exactly as the site's
 *    _routes/leads-ingest.mjs verifies it.
 *  - Config: settings.ingestUrl / settings.ingestSecret / settings.bridgeIntervalMs, with
 *    env overrides INGEST_URL / INGEST_SECRET / BRIDGE_INTERVAL_MS (env always wins).
 *  - Secret discipline: the ingest secret never leaves this process except in signatures.
 *
 * Idempotency: every batch carries full lead objects with updatedAt — the site's
 * updatedAt-wins upsert makes retries and the one-off backfill harmless.
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const axios = require('axios');
const db = require('./db');

const QUEUE_FILE = path.join(__dirname, '..', 'data', 'bridge-queue.json');
const BATCH_SIZE = 200;

/** Fields sent upstream — MUST stay in sync with the site's strict allowlist. */
function sanitizeLead(lead) {
  if (!lead || typeof lead !== 'object') return null;
  return {
    id: lead.id,
    companyName: lead.companyName || '',
    website: lead.website || '',
    niche: lead.niche || '',
    location: lead.location || '',
    contactPerson: lead.contactPerson || '',
    email: lead.email || '',
    allEmails: Array.isArray(lead.allEmails) ? lead.allEmails.slice(0, 20) : [],
    phone: lead.phone || '',
    allPhones: Array.isArray(lead.allPhones) ? lead.allPhones.slice(0, 20) : [],
    linkedIn: lead.linkedIn || '',
    instagram: lead.instagram || '',
    redditUser: lead.redditUser || '',
    contactFormUrl: lead.contactFormUrl || '',
    techStack: Array.isArray(lead.techStack) ? lead.techStack.slice(0, 30) : [],
    ttfbMs: lead.ttfbMs == null ? null : Number(lead.ttfbMs),
    performanceScore: lead.performanceScore == null ? null : Number(lead.performanceScore),
    issuesDetected: Array.isArray(lead.issuesDetected) ? lead.issuesDetected.slice(0, 20) : [],
    leadScore: lead.leadScore == null ? null : Number(lead.leadScore),
    leadTier: lead.leadTier || '',
    status: lead.status || 'Discovered',
    channelUsed: lead.channelUsed || '',
    lastContactDate: lead.lastContactDate || null,
    nextFollowUpDate: lead.nextFollowUpDate || null,
    pitches: lead.pitches && typeof lead.pitches === 'object' ? {
      coldEmail: lead.pitches.coldEmail && typeof lead.pitches.coldEmail === 'object'
        ? { subject: String(lead.pitches.coldEmail.subject || ''), body: String(lead.pitches.coldEmail.body || '') }
        : null,
      contactForm: String(lead.pitches.contactForm || ''),
      linkedIn: String(lead.pitches.linkedIn || ''),
    } : {},
    notes: lead.notes || '',
    recommendedPlan: lead.recommendedPlan || '',
    planReason: lead.planReason || '',
    pitchHistory: Array.isArray(lead.pitchHistory) ? lead.pitchHistory.slice(0, 50) : [],
    aiModelUsed: lead.aiModelUsed || '',
    createdAt: lead.createdAt || null,
    updatedAt: lead.updatedAt || null,
  };
}

function cfg() {
  const s = db.getSettings();
  return {
    url: (process.env.INGEST_URL || s.ingestUrl || '').trim(),
    secret: (process.env.INGEST_SECRET || s.ingestSecret || '').trim(),
    keyId: (process.env.INGEST_KEY_ID || 'primary').trim(),
    intervalMs: Number(process.env.BRIDGE_INTERVAL_MS) || Number(s.bridgeIntervalMs) || 60000,
  };
}

function sign(secret, keyId, ts, rawBody) {
  return crypto.createHmac('sha256', secret).update(`${keyId}.${ts}.${rawBody}`).digest('hex');
}

/* ── dirty set + persistent retry queue ─────────────────────────────────── */
const dirty = new Set();
const deleted = new Map(); // id -> {id, deletedAt, companyName, website}
let queue = { leads: [], deleted: [] }; // persisted backlog of full payloads not yet acked
let flushing = false;

function loadQueue() {
  try {
    if (fs.existsSync(QUEUE_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(QUEUE_FILE, 'utf8'));
      queue = {
        leads: Array.isArray(parsed.leads) ? parsed.leads.slice(0, 5000) : [],
        deleted: Array.isArray(parsed.deleted) ? parsed.deleted.slice(0, 5000) : [],
      };
    }
  } catch (err) {
    console.error('[bridge] queue file unreadable, starting empty:', err.message);
    queue = { leads: [], deleted: [] };
  }
}

function persistQueue() {
  try {
    const tmp = QUEUE_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(queue), 'utf8');
    fs.renameSync(tmp, QUEUE_FILE);
  } catch (err) {
    console.error('[bridge] failed to persist queue:', err.message);
  }
}

function markDirty(id) {
  if (id) dirty.add(id);
}
function markDeleted(id, snap) {
  if (!id) return;
  dirty.delete(id);
  // Prefer the freshest tombstone if the same id is deleted repeatedly.
  const prev = deleted.get(id);
  if (!prev || new Date(prev.deletedAt) < new Date(snap && snap.deletedAt)) {
    deleted.set(id, {
      id,
      deletedAt: (snap && snap.deletedAt) || new Date().toISOString(),
      companyName: (snap && snap.companyName) || '',
      website: (snap && snap.website) || '',
    });
  }
}

/* ── flush ──────────────────────────────────────────────────────────────── */
async function postBatch(batch) {
  const { url, secret, keyId } = cfg();
  const ts = Date.now();
  const rawBody = JSON.stringify(batch);
  const res = await axios.post(url, rawBody, {
    headers: {
      'content-type': 'application/json',
      'x-lead-key': keyId,
      'x-lead-timestamp': String(ts),
      'x-lead-signature': sign(secret, keyId, ts, rawBody),
    },
    timeout: 20000,
  });
  if (res.status >= 300) throw new Error(`ingest answered ${res.status}`);
  return res.data || {};
}

async function flush() {
  const { url, secret } = cfg();
  if (!url || !secret || flushing) return { skipped: true };
  flushing = true;
  try {
    // Pull dirty leads (existing rows only) and fold the persisted backlog in front.
    const freshLeads = [];
    for (const id of dirty) {
      const lead = db.getLead(id);
      dirty.delete(id);
      if (lead) freshLeads.push(sanitizeLead(lead));
    }
    const allLeads = queue.leads.concat(freshLeads);
    const allDeleted = queue.deleted.concat([...deleted.values()]);
    deleted.clear();

    if (!allLeads.length && !allDeleted.length) return { nothing: true };

    let sent = 0, acked = 0;
    const remaining = { leads: [], deleted: [] };

    for (let i = 0; i < allLeads.length; i += BATCH_SIZE) {
      const chunk = allLeads.slice(i, i + BATCH_SIZE);
      try {
        const r = await postBatch({ generatedAt: new Date().toISOString(), leads: chunk, deleted: [] });
        sent += chunk.length;
        acked += Number(r.accepted || 0);
      } catch (err) {
        remaining.leads.push(...chunk);
        if (sent === 0 && i === 0) console.error('[bridge] flush failed:', err.message);
      }
    }
    for (let i = 0; i < allDeleted.length; i += BATCH_SIZE) {
      const chunk = allDeleted.slice(i, i + BATCH_SIZE);
      try {
        await postBatch({ generatedAt: new Date().toISOString(), leads: [], deleted: chunk });
      } catch (err) {
        remaining.deleted.push(...chunk);
      }
    }

    queue = remaining;
    persistQueue();
    if (sent) db.logEvent('pushed', `Synced ${sent} lead(s) → bespoke-hq.com (${acked} accepted)`);
    if (sent || !remaining.leads.length) {
      console.log(`[bridge] pushed ${sent} lead(s) → ${url} (${acked} accepted, backlog ${remaining.leads.length + remaining.deleted.length})`);
    }
    return { sent, acked, backlog: remaining.leads.length + remaining.deleted.length };
  } finally {
    flushing = false;
  }
}

let timer = null;
function start() {
  const { url, secret, intervalMs } = cfg();
  loadQueue();
  if (!url || !secret) {
    console.log('[bridge] ingest URL/secret not configured — site sync idle (settings.ingestUrl / INGEST_URL).');
    return;
  }
  if (timer) return;
  timer = setInterval(() => flush().catch(() => {}), Math.max(1000, intervalMs));
  // First push shortly after boot so restarts catch up fast (interval-capped so fast
  // intervals — tests — catch up instantly too).
  setTimeout(() => flush().catch(() => {}), Math.min(4000, Math.max(250, intervalMs)));
  console.log(`[bridge] live → ${url} every ${Math.round(intervalMs / 1000)}s (backlog ${queue.leads.length + queue.deleted.length})`);
}
function stop() { if (timer) { clearInterval(timer); timer = null; } }
function reset() { dirty.clear(); deleted.clear(); queue = { leads: [], deleted: [] }; persistQueue(); }
function backlogCount() { return queue.leads.length + queue.deleted.length + dirty.size + deleted.size; }

module.exports = { start, stop, flush, markDirty, markDeleted, reset, backlogCount, sanitizeLead, cfg };

// .env first — every key (Groq/Claude, site sync, port) lives here and flows everywhere.
require('dotenv').config({ path: process.env.DOTENV_CONFIG_PATH || '.env' });

const express = require('express');
const path = require('path');
const db = require('./services/db');
const lmStudio = require('./services/lmStudio');
const auditor = require('./services/auditor');
const discovery = require('./services/discovery');
const overpass = require('./services/overpass');
const emailer = require('./services/emailer');
const autopilot = require('./services/autopilot');
const bridge = require('./services/bridge');

// R29.6 speed: reuse HTTPS connections instead of a fresh TLS handshake per call
const http = require('http'), https = require('https');
http.defaultAgent = new http.Agent({ keepAlive: true });
https.defaultAgent = new https.Agent({ keepAlive: true });
const axiosBoot = require('axios');
axiosBoot.defaults.httpAgent = http.defaultAgent;
axiosBoot.defaults.httpsAgent = https.defaultAgent;

const app = express();
const PORT = process.env.PORT || 5050;
// BeSpokeHQ: bind loopback by default for local use. On Render (cloud) the auth gate
// below protects every page and API — set HOST=0.0.0.0 ONLY with auth active (it is).
const HOST = process.env.HOST || '127.0.0.1';

// BeSpokeHQ: the UI is served by THIS server, so cross-origin calls are never legitimate.
// No cors() — and an explicit guard rejects cross-origin requests (a random webpage hitting
// 127.0.0.1 must not be able to fire state-changing POSTs at your local engine).
app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin) {
    const host = req.headers.host || '';
    if (origin !== `http://${host}` && origin !== `https://${host}`) {
      return res.status(403).json({ ok: false, error: 'Cross-origin request blocked.' });
    }
  }
  next();
});
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));
/* ══════════ AUTH: open routes (health + sign-in), then EVERYTHING is gated ══════════ */
const auth = require('./services/auth');
app.set('trust proxy', 1); // behind Render's proxy: req.ip = the real client
const isSecureReq = (req) => req.secure || String(req.headers['x-forwarded-proto'] || '').includes('https');
const authErr = (res, e) => {
  if (e.retryAfter) res.setHeader('Retry-After', String(e.retryAfter));
  res.status(e.status || 500).json({ ok: false, error: e.message });
};

app.get('/api/health', (req, res) => res.json({ ok: true, uptime: Math.round(process.uptime()), storage: db.storageMode }));

app.post('/api/auth/login', async (req, res) => {
  try { res.json(await auth.loginStep1(req.body.email, req.body.password, req.ip)); }
  catch (e) { authErr(res, e); }
});
app.post('/api/auth/verify', (req, res) => {
  try {
    const r = auth.verifyOtp(req.body.email, req.body.code, req.ip);
    res.setHeader('Set-Cookie', `${auth.COOKIE}=${r.token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${7 * 24 * 3600}${isSecureReq(req) ? '; Secure' : ''}`);
    res.json({ ok: true, email: r.user.email, mustChange: !!r.user.mustChange });
  } catch (e) { authErr(res, e); }
});
app.post('/api/auth/logout', (req, res) => {
  const u = auth.sessionFrom(req);
  if (u) auth.logout(u);
  res.setHeader('Set-Cookie', `${auth.COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`);
  res.json({ ok: true });
});
app.get('/api/auth/me', auth.requireAuth, (req, res) => res.json({ ok: true, email: req.user.email, role: req.user.role, mustChange: !!req.user.mustChange }));
app.post('/api/auth/change-password', auth.requireAuth, (req, res) => {
  try { auth.changePassword(req.user, req.body.password, req.body.password2); res.json({ ok: true }); }
  catch (e) { authErr(res, e); }
});
app.get('/login', (req, res) => res.sendFile(path.join(__dirname, 'public', 'login.html')));

// the gate: every other /api route requires a signed-in admin
// (AUTH_OFF exists ONLY for non-production test rigs; NODE_ENV=production ignores it)
const authOff = process.env.AUTH_OFF === '1' && process.env.NODE_ENV !== 'production';
app.use('/api', (req, res, next) => (authOff ? next() : auth.requireAuth(req, res, next)));

// admin management (gated)
app.get('/api/admins', auth.requireAuth, (req, res) => res.json({ ok: true, admins: auth.listAdmins() }));
app.post('/api/admins', auth.requireAuth, (req, res) => {
  try { res.json({ ok: true, admin: auth.addAdmin(req.user, req.body.email) }); }
  catch (e) { authErr(res, e); }
});
// true "sync with the database": persists pending writes, then re-reads the
// whole store (TiDB in cloud mode / JSON files locally) so every admin converges.
app.post('/api/sync', auth.requireAuth, async (req, res) => {
  try {
    const r = await db.reload();
    res.json({ ok: true, leads: r.leads, storage: r.storage });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

app.post('/api/admins/reset', async (req, res) => {
  try { res.json(await auth.resetAdminPassword(req.user, req.body.email)); }
  catch (e) { authErr(res, e); }
});

// page guard: the consoles themselves need a session too
app.use((req, res, next) => {
  if (['/', '/index.html', '/console.html', '/crm'].includes(req.path) && !authOff && !auth.sessionFrom(req)) {
    return res.redirect('/login');
  }
  next();
});

// BeSpokeHQ Lead Console at the root; the legacy CRM stays at /crm (both session-gated)
app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'public', 'console.html')));
app.get('/crm', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

app.use(express.static(path.join(__dirname, 'public')));

// --- STATUS & STATS ---
app.get('/api/status', async (req, res) => {
  const lmStatus = await lmStudio.checkConnection();
  const stats = db.getStats();
  const settings = db.getSettings();

  res.json({
    ok: true,
    lmStudio: lmStatus,
    stats,
    settings: {
      autopilotEnabled: settings.autopilotEnabled,
      autopilotMinScore: settings.autopilotMinScore,
      selectedModel: settings.selectedModel,
      smtpConfigured: !!(settings.smtp?.host && settings.smtp?.user)
    }
  });
});

app.get('/api/activity', (req, res) => {
  res.json({ ok: true, events: db.getActivity(80) });
});

app.get('/api/stats', (req, res) => {
  res.json({ ok: true, stats: db.getStats() });
});

// --- LEADS CRUD ---
app.get('/api/leads', (req, res) => {
  const { status, tier, channel, contactType, search, sortBy, sortOrder } = req.query;
  let leads = db.getLeads();

  // R28: quarantined leads stay out of the working feed unless explicitly asked for
  if (!status && req.query.includeQuarantined !== '1') {
    const qCount = leads.filter(l => l.status === 'Unreachable' || l.leadTier === 'QUARANTINED').length;
    leads = leads.filter(l => !(l.status === 'Unreachable' || l.leadTier === 'QUARANTINED'));
    res.set('X-Quarantined-Count', String(qCount));
  }

  // Filters
  if (status && status !== 'ALL') {
    if (status === 'Review Needed') {
      leads = leads.filter(l => l.status === 'Review Needed' || l.status === 'Discovered');
    } else {
      leads = leads.filter(l => l.status === status);
    }
  }

  if (tier && tier !== 'ALL') {
    leads = leads.filter(l => l.leadTier === tier);
  }

  if (channel && channel !== 'ALL') {
    leads = leads.filter(l => l.channelUsed === channel);
  }

  if (contactType && contactType !== 'ALL') {
    if (contactType === 'EMAIL') {
      leads = leads.filter(l => Boolean(l.email && l.email.length > 0));
    } else if (contactType === 'PHONE_ONLY') {
      leads = leads.filter(l => Boolean(l.phone && l.phone.length > 0) && (!l.email || l.email.length === 0));
    } else if (contactType === 'BOTH') {
      leads = leads.filter(l => Boolean(l.email && l.email.length > 0) && Boolean(l.phone && l.phone.length > 0));
    } else if (contactType === 'PHONE') {
      leads = leads.filter(l => Boolean(l.phone && l.phone.length > 0));
    }
  }

  if (search) {
    const q = search.toLowerCase();
    leads = leads.filter(l =>
      (l.companyName && l.companyName.toLowerCase().includes(q)) ||
      (l.website && l.website.toLowerCase().includes(q)) ||
      (l.niche && l.niche.toLowerCase().includes(q)) ||
      (l.location && l.location.toLowerCase().includes(q)) ||
      (l.contactPerson && l.contactPerson.toLowerCase().includes(q)) ||
      (l.email && l.email.toLowerCase().includes(q)) ||
      (l.redditUser && l.redditUser.toLowerCase().includes(q)) ||
      (l.notes && l.notes.toLowerCase().includes(q))
    );
  }

  // Sorting
  leads.sort((a, b) => {
    let fieldA = a[sortBy || 'updatedAt'] || '';
    let fieldB = b[sortBy || 'updatedAt'] || '';

    if (sortBy === 'leadScore' || sortBy === 'ttfbMs') {
      fieldA = Number(fieldA) || 0;
      fieldB = Number(fieldB) || 0;
    }

    if (sortOrder === 'asc') {
      return fieldA > fieldB ? 1 : -1;
    } else {
      return fieldA < fieldB ? 1 : -1;
    }
  });

  res.json({ ok: true, leads, count: leads.length, stats: db.getStats() });
});

app.get('/api/leads/:id', (req, res) => {
  const lead = db.getLead(req.params.id);
  if (!lead) return res.status(404).json({ ok: false, error: 'Lead not found' });
  res.json({ ok: true, lead });
});

app.post('/api/leads', (req, res) => {
  const newLead = db.createLead(req.body);
  res.json({ ok: true, lead: newLead });
});

app.put('/api/leads/:id', (req, res) => {
  const updated = db.updateLead(req.params.id, req.body);
  if (!updated) return res.status(404).json({ ok: false, error: 'Lead not found' });
  res.json({ ok: true, lead: updated });
});

app.delete('/api/leads/:id', (req, res) => {
  const success = db.deleteLead(req.params.id);
  if (!success) return res.status(404).json({ ok: false, error: 'Lead not found' });
  res.json({ ok: true, message: 'Lead deleted' });
});

const OUTCOMES = ['Replied', 'Interested', 'Not now', 'Dead', ''];
app.post('/api/leads/:id/outcome', (req, res) => {
  const outcome = req.body && req.body.outcome;
  if (!OUTCOMES.includes(outcome)) return res.status(400).json({ ok: false, error: 'outcome must be one of: ' + OUTCOMES.filter(Boolean).join(', ') });
  const lead = db.getLead(req.params.id);
  if (!lead) return res.status(404).json({ ok: false, error: 'Lead not found' });
  const updated = db.updateLead(req.params.id, { outcome: outcome || null, lastOutcomeAt: outcome ? new Date().toISOString() : null });
  db.logEvent('outcome', `${lead.companyName || 'Lead'} marked ${outcome || '(cleared)'}`);
  res.json({ ok: true, lead: updated });
});

app.post('/api/leads/:id/stop', (req, res) => {
  const lead = db.getLead(req.params.id);
  if (!lead) return res.status(404).json({ ok: false, error: 'Lead not found' });
  const host = require('./services/quality-gate').hostnameOf(lead.website || '');
  if (host) db.markDomainStopped(host, 'stopped from console');
  const updated = db.updateLead(req.params.id, { status: 'Stopped' });
  db.logEvent('stop', `${lead.companyName || 'Lead'} STOPPED — domain ${host || '(unknown)'} can never be contacted again`);
  res.json({ ok: true, lead: updated, domain: host });
});

app.post('/api/leads/clear-all', (req, res) => {
  db.clearAllLeads();
  res.json({ ok: true, message: 'All leads cleared successfully', stats: db.getStats() });
});

// --- AUDITING & AI SCORING ---
app.post('/api/audit', async (req, res) => {
  const { url } = req.body;
  if (!url) return res.status(400).json({ ok: false, error: 'URL is required' });

  try {
    const auditResult = await auditor.auditWebsite(url);
    if (auditResult.unreachable) {
      return res.json({ ok: false, unreachable: true, message: 'Site unreachable — no audit fabricated, nothing scored.', audit: auditResult });
    }
    res.json({ ok: true, audit: auditResult });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post('/api/leads/:id/audit-and-score', async (req, res) => {
  const lead = db.getLead(req.params.id);
  if (!lead) return res.status(404).json({ ok: false, error: 'Lead not found' });

  try {
    let auditData = lead;
    if (lead.website && lead.website.startsWith('http')) {
      const audit = await auditor.auditWebsite(lead.website);
      if (audit.unreachable) {
        const marked = db.updateLead(lead.id, {
          status: 'Unreachable',
          issuesDetected: ['Site unreachable at audit time: ' + (audit.error || 'unknown')],
          notes: (lead.notes ? lead.notes + ' | ' : '') + 'Auto-marked unreachable — excluded from pitching.'
        });
        return res.json({ ok: true, lead: marked, unreachable: true, message: 'Site unreachable — lead marked Unreachable, never scored or pitched.' });
      }
      auditData = {
        ...lead,
        companyName: lead.companyName && lead.companyName !== 'Untitled Prospect' ? lead.companyName : audit.companyName,
        techStack: audit.techStack,
        ttfbMs: audit.ttfbMs,
        performanceScore: audit.performanceScore,
        issuesDetected: audit.issuesDetected,
        email: lead.email || audit.email,
        phone: lead.phone || audit.phone,
        linkedIn: lead.linkedIn || audit.linkedIn,
        instagram: lead.instagram || audit.instagram,
        contactFormUrl: lead.contactFormUrl || audit.contactFormUrl
      };
    }

    const aiResult = await lmStudio.scoreAndGeneratePitches(auditData);
    const updated = db.updateLead(lead.id, {
      ...auditData,
      leadScore: aiResult.leadScore,
      scoreReasons: aiResult.scoreReasons || [],
      leadTier: aiResult.leadTier,
      issuesDetected: aiResult.issuesSummary || auditData.issuesDetected,
      pitches: aiResult.pitches,
      recommendedPlan: aiResult.recommendedPlan || '',
      planReason: aiResult.planReason || '',
      aiModelUsed: aiResult.aiModelUsed || '',
      status: lead.status === 'Discovered' ? 'Review Needed' : lead.status
    });

    db.logEvent('scored', `${updated.companyName || 'Lead'} → ${aiResult.leadScore} ${aiResult.leadTier} · ${(aiResult.recommendedPlan || '').replace('plan', 'Offer #')} · by ${aiResult.aiModelUsed}`);
    res.json({ ok: true, lead: updated, aiModelUsed: aiResult.aiModelUsed });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// --- OUTREACH DISPATCH ---
app.post('/api/leads/:id/outreach', async (req, res) => {
  const { channel, subject, body } = req.body;
  const lead = db.getLead(req.params.id);
  if (!lead) return res.status(404).json({ ok: false, error: 'Lead not found' });

  try {
    if (channel === 'Email') {
      const result = await emailer.sendOutreachEmail(lead.id, subject, body);
      return res.json({ ok: true, result });
    } else {
      // Manual-assist channels (LinkedIn / Contact Form / Reddit DM / NextDoor DM):
      // the UI copies the pitch and opens the target page; this endpoint just logs the
      // touchpoint. EMAIL (your Gmail/SMTP) is the ONLY channel that actually sends.
      const updated = db.updateLead(lead.id, {
        status: 'Outreach Sent',
        channelUsed: channel || lead.channelUsed || 'Contact Form',
        lastContactDate: new Date().toISOString(),
        nextFollowUpDate: new Date(Date.now() + 86400000 * 3).toISOString().split('T')[0]
      });
      return res.json({
        ok: true,
        result: {
          success: true,
          mode: 'MANUAL_DISPATCH_LOGGED',
          lead: updated
        }
      });
    }
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// --- DISCOVERY ENDPOINTS ---
// R30 — OpenStreetMap harvest: real businesses by trade + city, including ones
// with NO website at all (the strongest prospect type — invisible online).
app.post('/api/discover/maps', async (req, res) => {
  const { niche, location, limit = 30, noWebsiteCap = 5 } = req.body || {};
  if (!niche || !location) return res.status(400).json({ ok: false, error: 'Niche and Location are required' });
  try {
    const result = await overpass.harvest({ niche, location, limit: Number(limit) || 30 });
    const created = overpass.createNoWebsiteLeads(result.noWebsite, { niche, location }, Number(noWebsiteCap) || 5);
    db.logEvent('discover', `OSM harvest ${niche} in ${location}: ${result.withWebsite.length} with site, ${result.noWebsite.length} without, ${created.length} no-website leads created`);
    res.json({ ok: true, withWebsite: result.withWebsite.length, noWebsiteFound: result.noWebsite.length, noWebsiteCreated: created.length, leads: created, query: result.query });
  } catch (err) {
    res.status(502).json({ ok: false, error: 'Overpass harvest failed: ' + err.message });
  }
});

app.post('/api/discover/url', async (req, res) => {
  const { url, niche, location, contactPerson } = req.body;
  if (!url) return res.status(400).json({ ok: false, error: 'URL is required' });

  try {
    const newLead = await discovery.processSingleUrl(url, { niche, location, contactPerson });
    res.json({ ok: true, lead: newLead });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post('/api/discover/niche', async (req, res) => {
  const { niche, location, limit, contactFilter = 'any' } = req.body;
  if (!niche || !location) return res.status(400).json({ ok: false, error: 'Niche and Location are required' });

  try {
    const candidates = await discovery.searchNicheLeads(niche, location, (limit || 15) * 2);
    const createdLeads = [];

    // Process concurrently in parallel batches until target limit is reached
    const batchSize = 4;
    for (let i = 0; i < candidates.length; i += batchSize) {
      if (createdLeads.length >= (limit || 15)) break;

      const batch = candidates.slice(i, i + batchSize);
      const results = await Promise.all(
        batch.map(c =>
          discovery.processSingleUrl(c.url, {
            companyName: c.title,
            niche: c.niche,
            location: c.location,
            notes: c.snippet
          }, contactFilter).catch(err2 => {
            console.warn('Candidate skipped:', c.url, err2.message);
            return null;
          })
        )
      );
      results.filter(Boolean).forEach(l => {
        if (createdLeads.length < (limit || 15)) createdLeads.push(l);
      });
    }

    res.json({ ok: true, createdCount: createdLeads.length, leads: createdLeads });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post('/api/discover/csv', (req, res) => {
  const { csvContent } = req.body;
  if (!csvContent) return res.status(400).json({ ok: false, error: 'CSV content required' });

  try {
    const parsed = discovery.parseCsvLeads(csvContent);
    const added = [];
    for (const item of parsed) {
      const created = db.createLead({
        ...item,
        status: 'Review Needed',
        leadScore: 60,
        leadTier: 'WARM'
      });
      added.push(created);
    }
    res.json({ ok: true, count: added.length, leads: added });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// --- AUTOPILOT RUNNER ---
app.post('/api/autopilot/run', async (req, res) => {
  try {
    const result = await autopilot.runManualBatch(req.body?.limit || 25);
    res.json({ ok: true, processedCount: result.processedCount, totalPending: result.totalPending });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// --- EXPORT, BACKUP & SETTINGS ---
app.get('/api/export', (req, res) => {
  const csv = db.exportCSV();
  res.setHeader('Content-Type', 'text/csv');
  res.setHeader('Content-Disposition', 'attachment; filename="BeSpokeHQ_Leads_Export.csv"');
  res.send(csv);
});

app.get('/api/backup/json', (req, res) => {
  const backup = db.exportJSON();
  res.setHeader('Content-Type', 'application/json');
  const dateStr = new Date().toISOString().split('T')[0];
  res.setHeader('Content-Disposition', `attachment; filename="BeSpokeHQ_Leads_Backup_${dateStr}.json"`);
  res.send(JSON.stringify(backup, null, 2));
});

app.post('/api/backup/restore', (req, res) => {
  const { backupData, mode } = req.body;
  if (!backupData) return res.status(400).json({ ok: false, error: 'Backup JSON data is required' });

  try {
    const parsed = typeof backupData === 'string' ? JSON.parse(backupData) : backupData;
    const result = db.importJSON(parsed, mode || 'merge');
    res.json({ ok: true, result, stats: db.getStats() });
  } catch (err) {
    res.status(400).json({ ok: false, error: 'Failed to restore JSON: ' + err.message });
  }
});

// Secrets (SMTP pass, AI keys, ingest secret) are masked in EVERY response —
// the UI shows "saved — leave blank to keep" / "managed by .env" instead.
function maskSettings(s) {
  const safe = JSON.parse(JSON.stringify(s));
  safe.smtp = safe.smtp || {};
  safe.smtp.pass = '';
  safe.smtp.passSource = process.env.SMTP_PASS ? 'env' : (s.smtp && s.smtp.pass ? 'saved' : '');
  safe.ingestSecret = '';
  safe.ingestSecretSource = process.env.INGEST_SECRET ? 'env' : (s.ingestSecret ? 'saved' : '');
  safe.aiKeys = safe.aiKeys || {};
  safe.aiKeys.groqSource = process.env.GROQ_API_KEY ? 'env' : (s.aiKeys && s.aiKeys.groq ? 'saved' : '');
  safe.aiKeys.claudeSource = process.env.ANTHROPIC_API_KEY ? 'env' : (s.aiKeys && s.aiKeys.claude ? 'saved' : '');
  if (safe.aiKeys) { delete safe.aiKeys.groq; delete safe.aiKeys.claude; }
  // effective (env-wins) NON-secret summary for the console's read-only connections board
  safe.eff = {
    smtpConfigured: Boolean(process.env.SMTP_PASS || (s.smtp && s.smtp.pass)),
    smtpHost: process.env.SMTP_HOST || (s.smtp && s.smtp.host) || '',
    smtpUser: process.env.SMTP_USER || (s.smtp && s.smtp.user) || '',
    groqConfigured: Boolean(process.env.GROQ_API_KEY || (s.aiKeys && s.aiKeys.groq)),
    claudeConfigured: Boolean(process.env.ANTHROPIC_API_KEY || (s.aiKeys && s.aiKeys.claude)),
    lmUrl: process.env.LM_STUDIO_URL || s.lmStudioUrl || '',
    provider: process.env.AI_PROVIDER || s.aiProvider || 'auto',
    ingestUrl: process.env.INGEST_URL || s.ingestUrl || '',
    ingestConfigured: Boolean(process.env.INGEST_SECRET || s.ingestSecret)
  };
  return safe;
}

app.get('/api/settings', (req, res) => {
  res.json({ ok: true, settings: maskSettings(db.getSettings()) });
});

app.post('/api/settings', (req, res) => {
  const b = req.body || {};
  // blank/absent secret = "keep what's saved" — saving settings can never wipe a key
  if (b.smtp) { delete b.smtp.passSource; if (!b.smtp.pass) delete b.smtp.pass; }
  if (b.aiKeys) { delete b.aiKeys.groqSource; delete b.aiKeys.claudeSource;
    if (!b.aiKeys.groq) delete b.aiKeys.groq;
    if (!b.aiKeys.claude) delete b.aiKeys.claude; }
  delete b.ingestSecretSource;
  if (!b.ingestSecret) delete b.ingestSecret;
  res.json({ ok: true, settings: maskSettings(db.updateSettings(b)) });
});

app.post('/api/settings/test-email', async (req, res) => {
  const { toEmail, smtp } = req.body || {};
  if (!toEmail) return res.status(400).json({ ok: false, error: 'Recipient email is required for testing' });
  const stored = db.getSettings().smtp || {};
  const eff = {
    host: smtp?.host || process.env.SMTP_HOST || stored.host,
    port: smtp?.port || process.env.SMTP_PORT || stored.port,
    user: smtp?.user || process.env.SMTP_USER || stored.user,
    pass: smtp?.pass || process.env.SMTP_PASS || stored.pass,
    fromEmail: smtp?.fromEmail || process.env.SMTP_FROM || stored.fromEmail,
  };
  try {
    const result = await emailer.sendTestEmail(toEmail, eff);
    res.json({ ok: true, result });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.get('/api/lmstudio/models', async (req, res) => {
  const status = await lmStudio.checkConnection();
  res.json({ ok: true, ...status });
});

app.get('/api/autopilot/status', (req, res) => {
  res.json({ ok: true, ...autopilot.getStatus() });
});

(async () => {
  try {
    await db.init();          // JSON locally · TiDB Cloud when TIDB_URL is set
    await auth.seedAdmins();  // seeds ADMIN_EMAILS on first boot (empty users)
  } catch (err) {
    console.error('[boot] storage init failed:', err.message);
    process.exit(1);
  }
  app.listen(PORT, HOST, () => {
    console.log('====================================================');
    console.log(`🚀 BeSpokeHQ Lead Engine v3 on http://${HOST}:${PORT} ${HOST === '127.0.0.1' ? '(loopback only)' : '(cloud — auth gated)'}`);
    console.log(`🗄 storage: ${db.storageMode} · 🤖 AI: ${db.getSettings().aiProvider || 'auto'}`);
    console.log('====================================================');
    autopilot.start();
    bridge.start();
  });
})();

for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, () => { db.flushAll().catch(() => {}).then(() => process.exit(0)); });
}
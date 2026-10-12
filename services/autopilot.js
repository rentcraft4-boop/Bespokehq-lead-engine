const fs = require('fs');
const path = require('path');
const db = require('./db');
const auditor = require('./auditor');
const lmStudio = require('./lmStudio');
const discovery = require('./discovery');
const overpass = require('./overpass');
const emailer = require('./emailer');

const DATA_DIR = path.join(__dirname, '..', 'data');
const CONTACTED_DOMAINS_FILE = path.join(DATA_DIR, 'contacted_domains.json');

// Persistent contacted domains store to guarantee 0 duplicates forever
function getContactedDomains() {
  return db.getContactedDomains();
}

function saveContactedDomain(domain) {
  return db.saveContactedDomain(domain);
}

/* R31 expansion — this used to be a hand-written list of 61 fixed (niche, city)
 * pairs. Every pair saturated within hours of each sweep (dedupe against banked
 * leads + the contacted ledger), which is where the "no leads today" days came
 * from. Now a curated niche list crosses a much wider city list: 30 niches x
 * ~107 cities = ~3,200 fresh combinations per full sweep (vs 61). Deterministic:
 * the same cycle index always yields the same target, so tests can lock it. */
const ROTATION_NICHES = [
  // home & trade services
  'HVAC and Air Conditioning Repair',
  'Emergency Plumbers',
  'Roofing and Siding Contractors',
  'General Contractor and Home Remodeling',
  'Electricians and Commercial Wiring',
  'Handyman and Home Repairs',
  'Painting and Decorating Services',
  'Landscaping and Hardscaping',
  'Tree Service and Removal',
  'Pool Service and Repair',
  'Pest Control Services',
  'Locksmith and Security',
  'Moving and Storage Company',
  'Commercial Cleaning Services',
  // auto
  'Auto Repair and Mechanics',
  'Auto Mechanics and MOT Garages',
  'Auto Detailing and Ceramic Coating',
  // health & beauty
  'Med Spa and Botox Clinic',
  'Cosmetic Dentistry',
  'Chiropractor and Wellness Clinic',
  'Physiotherapy Clinic',
  'Barbershop and Hair Salon',
  // professional
  'Personal Injury Attorney',
  'CPAs and Tax Accounting',
  'Real Estate Agents and Realtors',
  'Veterinary Hospital and Pet Clinic',
  // hospitality
  'Independent Coffee Roaster and Cafe',
  // UK & AU phrasing
  'Plumbers and Heating Engineers',
  'Estate and Letting Agents',
  'Plumber and Gas Fitter',
];

const ROTATION_CITIES = [
  // --- United States ---
  'Miami, FL', 'Los Angeles, CA', 'Dallas, TX', 'Houston, TX', 'New York, NY',
  'Chicago, IL', 'Austin, TX', 'Phoenix, AZ', 'Atlanta, GA', 'San Diego, CA',
  'Seattle, WA', 'Denver, CO', 'Las Vegas, NV', 'Boston, MA', 'Orlando, FL',
  'Tampa, FL', 'San Antonio, TX', 'Philadelphia, PA', 'Charlotte, NC', 'Nashville, TN',
  'San Francisco, CA', 'Columbus, OH', 'Indianapolis, IN', 'Portland, OR', 'Minneapolis, MN',
  'Detroit, MI', 'St. Louis, MO', 'Baltimore, MD', 'Milwaukee, WI', 'Kansas City, MO',
  'Raleigh, NC', 'Richmond, VA', 'Jacksonville, FL', 'Oklahoma City, OK', 'Tulsa, OK',
  'Memphis, TN', 'Louisville, KY', 'Salt Lake City, UT', 'Boise, ID', 'Albuquerque, NM',
  'Tucson, AZ', 'Fresno, CA', 'Sacramento, CA', 'San Jose, CA', 'Oakland, CA',
  'Mesa, AZ', 'Colorado Springs, CO', 'Omaha, NE', 'Wichita, KS', 'New Orleans, LA',
  'Birmingham, AL', 'Pittsburgh, PA', 'Cincinnati, OH', 'Cleveland, OH', 'Hartford, CT',
  'Providence, RI', 'Newark, NJ', 'Virginia Beach, VA', 'Portland, ME', 'Madison, WI',
  // --- United Kingdom ---
  'London', 'Manchester', 'Birmingham', 'Leeds', 'Glasgow',
  'Liverpool', 'Bristol', 'Sheffield', 'Edinburgh', 'Newcastle upon Tyne',
  'Nottingham', 'Leicester', 'Coventry', 'Brighton', 'Southampton',
  'Cardiff', 'Swansea', 'Belfast', 'Portsmouth', 'Plymouth',
  'Norwich', 'York', 'Oxford', 'Cambridge',
  // --- Canada ---
  'Toronto, ON', 'Vancouver, BC', 'Calgary, AB', 'Montreal, QC', 'Ottawa, ON',
  'Edmonton, AB', 'Winnipeg, MB', 'Victoria, BC', 'Halifax, NS', 'Quebec City, QC',
  'Hamilton, ON', 'London, ON', 'Saskatoon, SK', 'Regina, SK',
  // --- Australia ---
  'Sydney, Australia', 'Melbourne, Australia', 'Brisbane, Australia', 'Perth, Australia',
  'Adelaide, Australia', 'Gold Coast, Australia', 'Canberra, Australia', 'Hobart, Australia',
  'Darwin, Australia',
];

/* Every niche crosses every city exactly once. The +i*11 offset staggers each
 * niche's city order so consecutive niches start in different regions. */
const EXPANDED_TARGET_ROTATION = [];
for (let i = 0; i < ROTATION_NICHES.length; i++) {
  for (let j = 0; j < ROTATION_CITIES.length; j++) {
    EXPANDED_TARGET_ROTATION.push({
      niche: ROTATION_NICHES[i],
      location: ROTATION_CITIES[(j + i * 11) % ROTATION_CITIES.length],
    });
  }
}

/* R31: OSM cycles run every OSM_EVERY-th cycle (default 2 — was every 3rd). */
const OSM_EVERY = Math.max(1, Number(process.env.OSM_EVERY) || 2);

class AutopilotService {
  constructor() {
    this.intervalId = null;
    this.isRunning = false;
    this.targetIndex = 0;
    this.lastRunTime = null;
    this.lastTarget = null;
    this.currentAction = 'Idle';
    this.stats = {
      autoScrapedCount: 0,
      autoAuditedCount: 0,
      autoOutreachedCount: 0
    };
  }

  start() {
    if (this.intervalId) return;
    console.log('⚡ Autonomous Global Lead Hunter & Auto-Outreach Engine Started (US, UK, Canada, Australia)');

    // Runs a continuous hunt cycle every 75 seconds when Autopilot is enabled
    this.intervalId = setInterval(() => {
      this.runHunterCycle().catch(e => console.warn('Autopilot cycle warning:', e.message));
    }, 75000);

    // Initial run in 4 seconds
    setTimeout(() => {
      this.runHunterCycle().catch(e => console.warn('Initial autopilot cycle warning:', e.message));
    }, 4000);
  }

  stop() {
    if (this.intervalId) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }
  }

  getStatus() {
    const settings = db.getSettings();
    const contactedSet = getContactedDomains();
    return {
      enabled: !!settings.autopilotEnabled,
      isRunning: this.isRunning,
      currentAction: this.currentAction,
      lastRunTime: this.lastRunTime,
      lastTarget: this.lastTarget,
      totalKnownDomains: contactedSet.size,
      stats: this.stats,
      nextTarget: EXPANDED_TARGET_ROTATION[this.targetIndex % EXPANDED_TARGET_ROTATION.length]
    };
  }

  async runHunterCycle() {
    const settings = db.getSettings();
    if (!settings.autopilotEnabled || this.isRunning) return;

    this.isRunning = true;
    this.lastRunTime = new Date().toISOString();

    try {
      // 1. Pick target from rotation
      const target = EXPANDED_TARGET_ROTATION[this.targetIndex % EXPANDED_TARGET_ROTATION.length];
      this.targetIndex++;
      this.lastTarget = `${target.niche} in ${target.location}`;
      this.currentAction = `Hunting fresh live websites for ${this.lastTarget}...`;
      console.log(`⚡ [Autopilot] ${this.currentAction}`);

      // 2. Discover — R30: every 3rd cycle hunts OpenStreetMap instead of search
      // engines. OSM also finds businesses with NO website (created phone-first;
      // they have no email, so the quality gate will never auto-email them).
      this.cycleCount = (this.cycleCount || 0) + 1;
      let candidates;
      if (this.cycleCount % OSM_EVERY === 0) {
        try {
          this.currentAction = `Hunting OpenStreetMap listings for ${this.lastTarget}...`;
          const maps = await overpass.harvest({ niche: target.niche, location: target.location, limit: 30 });
          const noSite = overpass.createNoWebsiteLeads(maps.noWebsite, target, 5);
          if (noSite.length) console.log(`⚡ [Autopilot] OSM: +${noSite.length} no-website prospects (phone-first, never auto-emailed)`);
          candidates = maps.withWebsite.map((r) => ({ url: r.website, title: r.name, snippet: 'OpenStreetMap listing', osm: true }));
          console.log(`⚡ [Autopilot] OSM: ${candidates.length} listed businesses flow into the audit pipeline`);
        } catch (e) {
          console.warn('[Autopilot] OSM harvest failed — falling back to search engines:', e.message);
          candidates = await discovery.searchNicheLeads(target.niche, target.location, 12);
        }
        // R31: OSM returned zero (mirrors down or nothing new listed) → do not waste
        // the cycle, fall back to search engines too.
        if (!candidates.length) {
          console.log('[Autopilot] OSM: nothing new listed — falling back to search engines this cycle');
          candidates = await discovery.searchNicheLeads(target.niche, target.location, 12);
        }
      } else {
        candidates = await discovery.searchNicheLeads(target.niche, target.location, 12);
      }
      this.stats.autoScrapedCount += candidates.length;

      // 3. Deduplication Check (Against database and historical contacted domains)
      const existingLeads = db.getLeads();
      const existingUrls = new Set(existingLeads.map(l => l.website?.toLowerCase()).filter(Boolean));
      const contactedDomains = getContactedDomains();

      const freshCandidates = candidates.filter(c => {
        if (!c.url) return false;
        let hostname = '';
        try { hostname = new URL(c.url).hostname.replace(/^www\./, '').toLowerCase(); } catch (e) {}
        const inDb = existingUrls.has(c.url.toLowerCase());
        const inHistory = contactedDomains.has(hostname);
        return !inDb && !inHistory;
      });

      console.log(`⚡ [Autopilot] Found ${freshCandidates.length} brand new unseen candidates for ${target.niche} (${target.location})`);

      // 4. Parallel Audit & AI Scoring (Respects settings.autopilotContactFilter: 'any' | 'email_only' | 'phone_only')
      const minScore = settings.autopilotMinScore || 70;
      const contactFilter = settings.autopilotContactFilter || 'any';
      const autoEmailEnabled = settings.autopilotAutoEmail !== false;
      this.currentAction = `Auditing ${freshCandidates.length} sites (Filter: ${contactFilter})...`;

      // R29.6: audits run 3-at-a-time (was strictly sequential — the #1 reason a cycle
      // took minutes). Sends still go out one at a time inside each worker, and the
      // daily-cap check runs fresh before EVERY send.
      const AUDIT_POOL = Math.max(1, parseInt(process.env.AUDIT_CONCURRENCY || '', 10) || 3);
      const queue = freshCandidates.slice(0, 5);
      const sendBlocked = () => dailySentCount(db.getLeads()) >= sendCap();
      async function worker() {
        for (;;) {
          const item = queue.shift();
          if (!item) return;
          try {
            const lead = await discovery.processSingleUrl(item.url, {
              companyName: item.title,
              niche: target.niche,
              location: target.location,
              notes: item.snippet,
              source: item.osm ? 'osm' : undefined
            }, contactFilter);

            if (!lead) continue;
            this.stats.autoAuditedCount++;

            try {
              const host = new URL(lead.website).hostname.replace(/^www\./, '');
              saveContactedDomain(host);
            } catch (e) {}

            if (lead.leadScore >= minScore) {
              if (lead.email && autoEmailEnabled && lead.status !== 'Unreachable' && !sendBlocked()) {
                this.currentAction = `Auto-dispatching pitch to ${lead.companyName} (${lead.email})...`;
                console.log(`⚡ [Autopilot] Auto-emailing ${lead.companyName} (${lead.email}) [Score: ${lead.leadScore}]`);
                await emailer.sendOutreachEmail(lead.id, undefined, undefined, { auto: true });
                this.stats.autoOutreachedCount++;
              } else if (lead.phone) {
                console.log(`⚡ [Autopilot] Saved phone-ready lead: ${lead.companyName} (${lead.phone})`);
              }
            }
          } catch (err) {
            console.warn(`[Autopilot] Error processing ${item.url}:`, err.message);
          }
        }
      }
      await Promise.all(Array.from({ length: Math.min(AUDIT_POOL, queue.length) }, () => worker.call(this)));
      if (sendBlocked()) {
        this.currentAction = 'Daily send cap reached — leads queue for tomorrow (AUTO_SEND_DAILY_CAP)';
        console.log(`⚡ [Autopilot] Daily send cap (${sendCap()}) reached — auto-email paused until tomorrow`);
      }

      // Also process any pending un-contacted leads in the sheet
      await this.processPendingQueue(settings);

      // R31: work the follow-up queue — most cold-email replies arrive on touch
      // #2, not #1. Selection is the tested pickFollowUpTargets(); sends reuse
      // sendOutreachEmail so the gate, ledger, daily cap and compliance footer
      // all still apply. A lead gets at most ONE follow-up (gate: pitchHistory ≥ 2 refused).
      try { await this.processFollowUps(); } catch (e) { console.warn('[Autopilot] follow-ups:', e.message); }

      this.currentAction = `Idle (Last: ${this.lastTarget} - Emailed ${this.stats.autoOutreachedCount} leads)`;
    } catch (err) {
      console.warn('Autopilot cycle error:', err.message);
      this.currentAction = 'Cycle complete';
    } finally {
      this.isRunning = false;
    }
  }

  async processPendingQueue(settings) {
    const minScore = settings.autopilotMinScore || 70;
    const autoEmailEnabled = settings.autopilotAutoEmail !== false;
    if (!autoEmailEnabled) return;

    const leads = db.getLeads();
    const pendingLeads = leads.filter(l => (l.status === 'Review Needed' || l.status === 'Discovered') && l.status !== 'Unreachable' && l.leadTier !== 'QUARANTINED');

    for (const lead of pendingLeads.slice(0, 5)) {
      if (lead.email && lead.leadScore >= minScore && dailySentCount(db.getLeads()) < sendCap()) {
        try {
          await emailer.sendOutreachEmail(lead.id, undefined, undefined, { auto: true });
          this.stats.autoOutreachedCount++;
        } catch (e) {}
      }
    }
  }

  /* R31 — send due follow-up nudges (max AUTO_FOLLOWUPS_PER_CYCLE per cycle,
   * default 8; the shared daily send cap still applies). Follow-up copy is
   * variant-aware and lives in emailer.followUpMessage. On success the lead's
   * nextFollowUpDate moves out 14 days so the Outreach board shows it as
   * in-flight, not perpetually overdue. */
  async processFollowUps() {
    const today = new Date().toISOString().split('T')[0];
    const due = pickFollowUpTargets(db.getLeads(), today);
    if (!due.length) return 0;
    const perCycle = Math.max(1, Number(process.env.AUTO_FOLLOWUPS_PER_CYCLE) || 8);
    let sent = 0;
    for (const lead of due.slice(0, perCycle)) {
      if (dailySentCount(db.getLeads()) >= sendCap()) {
        console.log('⚡ [Autopilot] Follow-ups paused — daily send cap reached');
        break;
      }
      try {
        const { subject, body } = emailer.followUpMessage(lead);
        await emailer.sendOutreachEmail(lead.id, subject, body, { auto: true });
        db.updateLead(lead.id, { nextFollowUpDate: new Date(Date.now() + 86400000 * 14).toISOString().split('T')[0] });
        this.stats.followUpsSent = (this.stats.followUpsSent || 0) + 1;
        sent++;
      } catch (e) {
        console.warn(`[Autopilot] follow-up to ${lead.companyName || lead.id} skipped:`, e.message);
      }
    }
    if (sent) {
      console.log(`⚡ [Autopilot] Follow-ups: ${sent} nudge${sent === 1 ? '' : 's'} sent (${due.length} were due, ${this.stats.followUpsSent} all-time)`);
      db.logEvent('outreach', `Follow-up nudges sent this cycle: ${sent} (of ${due.length} due)`);
    }
    return sent;
  }

  async runManualBatch(limit = 25) {
    const settings = db.getSettings();
    const minScore = settings.autopilotMinScore || 70;
    const autoEmailEnabled = settings.autopilotAutoEmail !== false;
    const leads = db.getLeads();

    const pendingLeads = leads.filter(l => (l.status === 'Review Needed' || l.status === 'Discovered') && l.status !== 'Unreachable' && l.leadTier !== 'QUARANTINED');
    let processedCount = 0;

    for (const lead of pendingLeads.slice(0, limit)) {
      try {
        let current = lead;

        // Ensure pitch exists
        if (!current.pitches?.coldEmail?.body || !current.leadScore) {
          const aiResult = await lmStudio.scoreAndGeneratePitches(current);
          current = db.updateLead(current.id, {
            leadScore: aiResult.leadScore,
            leadTier: aiResult.leadTier,
            issuesDetected: aiResult.issuesSummary || current.issuesDetected,
            pitches: aiResult.pitches
          });
        }

        // Send outreach email if email exists, autoEmail is enabled, and score qualifies
        if (current.email && autoEmailEnabled && current.leadScore >= minScore && dailySentCount(db.getLeads()) < sendCap()) {
          await emailer.sendOutreachEmail(current.id, undefined, undefined, { auto: true });
          this.stats.autoOutreachedCount++;
          processedCount++;
        } else if (current.phone || current.email) {
          processedCount++;
        }
      } catch (err) {
        console.warn(`[Batch AI] Error processing lead ${lead.id}:`, err.message);
      }
    }

    if (processedCount === 0 && pendingLeads.length === 0) {
      await this.runHunterCycle();
      processedCount = this.stats.autoAuditedCount;
    }

    return { ok: true, processedCount, totalPending: pendingLeads.length };
  }
}

/* R31 — follow-up selection (pure, tested): a lead is due for its ONE follow-up
 * when it was pitched exactly once (pitchHistory.length === 1), has an email,
 * is still in 'Outreach Sent', and nextFollowUpDate has arrived. Anything else
 * (never pitched, already followed up, stopped, no email) is never picked. */
function pickFollowUpTargets(leads, todayStr) {
  return (leads || []).filter((l) =>
    l.status === 'Outreach Sent' &&
    Array.isArray(l.pitchHistory) && l.pitchHistory.length === 1 &&
    Boolean(l.email) &&
    Boolean(l.nextFollowUpDate) && String(l.nextFollowUpDate) <= String(todayStr)
  );
}

module.exports = new AutopilotService();

/* ── R29 send-rate protection ──
   A brand-new domain lives and dies by its sender reputation (we learned this the hard
   way: 6.8% bounce rate from batch one). AUTO_SEND_DAILY_CAP throttles AUTOmatic sends;
   your manual, hand-picked sends are never blocked. Default 30 — inside Resend's free
   100/day, with headroom for sign-in codes and admin resets. */
function sendCap() {
  const v = parseInt(process.env.AUTO_SEND_DAILY_CAP || '', 10);
  return Number.isFinite(v) && v > 0 ? v : 30;
}
function dailySentCount(leads, now = new Date()) {
  const day = now.toISOString().slice(0, 10);
  return (leads || []).reduce((n, l) => n + (Array.isArray(l.pitchHistory)
    ? l.pitchHistory.filter((e) => e && e.channel === 'email' && String(e.at || '').slice(0, 10) === day).length
    : 0), 0);
}
module.exports.sendCap = sendCap;
module.exports.dailySentCount = dailySentCount;
module.exports.pickFollowUpTargets = pickFollowUpTargets;
module.exports.ROTATION_NICHES = ROTATION_NICHES;
module.exports.ROTATION_CITIES = ROTATION_CITIES;
module.exports.OSM_EVERY = OSM_EVERY;
module.exports.ROTATION_SIZE = EXPANDED_TARGET_ROTATION.length;

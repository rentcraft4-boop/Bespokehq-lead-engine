const fs = require('fs');
const path = require('path');
const db = require('./db');
const auditor = require('./auditor');
const lmStudio = require('./lmStudio');
const discovery = require('./discovery');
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

const EXPANDED_TARGET_ROTATION = [
  // --- UNITED STATES (USA) TARGETS ---
  { niche: 'HVAC and Air Conditioning Repair', location: 'Miami, FL' },
  { niche: 'Emergency Plumbers', location: 'Los Angeles, CA' },
  { niche: 'Roofing and Siding Contractors', location: 'Dallas, TX' },
  { niche: 'Auto Repair and Mechanics', location: 'Houston, TX' },
  { niche: 'Med Spa and Botox Clinic', location: 'New York, NY' },
  { niche: 'Personal Injury Attorney', location: 'Chicago, IL' },
  { niche: 'Cosmetic Dentistry', location: 'Austin, TX' },
  { niche: 'General Contractor and Home Remodeling', location: 'Phoenix, AZ' },
  { niche: 'Electricians and Commercial Wiring', location: 'Atlanta, GA' },
  { niche: 'Landscaping and Hardscaping', location: 'San Diego, CA' },
  { niche: 'Real Estate Agents and Realtors', location: 'Seattle, WA' },
  { niche: 'Handyman and Home Repairs', location: 'Denver, CO' },
  { niche: 'Auto Detailing and Ceramic Coating', location: 'Las Vegas, NV' },
  { niche: 'Chiropractor and Wellness Clinic', location: 'Boston, MA' },
  { niche: 'Commercial Cleaning Services', location: 'Orlando, FL' },
  { niche: 'Pool Service and Repair', location: 'Tampa, FL' },
  { niche: 'Pest Control Services', location: 'San Antonio, TX' },
  { niche: 'Locksmith and Security', location: 'Philadelphia, PA' },
  { niche: 'CPAs and Tax Accounting', location: 'Charlotte, NC' },
  { niche: 'Veterinary Hospital and Pet Clinic', location: 'Nashville, TN' },
  { niche: 'Barbershop and Hair Salon', location: 'San Francisco, CA' },
  { niche: 'Tree Service and Removal', location: 'Columbus, OH' },
  { niche: 'Moving and Storage Company', location: 'Indianapolis, IN' },
  { niche: 'Independent Coffee Roaster and Cafe', location: 'Portland, OR' },

  // --- UNITED KINGDOM (UK) TARGETS ---
  { niche: 'Plumbers and Heating Engineers', location: 'London' },
  { niche: 'Auto Mechanics and MOT Garages', location: 'Manchester' },
  { niche: 'Handyman and Property Maintenance', location: 'Birmingham' },
  { niche: 'Barbershop and Hair Salon', location: 'London' },
  { niche: 'Independent Cafe and Bakery', location: 'Bristol' },
  { niche: 'Electricians and Rewiring', location: 'Leeds' },
  { niche: 'Roofing and Guttering Contractors', location: 'Birmingham' },
  { niche: 'Emergency Plumbers', location: 'Manchester' },
  { niche: 'Car Body Shop and Detailing', location: 'London' },
  { niche: 'Landscaping and Tree Surgery', location: 'Surrey' },
  { niche: 'Painting and Decorating Services', location: 'Liverpool' },
  { niche: 'Estate and Letting Agents', location: 'London' },
  { niche: 'Aesthetic and Skin Clinic', location: 'Manchester' },
  { niche: 'Architects and Building Designers', location: 'London' },
  { niche: 'Private Dental Practice', location: 'London' },
  { niche: 'Chartered Accountants', location: 'Edinburgh' },
  { niche: 'Physiotherapy Clinic', location: 'Glasgow' },
  { niche: 'Locksmith and Security Services', location: 'Sheffield' },
  { niche: 'Kitchen and Bathroom Fitters', location: 'Newcastle' },
  { niche: 'Commercial Cleaning Services', location: 'Brighton' },

  // --- CANADA TARGETS ---
  { niche: 'HVAC and Heating Services', location: 'Toronto, ON' },
  { niche: 'Plumbing and Drain Services', location: 'Vancouver, BC' },
  { niche: 'Roofing Contractors', location: 'Calgary, AB' },
  { niche: 'Auto Repair and Service', location: 'Montreal, QC' },
  { niche: 'Dental Clinic and Orthodontics', location: 'Ottawa, ON' },
  { niche: 'Aesthetic Medical Spa', location: 'Edmonton, AB' },
  { niche: 'General Contractor and Renovations', location: 'Winnipeg, MB' },
  { niche: 'Electricians and Electrical Contractor', location: 'Victoria, BC' },
  { niche: 'Real Estate Brokerage', location: 'Halifax, NS' },
  { niche: 'Landscaping and Snow Removal', location: 'Calgary, AB' },

  // --- AUSTRALIA & ENGLISH METROS ---
  { niche: 'Plumber and Gas Fitter', location: 'Sydney, Australia' },
  { niche: 'Electrician and Air Conditioning', location: 'Melbourne, Australia' },
  { niche: 'Roofing and Gutter Repairs', location: 'Brisbane, Australia' },
  { niche: 'Auto Mechanic and Service', location: 'Perth, Australia' },
  { niche: 'Physiotherapy and Dental Clinic', location: 'Dublin, Ireland' }
];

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

      // 2. Discover live websites across search engines
      const candidates = await discovery.searchNicheLeads(target.niche, target.location, 12);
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
              notes: item.snippet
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

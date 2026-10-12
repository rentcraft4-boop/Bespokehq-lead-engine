const fs = require('fs');
const path = require('path');
const { v4: uuidv4 } = require('uuid');
// Bridge hooks: every mutation marks the row dirty (or tombstoned) so the site-sync
// bridge can push it. bridge.js requires db.js lazily inside its own functions, so
// this pairing stays cycle-free.
let __bridge = null;
function bridge() {
  if (!__bridge) __bridge = require('./bridge');
  return __bridge;
}

const DATA_DIR = path.join(__dirname, '..', 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });
const DB_FILE = path.join(DATA_DIR, 'leads.json');
const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');
const ACTIVITY_FILE = path.join(DATA_DIR, 'activity.json');

// ── storage backend: local JSON files (default) or TiDB Cloud when TIDB_URL is set ──
const __TIDB_URL = (process.env.TIDB_URL || '').trim();
const __tidb = __TIDB_URL ? require('./tidb-store') : null;
const __storageMode = __tidb ? 'tidb' : 'json';
const __cache = { leads: null, settings: null, activity: null, contacted: null, users: null };
const USERS_FILE = path.join(DATA_DIR, 'users.json');
const CONTACTED_FILE = path.join(DATA_DIR, 'contacted_domains.json');

function atomicWrite(file, value) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

async function init() {
  if (__tidb) {
    await __tidb.init();
    console.log('[db] storage: TiDB Cloud (durable across restarts)');
  } else {
    console.log('[db] storage: local JSON files');
  }
  readDb(); readSettings(); readActivity(); readUsers(); readContacted();
}
function flushAll() { return __tidb ? __tidb.flushAll() : Promise.resolve(); }


// Ensure data directory exists
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

// Default settings
const DEFAULT_SETTINGS = {
  lmStudioUrl: 'http://127.0.0.1:1234/v1',
  selectedModel: '',
  autopilotEnabled: false,
  autopilotMinScore: 70,
  autopilotMaxDaily: 25,
  autopilotContactFilter: 'any',
  autopilotAutoEmail: true,
  autopilotPreferredChannel: 'Email',
  senderName: 'Evan',
  senderEmail: '',
  senderAgency: 'BeSpokeHQ',
  agencyUrl: 'https://bespoke-hq.com',
  lmTimeoutMs: 60000,
  ingestUrl: '',
  ingestSecret: '',
  bridgeIntervalMs: 60000,
  // AI providers: 'auto' = Groq → Claude → LM Studio (rule engine always the floor).
  aiProvider: 'auto',
  aiKeys: { groq: '', claude: '' },
  aiModels: { groq: '', claude: '' },
  agencyPitchPoints: [
    '2-Day Hand-Coded Premium Turnaround (No templates)',
    'Zero WordPress/Wix bloat for instant loading & higher SEO ranking',
    'High-conversion custom UI/UX engineering',
    'Optional £100/mo on-call CTO priority support retainer'
  ],
  smtp: {
    host: '',
    port: 587,
    secure: false,
    user: '',
    pass: '',
    fromEmail: ''
  }
};

function readDb() {
  if (__tidb) return __tidb.data.leads;
  if (__cache.leads) return __cache.leads;
  try {
    if (!fs.existsSync(DB_FILE)) { writeDb([]); return __cache.leads || []; }
    const parsed = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
    __cache.leads = Array.isArray(parsed) ? parsed : [];
  } catch (err) {
    console.error('Error reading leads:', err);
    __cache.leads = [];
  }
  return __cache.leads;

}


function writeDb(leads) {
  if (__tidb) { __tidb.data.leads = leads; __tidb.scheduleFlush('leads'); return true; }
  __cache.leads = leads;
  try {
    atomicWrite(DB_FILE, leads);
    return true;
  } catch (err) {
    console.error('Error writing leads:', err);
    return false;
  }

}


function readSettings() {
  if (__tidb) {
    if (!__tidb.data.settings) __tidb.data.settings = migrateSettings({ ...DEFAULT_SETTINGS });
    return __tidb.data.settings;
  }
  if (__cache.settings) return __cache.settings;
  try {
    if (!fs.existsSync(SETTINGS_FILE)) { writeSettings(DEFAULT_SETTINGS); return __cache.settings; }
    const parsed = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'));
    __cache.settings = migrateSettings({ ...DEFAULT_SETTINGS, ...parsed });
  } catch (err) {
    console.error('Error reading settings:', err);
    __cache.settings = migrateSettings({ ...DEFAULT_SETTINGS });
  }
  return __cache.settings;
}

// One-time migration: old SHIFT-era settings (from the original generator) are re-pointed at
// BeSpokeHQ on read, so users who copy their old data/ folder over get a clean rebrand for free.
/* ── activity log (console "Logs" feed) — newest first, capped, atomic ── */
function readActivity() {
  if (__tidb) return __tidb.data.activity;
  if (__cache.activity) return __cache.activity;
  try {
    if (!fs.existsSync(ACTIVITY_FILE)) { __cache.activity = []; return __cache.activity; }
    const parsed = JSON.parse(fs.readFileSync(ACTIVITY_FILE, 'utf8'));
    __cache.activity = Array.isArray(parsed) ? parsed : [];
  } catch (err) {
    console.error('Error reading activity:', err);
    __cache.activity = [];
  }
  return __cache.activity;
}


function logEvent(type, text) {
  const list = readActivity();
  list.unshift({ t: new Date().toISOString(), type, text });
  if (list.length > 400) list.length = 400;
  if (__tidb) { __tidb.scheduleFlush('activity'); return; }
  try { atomicWrite(ACTIVITY_FILE, list); } catch (err) { console.error('Error writing activity:', err); }

}


function migrateSettings(s) {
  s.aiKeys = Object.assign({ groq: '', claude: '' }, s.aiKeys || {});
  s.aiModels = Object.assign({ groq: '', claude: '' }, s.aiModels || {});
  if (/rinarto/i.test(s.senderName || '')) s.senderName = DEFAULT_SETTINGS.senderName;
  if (/shifthq/i.test(s.senderEmail || '')) s.senderEmail = '';
  if (/shifthq/i.test(s.agencyUrl || '')) s.agencyUrl = DEFAULT_SETTINGS.agencyUrl;
  if (/^SHIFT$/i.test(s.senderAgency || '')) s.senderAgency = DEFAULT_SETTINGS.senderAgency;
  if (s.smtp && /shifthq/i.test(s.smtp.fromEmail || '')) s.smtp.fromEmail = '';
  if (!s.lmTimeoutMs) s.lmTimeoutMs = DEFAULT_SETTINGS.lmTimeoutMs;
  return s;
}

function writeSettings(settings) {
  if (__tidb) { __tidb.data.settings = settings; __tidb.scheduleFlush('settings'); return true; }
  __cache.settings = settings;
  try {
    atomicWrite(SETTINGS_FILE, settings);
    return true;
  } catch (err) {
    console.error('Error writing settings:', err);
    return false;
  }


}


function readUsers() {
  if (__tidb) return __tidb.data.users;
  if (__cache.users) return __cache.users;
  try {
    if (!fs.existsSync(USERS_FILE)) { __cache.users = []; return __cache.users; }
    const parsed = JSON.parse(fs.readFileSync(USERS_FILE, 'utf8'));
    __cache.users = Array.isArray(parsed) ? parsed : [];
  } catch (err) {
    console.error('Error reading users:', err);
    __cache.users = [];
  }
  return __cache.users;
}

function writeUsers(users) {
  if (__tidb) { __tidb.data.users = users; __tidb.scheduleFlush('users'); return true; }
  __cache.users = users;
  try { atomicWrite(USERS_FILE, users); return true; } catch (err) { console.error('Error writing users:', err); return false; }
}

function readContacted() {
  if (__tidb) return __tidb.data.contacted;
  if (__cache.contacted) return __cache.contacted;
  try {
    if (!fs.existsSync(CONTACTED_FILE)) { __cache.contacted = []; return __cache.contacted; }
    const parsed = JSON.parse(fs.readFileSync(CONTACTED_FILE, 'utf8'));
    __cache.contacted = (Array.isArray(parsed) ? parsed : [])
      .map((x) => (typeof x === 'string' ? { domain: x, addedAt: null } : x));
  } catch (err) {
    console.error('Error reading contacted domains:', err);
    __cache.contacted = [];
  }
  return __cache.contacted;
}

function getContactedDomains() { return new Set(readContacted().map((x) => x.domain)); }

function saveContactedDomain(domain) {
  const list = readContacted();
  if (list.some((x) => x.domain === domain)) return false;
  list.push({ domain, addedAt: new Date().toISOString() });
  if (__tidb) { __tidb.scheduleFlush('contacted'); return true; }
  try { atomicWrite(CONTACTED_FILE, list); return true; } catch (err) { console.error('Error writing contacted domains:', err); return false; }
}

function isDomainContacted(domain) {
  return readContacted().some((x) => x.domain === String(domain || '').toLowerCase());
}

function markDomainStopped(domain, reason = '') {
  const d = String(domain || '').toLowerCase();
  if (!d) return false;
  const list = readContacted();
  const hit = list.find((x) => x.domain === d);
  if (hit) { hit.stopped = true; hit.stoppedAt = new Date().toISOString(); if (reason) hit.reason = reason; }
  else list.push({ domain: d, stopped: true, stoppedAt: new Date().toISOString(), reason });
  if (__tidb) { __tidb.scheduleFlush('contacted'); return true; }
  try { atomicWrite(CONTACTED_FILE, list); return true; } catch (err) { console.error('Error writing contacted domains:', err); return false; }
}

function isDomainStopped(domain) {
  return readContacted().some((x) => x.domain === String(domain || '').toLowerCase() && x.stopped);
}

function reload() {
  return (async () => {
    await flushAll(); // never lose the last few seconds of writes
    if (__tidb) {
      await __tidb.loadAll();
    } else {
      __cache.leads = null; __cache.settings = null; __cache.activity = null; __cache.users = null; __cache.contacted = null;
    }
    readDb(); readSettings(); readActivity(); readUsers(); readContacted();
    return { leads: readDb().length, storage: __storageMode };
  })();
}

module.exports = {
  init,
  flushAll,
  reload,
  storageMode: __storageMode,
  logEvent,
  getActivity: (limit = 80) => readActivity().slice(0, limit),
  getLeads: () => readDb(),
  getLead: (id) => readDb().find(l => l.id === id),
  createLead: (leadData) => {
    const leads = readDb();
    const newLead = {
      id: leadData.id || uuidv4(),
      recommendedPlan: leadData.recommendedPlan || '',
      planReason: leadData.planReason || '',
      pitchHistory: Array.isArray(leadData.pitchHistory) ? leadData.pitchHistory : [],
      companyName: leadData.companyName || 'Untitled Prospect',
      website: leadData.website || '',
      niche: leadData.niche || 'General Business',
      location: leadData.location || '',
      contactPerson: leadData.contactPerson || '',
      email: leadData.email || '',
      phone: leadData.phone || '',
      allPhones: leadData.allPhones || (leadData.phone ? [leadData.phone] : []),
      allEmails: leadData.allEmails || (leadData.email ? [leadData.email] : []),
      linkedIn: leadData.linkedIn || '',
      instagram: leadData.instagram || '',
      redditUser: leadData.redditUser || '',
      contactFormUrl: leadData.contactFormUrl || '',
      techStack: leadData.techStack || [],
      ttfbMs: leadData.ttfbMs || 0,
      performanceScore: leadData.performanceScore || 50,
      issuesDetected: leadData.issuesDetected || [],
      leadScore: (leadData.leadScore ?? 50),
      leadTier: (leadData.leadTier || 'WARM'),
      scoreReasons: Array.isArray(leadData.scoreReasons) ? leadData.scoreReasons : [],
      outreachVariant: leadData.outreachVariant || '',
      source: leadData.source || '',
      lat: (typeof leadData.lat === 'number' && isFinite(leadData.lat)) ? leadData.lat : null,
      lon: (typeof leadData.lon === 'number' && isFinite(leadData.lon)) ? leadData.lon : null,
      status: leadData.status || 'Review Needed',
      channelUsed: leadData.channelUsed || 'Email',
      lastContactDate: leadData.lastContactDate || null,
      nextFollowUpDate: leadData.nextFollowUpDate || '',
      notes: leadData.notes || '',
      pitches: leadData.pitches || {
        coldEmail: { subject: '', body: '' },
        contactForm: '',
        linkedIn: '',
        redditDm: '',
        nextDoorDm: ''
      },
      createdAt: leadData.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
    leads.unshift(newLead);
    writeDb(leads);
    bridge().markDirty(newLead.id);
    logEvent('lead', `New lead: ${newLead.companyName || 'Unnamed'}${newLead.niche ? ' · ' + newLead.niche : ''}`);
    return newLead;
  },
  updateLead: (id, updates) => {
    const leads = readDb();
    const index = leads.findIndex(l => l.id === id);
    if (index === -1) return null;
    leads[index] = {
      ...leads[index],
      ...updates,
      updatedAt: new Date().toISOString()
    };
    writeDb(leads);
    bridge().markDirty(leads[index].id);
    return leads[index];
  },
  deleteLead: (id) => {
    const leads = readDb();
    const filtered = leads.filter(l => l.id !== id);
    if (filtered.length !== leads.length) {
      const snap = leads.find(l => l.id === id) || {};
      bridge().markDeleted(id, { deletedAt: new Date().toISOString(), companyName: snap.companyName, website: snap.website });
      logEvent('deleted', `Deleted lead: ${snap.companyName || id.slice(0, 8)}`);
      writeDb(filtered);
      return true;
    }
    return false;
  },
  clearAllLeads: () => {
    // Tombstone everything first so the site deletes its copies too.
    const all = readDb();
    const nowIso = new Date().toISOString();
    for (const l of all) bridge().markDeleted(l.id, { deletedAt: nowIso, companyName: l.companyName, website: l.website });
    logEvent('deleted', `Wiped ALL leads (${all.length})`);
    writeDb([]);
    return true;
  },
  getStats: () => {
    const leads = readDb();
    const stats = {
      total: leads.length,
      hot: leads.filter(l => l.leadTier === 'HOT' || l.leadScore >= 80).length,
      warm: leads.filter(l => l.leadTier === 'WARM' || (l.leadScore >= 50 && l.leadScore < 80)).length,
      cold: leads.filter(l => l.leadTier === 'COLD' || l.leadScore < 50).length,
      reviewNeeded: leads.filter(l => l.status === 'Review Needed' || l.status === 'Discovered').length,
      outreachSent: leads.filter(l => l.status === 'Outreach Sent').length,
      replied: leads.filter(l => l.status === 'Replied / Warm' || l.status === 'Meeting Booked').length,
      won: leads.filter(l => l.status === 'Won / Closed').length,
      archived: leads.filter(l => l.status === 'Not Interested / Lost' || l.status === 'Archived').length
    };
    return stats;
  },
  getSettings: () => readSettings(),
  readUsers,
  writeUsers,
  getContactedDomains,
  saveContactedDomain,
  isDomainContacted,
  markDomainStopped,
  isDomainStopped,
  updateSettings: (newSettings) => {
    const current = readSettings();
    const merged = {
      ...current,
      ...newSettings,
      smtp: {
        ...(current.smtp || {}),
        ...(newSettings.smtp || {})
      },
      // deep-merge secret maps — a partial save must never erase stored keys
      aiKeys: {
        ...(current.aiKeys || {}),
        ...(newSettings.aiKeys || {})
      },
      aiModels: {
        ...(current.aiModels || {}),
        ...(newSettings.aiModels || {})
      }
    };
    writeSettings(merged);
    return merged;
  },
  exportJSON: () => {
    const leads = readDb();
    const settings = readSettings();
    return {
      appName: 'BeSpokeHQ Lead Engine',
      version: '1.0',
      exportedAt: new Date().toISOString(),
      leadCount: leads.length,
      leads,
      settings: {
        autopilotMinScore: settings.autopilotMinScore,
        senderName: settings.senderName,
        senderEmail: settings.senderEmail,
        autopilotAutoEmail: settings.autopilotAutoEmail
      },
      contacted_domains: readContacted(),
      activity: readActivity(),
      users: readUsers()
    };
  },
  importJSON: (data, mode = 'merge') => {
    let importedLeads = [];
    if (Array.isArray(data)) {
      importedLeads = data;
    } else if (data && Array.isArray(data.leads)) {
      importedLeads = data.leads;
    } else {
      throw new Error('Invalid JSON backup format: missing leads array');
    }

    if (mode === 'replace') {
      writeDb(importedLeads);
      return { total: importedLeads.length, imported: importedLeads.length };
    }

    // Merge by website or ID
    const currentLeads = readDb();
    const existingIds = new Set(currentLeads.map(l => l.id));
    const existingUrls = new Set(currentLeads.map(l => l.website?.toLowerCase()).filter(Boolean));

    let addedCount = 0;
    for (const lead of importedLeads) {
      const url = lead.website?.toLowerCase();
      if (!existingIds.has(lead.id) && (!url || !existingUrls.has(url))) {
        currentLeads.unshift({
          ...lead,
          id: lead.id || uuidv4(),
          updatedAt: new Date().toISOString()
        });
        addedCount++;
      }
    }

    writeDb(currentLeads);
    return { total: currentLeads.length, added: addedCount };
  },
  exportCSV: () => {
    const leads = readDb();
    const headers = [
      'ID',
      'Company Name',
      'Website',
      'Niche',
      'Location',
      'Contact Person',
      'Email',
      'Phone',
      'LinkedIn',
      'Instagram',
      'Reddit',
      'Lead Score',
      'Lead Tier',
      'Status',
      'Channel Used',
      'Last Contact Date',
      'Next Follow Up Date',
      'Detected Tech Stack',
      'Speed TTFB (ms)',
      'Issues Detected',
      'Email Pitch Subject',
      'Notes'
    ];

    const rows = leads.map(l => [
      `"${l.id}"`,
      `"${(l.companyName || '').replace(/"/g, '""')}"`,
      `"${(l.website || '').replace(/"/g, '""')}"`,
      `"${(l.niche || '').replace(/"/g, '""')}"`,
      `"${(l.location || '').replace(/"/g, '""')}"`,
      `"${(l.contactPerson || '').replace(/"/g, '""')}"`,
      `"${(l.email || '').replace(/"/g, '""')}"`,
      `"${(l.phone || '').replace(/"/g, '""')}"`,
      `"${(l.linkedIn || '').replace(/"/g, '""')}"`,
      `"${(l.instagram || '').replace(/"/g, '""')}"`,
      `"${(l.redditUser || '').replace(/"/g, '""')}"`,
      l.leadScore || 0,
      `"${l.leadTier || 'WARM'}"`,
      `"${l.status || 'Review Needed'}"`,
      `"${l.channelUsed || 'Email'}"`,
      `"${l.lastContactDate || ''}"`,
      `"${l.nextFollowUpDate || ''}"`,
      `"${(l.techStack || []).join(', ').replace(/"/g, '""')}"`,
      l.ttfbMs || 0,
      `"${(l.issuesDetected || []).join('; ').replace(/"/g, '""')}"`,
      `"${(l.pitches?.coldEmail?.subject || '').replace(/"/g, '""')}"`,
      `"${(l.notes || '').replace(/"/g, '""')}"`
    ]);

    return [headers.join(','), ...rows.map(r => r.join(','))].join('\n');
  }
};

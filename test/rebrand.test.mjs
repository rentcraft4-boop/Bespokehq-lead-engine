/**
 * BeSpokeHQ Lead Engine — rebrand & safety test suite.
 * Run from the project root:  node test/rebrand.test.mjs
 *
 * Covers: brand grep-gate, plan matching, fallback templates, placeholder abort,
 * unreachable-site honesty, LinkedIn removal, server API smoke (boot, create,
 * score via fallback engine, CLIENT_LAUNCH outreach, cross-origin guard).
 */
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import assert from 'node:assert/strict';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(ROOT);

const require2 = createRequire(path.join(ROOT, 'package.json'));
let passed = 0, failed = 0;
function ok(name, fn) {
  try { fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (e) { failed++; console.error(`  ✗ ${name}\n    ${e.message}`); }
}
async function okAsync(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (e) { failed++; console.error(`  ✗ ${name}\n    ${e.message}`); }
}

/* ═══════════════ 1. BRAND GREP GATE ═══════════════ */
console.log('\n── 1. Brand gate: zero SHIFT-era strings ──');
const brandFiles = ['server.js', 'services/db.js', 'services/lmStudio.js', 'services/emailer.js',
  'services/auditor.js', 'services/discovery.js', 'services/autopilot.js', 'services/bridge.js',
  'public/index.html', 'public/js/app.js', 'public/js/api.js', 'public/console.html'];
for (const f of brandFiles) {
  const s = fs.readFileSync(path.join(ROOT, f), 'utf8');
  ok(`no rinarto/shifthq in ${f}`, () => {
    // lines that are the settings MIGRATION DETECTION REGEXES are allowed (they exist to
    // find and replace old-era values on read); any other occurrence fails the gate.
    const cleaned = s.split('\n').filter(l => !/\/(rinarto|shifthq)\/i/.test(l)).join('\n');
    const m = cleaned.match(/rinarto|shifthq/gi);
    assert(!m, `found: ${m && m.join(',')}`);
  });
}

/* ═══════════════ 2. UNIT: plan matching, scoring, templates ═══════════════ */
console.log('\n── 2. Plan matching + fallback engine ──');
const lm = require2('./services/lmStudio.js');

const plumber = { // classic Offer #1 lead
  companyName: 'Smith Plumbing', niche: 'Plumber', location: 'Leeds',
  contactPerson: 'John Smith', techStack: ['WordPress', 'Divi'], ttfbMs: 3100,
  performanceScore: 40, email: 'john@smithplumbing.com', issuesDetected: ['Slow TTFB'],
};
const healthyCafe = { // fast site + instagram + social niche → Offer #2
  companyName: 'Brew & Bean', niche: 'Cafe', location: 'Manchester',
  contactPerson: 'Alice Brown', techStack: ['Custom'], ttfbMs: 640,
  performanceScore: 82, email: 'hi@brewandbean.com', instagram: 'https://instagram.com/brewandbean',
};
const hotelGroup = { // scaling signals → Offer #3
  companyName: 'Grand Hotels Group', niche: 'Hospitality', location: 'Chicago',
  contactPerson: 'Maria Lopez', techStack: ['React'], ttfbMs: 900, performanceScore: 75,
  email: 'maria@grandhotelsgroup.com',
};

ok('plumber → plan1 (website & care)', () => {
  const m = lm.matchPlan(plumber);
  assert.equal(m.plan, 'plan1');
});
ok('healthy cafe w/ instagram → plan2 (social engine)', () => {
  const m = lm.matchPlan(healthyCafe);
  assert.equal(m.plan, 'plan2');
});
ok('hotel group → plan3 (creative suite)', () => {
  const m = lm.matchPlan(hotelGroup);
  assert.equal(m.plan, 'plan3');
});
ok('no-repitch guard: pitched plan1 → rotates to plan2', () => {
  const m = lm.matchPlan({ ...plumber, pitchHistory: [{ plan: 'plan1', channel: 'email', at: 'x' }] });
  assert.equal(m.plan, 'plan2');
});
ok('ruleScore: bloaty slow plumber scores HOT-range', () => {
  const s = lm.ruleScore(plumber, 'plan1');
  assert.equal(s, 100 - 4, `got ${s}`); // 70+15+10+5 = 100 → cap 96
});
ok('R28 scoreReasons: display math never diverges from ruleScore', () => {
  const a = lm.ruleScoreReasons(plumber, 'plan1');
  assert.equal(a.score, lm.ruleScore(plumber, 'plan1'), 'reasons score must equal real score');
  assert(Array.isArray(a.reasons) && a.reasons.length > 0 && a.reasons.every((r) => typeof r === 'string'));
  const b = lm.ruleScoreReasons({ ...hotelGroup, email: '' }, 'plan3');
  assert.equal(b.score, lm.ruleScore({ ...hotelGroup, email: '' }, 'plan3'));
});

ok('plan3 score respects no-email penalty', () => {
  const s = lm.ruleScore({ ...hotelGroup, email: '' }, 'plan3');
  assert.equal(s, 60, `got ${s}`);
});

const fb1 = lm.generateSmartFallback(plumber);
ok('fallback plan1 email: BeSpokeHQ offer, Evan sign-off, real numbers', () => {
  const b = fb1.pitches.coldEmail.body;
  assert(b.includes('$1,000 build + $200/month care plan'), 'missing plan1 pricing');
  assert(b.includes('3.1s'), 'missing measured TTFB');
  assert(b.includes('WordPress'), 'missing stack mention');
  assert(b.includes('Founder, BeSpokeHQ · bespoke-hq.com'), 'missing sign-off');
  assert(!/shifthq|rinarto/i.test(b), 'SHIFT residue!');
});
ok('fallback plan2 email: engine pricing + shoots + 90-day CTA', () => {
  const b = lm.generateSmartFallback(healthyCafe).pitches.coldEmail.body;
  assert(b.includes('$2,500/month'), 'missing plan2 pricing');
  assert(b.includes('2 on-location shoots'), 'missing shoots');
  assert(b.includes('90-day content plan'), 'missing CTA');
});
ok('fallback plan3 email: from $5,000/month + squad framing', () => {
  const b = lm.generateSmartFallback(hotelGroup).pitches.coldEmail.body;
  assert(b.includes('$5,000/month'), 'missing plan3 pricing');
  assert(b.includes('creative department'), 'missing positioning');
});
ok('all fallback pitches: clean, plan-matched, incl. LinkedIn note', () => {
  for (const lead of [plumber, healthyCafe, hotelGroup]) {
    const r = lm.generateSmartFallback(lead);
    assert(!lm.hasUnresolvedPlaceholders(r.pitches.coldEmail.body), 'unresolved {} in email');
    assert(!lm.hasUnresolvedPlaceholders(r.pitches.contactForm), 'unresolved {} in form pitch');
    assert(r.pitches.coldEmail.body.length < 1600, 'email too long');
    assert(r.pitches.contactForm.length <= 450, 'form pitch over 450 chars');
    assert(r.pitches.linkedIn && r.pitches.linkedIn.length <= 320, 'LinkedIn note missing/overlong');
    assert(r.pitches.linkedIn.includes('Evan, BeSpokeHQ'), 'LinkedIn note unsigned');
    assert(!lm.hasUnresolvedPlaceholders(r.pitches.linkedIn), 'unresolved {} in LinkedIn note');
  }
});
ok('privacy: fallback never echoes the full contact name', () => {
  const b = fb1.pitches.coldEmail.body;
  assert(b.includes('Hi John'), 'first name greeting missing');
  assert(!b.includes('John Smith'), 'FULL name leaked into pitch');
});
// ── R29.5: LLM key pool + multi-provider chain ──
{
  const prov = require2('./services/ai-providers.js');

  ok('R29.5 pool: groq parses multi-key env; chain order = groq → gemini → ghmodels → claude → lmstudio', () => {
    const p = prov.buildProviders({}, { GROQ_API_KEY: 'k1', GROQ_API_KEY_2: 'k2', GROQ_API_KEY_3: 'k3', GROQ_API_KEYS: ' k3, k4 ' });
    assert.deepStrictEqual(p.groq.apiKeys, ['k1', 'k2', 'k3', 'k4'], 'key list wrong: ' + JSON.stringify(p.groq.apiKeys));
    assert.equal(p.groq.apiKey, 'k1');
    const one = prov.buildProviders({}, { GROQ_API_KEY: 'solo' });
    assert.deepStrictEqual(one.groq.apiKeys, ['solo']);
    const chain = prov.resolveChain({}, { GROQ_API_KEY: 'g', GEMINI_API_KEY: 'gm', GH_MODELS_TOKEN: 'gh', ANTHROPIC_API_KEY: 'an' });
    assert.deepStrictEqual(chain.map((x) => x.id), ['groq', 'gemini', 'ghmodels', 'claude', 'lmstudio'], 'chain order wrong');
    const bare = prov.resolveChain({}, {});
    assert(bare.length === 0 || bare[0].id === 'lmstudio', 'no keys → only lmstudio/rule floor');
  });

  await okAsync('R29.5 pool: 429 cools key A → key B takes over; cooled A skipped on next call', async () => {
    const httpd = await import('node:http');
    const seen = [];
    const mock = httpd.createServer((req, res) => {
      let b = '';
      req.on('data', (c) => b += c);
      req.on('end', () => {
        const key = (req.headers.authorization || '').replace('Bearer ', '');
        seen.push(key);
        if (key === 'rotkeyA') { res.statusCode = 429; res.end(JSON.stringify({ error: 'rate limit exceeded' })); return; }
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ choices: [{ message: { content: 'via-B' } }] }));
      });
    }).listen(0);
    await new Promise((r) => mock.on('listening', r));
    prov._pool.clear();
    try {
      const p = prov.buildProviders({}, { GROQ_BASE_URL: `http://127.0.0.1:${mock.address().port}`, GROQ_API_KEY: 'rotkeyA', GROQ_API_KEY_2: 'rotkeyB' }).groq;
      assert.equal(await prov.callChat(p, 'sys', 'hi'), 'via-B', 'first call should fail over to B');
      assert.equal(await prov.callChat(p, 'sys', 'hi again'), 'via-B', 'second call should go straight to B');
      assert.deepEqual(seen, ['rotkeyA', 'rotkeyB', 'rotkeyB'], 'rotation sequence wrong: ' + JSON.stringify(seen));
    } finally { mock.close(); prov._pool.clear(); }
  });

  await okAsync('R29.5 chain: dead groq → next chain slot (gemini) answers with x-goog key', async () => {
    const httpd = await import('node:http');
    let geminiKey = '', geminiModel = '';
    const gm = httpd.createServer((req, res) => {
      let b = '';
      req.on('data', (c) => b += c);
      req.on('end', () => {
        geminiKey = req.headers['x-goog-api-key'] || '';
        geminiModel = String(req.url || '');
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'gemini-receipt' }] } }] }));
      });
    }).listen(0);
    await new Promise((r) => gm.on('listening', r));
    prov._pool.clear();
    try {
      const chain = prov.resolveChain({}, {
        GROQ_BASE_URL: 'http://127.0.0.1:1', // connection refused — groq down entirely
        GROQ_API_KEY: 'deadgroq',
        GEMINI_API_KEY: 'gmkey', GEMINI_BASE_URL: `http://127.0.0.1:${gm.address().port}`,
      });
      assert.equal(chain[0].id, 'groq');
      assert.equal(chain[1].id, 'gemini');
      let groqThrew = null;
      try { await prov.callChat(chain[0], 's', 'u'); } catch (e) { groqThrew = e; }
      assert(groqThrew, 'groq against a dead port must throw (chain moves on)');
      const out = await prov.callChat(chain[1], 'sys', 'user');
      assert.equal(out, 'gemini-receipt');
      assert.equal(geminiKey, 'gmkey');
      assert(geminiModel.includes('gemini-3.6-flash:generateContent'), 'gemini URL/model wrong: ' + geminiModel);
    } finally { gm.close(); prov._pool.clear(); }
  });
}

ok('placeholder abort: send-time gate refuses unresolved text', () => {
  const emailer = require2('./services/emailer.js');
  assert.throws(() => emailer.resolveAndCheck('Hi {FirstName} at [Company], {mystery} token', plumber),
    /unresolved placeholder/i);
});
ok('legacy {Name} tokens resolve cleanly', () => {
  const emailer = require2('./services/emailer.js');
  const out = emailer.resolveAndCheck('Hi {Name} — {Company} can load in under a second. — {senderName}', plumber);
  assert.equal(out, 'Hi John — Smith Plumbing can load in under a second. — Evan');
});

/* ═══════════════ 3. UNREACHABLE HONESTY (auditor unit) ═══════════════ */
console.log('\n── 3. No fabricated audits ──');
const auditor = require2('./services/auditor.js');
ok('createMockAudit replaced by honest marker', async () => {
  const r = await auditor.auditWebsite('https://this-domain-cannot-exist-bhq.invalid');
  assert.equal(r.unreachable, true, 'expected unreachable marker');
  assert(!r.ttfbMs && !r.performanceScore, 'fabricated metrics present!');
});

/* ═══════════════ 4. SERVER INTEGRATION ═══════════════ */
console.log('\n── 4. Server integration (boots on 127.0.0.1:5099) ──');
const BASE = 'http://127.0.0.1:5099';
fs.writeFileSync(path.join(ROOT, 'data/leads.json'), '[]');
fs.writeFileSync(path.join(ROOT, 'data/settings.json'), '{}');
fs.writeFileSync(path.join(ROOT, 'data/contacted_domains.json'), '[]');


/* ── Test isolation ──
   The suites spawn real servers; the developer's real .env (TiDB, SMTP, Groq keys)
   must NEVER leak into them. We scrub cloud/secret vars and point dotenv at
   /dev/null so the spawned server boots on clean local JSON, every time. */
const SECRET_ENV_KEYS = ['TIDB_URL','SMTP_HOST','SMTP_PORT','SMTP_USER','SMTP_PASS','SMTP_FROM','RESEND_API_KEY','RESEND_API_URL',
  'GROQ_API_KEY','ANTHROPIC_API_KEY','CLAUDE_API_KEY','GROQ_MODEL','CLAUDE_MODEL','AI_PROVIDER',
  'ADMIN_EMAILS','INGEST_URL','INGEST_SECRET','INGEST_KEY_ID','LM_STUDIO_URL','GROQ_BASE_URL','HOST',
  'GROQ_API_KEY_2',
  'GROQ_API_KEY_3',
  'GROQ_API_KEY_4',
  'GROQ_API_KEY_5',
  'GROQ_API_KEYS',
  'GEMINI_API_KEY',
  'GEMINI_BASE_URL',
  'GEMINI_MODEL',
  'GH_MODELS_TOKEN',
  'GH_MODELS_BASE_URL',
  'GH_MODELS_MODEL',
  'OVERPASS_BASE_URL',
  'OVERPASS_ENDPOINTS',
  'AUDIT_CONCURRENCY',
];
function baseEnv() {
  const e = { ...process.env };
  for (const k of SECRET_ENV_KEYS) delete e[k];
  e.DOTENV_CONFIG_PATH = '/dev/null';
  return e;
}

const server = spawn('node', ['server.js'], {
  cwd: ROOT, env: { ...baseEnv(), PORT: '5099', NODE_ENV: 'test', AUTH_OFF: '1',
    SENDER_ADDRESS: '100 Test St, Suite 2, Dallas, TX 75201', BOOKING_URL: 'https://cal.com/bespokehq/15min' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let serverLog = '';
server.stdout.on('d', () => {});
server.stdout.on('data', d => { serverLog += d; });
server.stderr.on('data', d => { serverLog += d; });

async function waitUp(ms = 15000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    try { const r = await fetch(`${BASE}/api/status`); if (r.ok) return; } catch {}
    await new Promise(r => setTimeout(r, 300));
  }
  throw new Error('server did not start: ' + serverLog.slice(-400));
}

try {
  await okAsync('server boots (loopback bind, rebranded log)', async () => {
    await waitUp();
    assert(/BeSpokeHQ Lead Engine/.test(serverLog), 'wrong boot log');
    assert(/127\.0\.0\.1/.test(serverLog), 'not bound to loopback');
  });

  await okAsync('isolation: tests run on local JSON, never the developer cloud DB', () => {
    assert(!process.env.TIDB_URL || process.env.DOTENV_CONFIG_PATH === '/dev/null', 'TIDB_URL visible to tests');
    assert(/storage: local JSON/.test(serverLog), 'test server must boot on local JSON storage: ' + serverLog.slice(0, 200));
  });

  await okAsync('status endpoint is BeSpokeHQ', async () => {
    const r = await (await fetch(`${BASE}/api/status`)).json();
    const s = JSON.stringify(r);
    assert(!/rinarto|shifthq/i.test(s), 'SHIFT residue in status');
  });

  await okAsync('create lead → auto-matched plan1 + fallback pitch (LM offline)', async () => {
    const r = await (await fetch(`${BASE}/api/leads`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify(plumber),
    })).json();
    assert(r.ok !== false && r.lead, JSON.stringify(r).slice(0, 200));
    global.__leadId = r.lead.id;
  });

  await okAsync('audit-and-score: fallback pitch stored, plan badge data set', async () => {
    const r = await (await fetch(`${BASE}/api/leads/${global.__leadId}/audit-and-score`, { method: 'POST' })).json();
    assert(r.ok !== false, JSON.stringify(r).slice(0, 200));
    const lead = r.lead;
    assert.equal(lead.recommendedPlan, 'plan1', JSON.stringify(lead).slice(0, 200));
    assert(/Rule Generator/.test(lead.aiModelUsed || ''), 'model tag missing');
    assert(lead.pitches.coldEmail.body.includes('$1,000 build + $200/month care plan'));
    assert(lead.pitches.coldEmail.body.includes('Founder, BeSpokeHQ'));
    assert(lead.pitches.linkedIn && lead.pitches.linkedIn.includes('Evan, BeSpokeHQ'), 'LinkedIn note not stored');
  });

  await okAsync('outreach (no SMTP) → CLIENT_LAUNCH + pitchHistory recorded', async () => {
    const r = await (await fetch(`${BASE}/api/leads/${global.__leadId}/outreach`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ channel: 'Email' }),
    })).json();
    assert.equal(r.result.mode, 'CLIENT_LAUNCH', JSON.stringify(r).slice(0, 200));
    assert.equal(r.result.lead.status, 'Outreach Sent');
    assert.equal(r.result.lead.pitchHistory.length, 1);
    assert.equal(r.result.lead.pitchHistory[0].plan, 'plan1');
    const mailto = decodeURIComponent(r.result.mailtoUrl);
    assert(mailto.includes('Founder, BeSpokeHQ'), 'mailto body not BeSpokeHQ');
  });

  await okAsync('LinkedIn channel = manual assist log (never a real send)', async () => {
    const r = await (await fetch(`${BASE}/api/leads/${global.__leadId}/outreach`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ channel: 'LinkedIn' }),
    })).json();
    assert(r.ok === true, JSON.stringify(r).slice(0, 200));
    assert.equal(r.result.mode, 'MANUAL_DISPATCH_LOGGED', 'LinkedIn must never really send');
    assert.equal(r.result.lead.channelUsed, 'LinkedIn');
  });

  await okAsync('cross-origin requests are rejected (localhost CSRF guard)', async () => {
    const r = await fetch(`${BASE}/api/leads/clear-all`, {
      method: 'POST', headers: { 'origin': 'http://evil.example' },
    });
    assert.equal(r.status, 403, 'cross-origin clear-all was NOT blocked!');
    const still = await (await fetch(`${BASE}/api/leads`)).json();
    assert(Array.isArray(still.leads) && still.leads.length >= 1, 'leads were wiped by cross-origin call');
  });

  await okAsync('discover unreachable site → honest Unreachable lead, never scored', async () => {
    const r = await (await fetch(`${BASE}/api/discover/url`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url: 'https://this-domain-cannot-exist-bhq.invalid', niche: 'Test', location: 'Nowhere' }),
    })).json();
    assert(r.ok !== false && r.lead, JSON.stringify(r).slice(0, 300));
    assert.equal(r.lead.status, 'Unreachable');
    assert(!(r.lead.pitches && r.lead.pitches.coldEmail && r.lead.pitches.coldEmail.body), 'unreachable lead got a pitch!');
  });

  await okAsync('unreachable lead: hidden from feed by default, never emailable (R28)', async () => {
    // R28: quarantined leads must NOT appear in the default working feed…
    const feed = await (await fetch(`${BASE}/api/leads`)).json();
    assert(!(feed.leads || []).some(l => l.status === 'Unreachable' || l.leadTier === 'QUARANTINED'), 'quarantined lead leaked into the default feed!');
    // …but must be there when explicitly asked for…
    const leadsWrap = await (await fetch(`${BASE}/api/leads?includeQuarantined=1`)).json();
    const bad = (leadsWrap.leads || []).find(l => l.status === 'Unreachable');
    assert(bad, 'no Unreachable lead present even with includeQuarantined=1');
    assert.equal(bad.leadScore, 0, 'quarantined lead must carry score 0');
    assert.equal(bad.leadTier, 'QUARANTINED', 'quarantined lead must be tier QUARANTINED');
    // …and the gate must refuse any send, with the honest reason.
    const r = await fetch(`${BASE}/api/leads/${bad.id}/outreach`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ channel: 'Email' }),
    });
    const b = await r.json();
    assert(r.status >= 400, 'email to Unreachable lead was allowed!');
    assert(/Unreachable/.test(b.error || ''), 'error must name the quarantine: ' + (b.error || ''));
  });

  await okAsync('R28 gate: every junk shape from the evidence pack is rejected at discovery', async () => {
    const { createRequire: cr } = await import('node:module');
    const gate = cr(import.meta.url)('../services/quality-gate.js');
    const JUNK = [
      ['Find the internal energy of 1 kg of steam at', 'https://study.com/explanation/steam'],
      ['Rocket Thrust Equation', 'https://libretexts.org/physics'],
      ['What Is Thrust And Drag', 'https://skyteamaviation.com'],
      ['Bajaj RE Auto Rickshaw Price in Burhanpur', 'https://tractorjunction.com/x'],
      ['Current Local Time in Medchal Malkajgiri', 'https://timeanddate.com/x'],
      ['PHEP_SupplementalGuidance_CASPER', 'https://cdc.gov/phep.pdf'],
      ['personal', 'https://wordnik.com'],
      ['Home', 'https://fas.harvard.edu'],
      ['Chiropractor Near Me', 'https://100percentchiro.com'],
      ['Technology Jobs at The Home Depot', 'https://homedepot.com/jobs'],
      ['The Official Online Auction Site of MLB', 'https://mlb.com/auction'],
      ['Physiotherapy Clinic Singapore', 'https://hellophysio.sg'],
      ['Fees & Passes', 'https://nps.gov/romo'],
      ['The Characteristics of a Monster', 'https://gradesfixer.com/essay'],
      ['usb over cat6 3.0 extenders', 'https://newegg.com/search'],
      ['HVAC heating and air conditioning equipment', 'https://trane.com/residential'],
      ['Casey\'s Landscaping directory listing', 'https://cmac.ws/caseys'],
      ['1.7', 'https://libretexts.org/1.7'],
      ['The 23 Chiropractors in Kuala Lumpur [2026 ]', 'https://blog.example/chiros'],
      ['15 Plumbers in Singapore [2026]', 'https://blog.example/sg'],
      ['Man Electrician Talking Phone Call On Stock F', 'https://stockphoto.example/x'],
      ['Axis Real Estate Investment Trust', 'https://axisreit.example'],
      ['This is a TEST', 'https://test.example'],
      ['VCS GRATIS', 'https://portal.example/vcs'],
      ['14 Houses for Sale in Seksyen 33, Shah Alam', 'https://props.example/my'],
    ];
    for (const [name, url] of JUNK) {
      const r = gate.classifyCandidate({ name, url, market: 'US' });
      assert(r.ok === false, `gate PASSED junk: ${name} (${r.reason || 'no reason'})`);
      assert(r.reason && r.reason.length > 5, 'rejection must carry a reason');
    }
  });

  await okAsync('R28 gate: real local businesses pass; geo leaks (.sg/.de/.be) do not; UK/AU do', async () => {
    const { createRequire: cr } = await import('node:module');
    const gate = cr(import.meta.url)('../services/quality-gate.js');
    const REAL = [
      ['Bob\'s Plumbing Co', 'https://bobsplumbingdallas.com'],
      ['Millard Roofing & Construction', 'https://millardroofingtampa.com'],
      ['Summit Heating and Air Conditioning', 'https://summitheatingaz.com'],
      ['Harrison Family Dentistry', 'https://harrisonfamilydental.com'],
      ['A.R.M.S Moving & Storage', 'https://armsmovingogden.com'],
      ['Somerset Electric, Inc.', 'https://somersetelectricny.com'],
    ];
    for (const [name, url] of REAL) {
      const r = gate.classifyCandidate({ name, url, market: 'US' });
      assert(r.ok === true, `gate REJECTED a real business: ${name} — ${r.reason}`);
    }
    for (const tld of ['https://summitheating.sg', 'https://plumbpros.com.sg', 'https://testtrade.be', 'https://testtrade.de', 'https://testtrade.in']) {
      const r = gate.classifyCandidate({ name: 'Summit Heating and Air', url: tld, market: 'US' });
      assert(r.ok === false && /geo leak/.test(r.reason), `geo leak allowed: ${tld} (${r.reason})`);
    }
    for (const tld of ['https://plumbers.co.uk', 'https://hvacpros.com.au']) {
      const r = gate.classifyCandidate({ name: 'Leeds Plumbing Co', url: tld, market: 'UK' });
      assert(r.ok === true, `home-market TLD rejected: ${tld} — ${r.reason}`);
    }
  });

  await okAsync('R28 gate: email syntax + MX (injected) — the .orgmake class can never bounce again', async () => {
    const { createRequire: cr } = await import('node:module');
    const gate = cr(import.meta.url)('../services/quality-gate.js');
    assert(gate.validateEmail('info@treesandshrubsonline.orgmake').ok === true, 'syntax is valid — only MX catches this one');
    assert(gate.validateEmail('not-an-email').ok === false);
    assert(gate.validateEmail('x@@gmail.com').ok === false);
    assert(gate.validateEmail('').ok === false);
    gate.setMxResolver(async (dom) => (dom === 'realdomain.com' ? [{ exchange: 'mx.realdomain.com', priority: 5 }] : []));
    assert(await gate.hasMX('owner@realdomain.com') === true, 'MX true case failed');
    assert(await gate.hasMX('info@treesandshrubsonline.orgmake') === false, 'MX must fail-closed on NXDOMAIN');
    assert(await gate.hasMX('info@nodomainhere.invalid') === false, 'MX must fail-closed on .invalid');
  });

  await okAsync('R28 gate: canEmail bouncer — dup sends, STOP list, quarantine, already-emailed (the MLB fix)', async () => {
    const { createRequire: cr } = await import('node:module');
    const gate = cr(import.meta.url)('../services/quality-gate.js');
    gate.setMxResolver(async (dom) => (dom === 'acmeplumbingdallas.com' ? [{ exchange: 'mx.acme.test', priority: 5 }] : []));
    const fakeDb = { isDomainStopped: (d) => d === 'stoppedbiz.com', isDomainContacted: (d) => d === 'alreadygot.com' };
    const base = { companyName: 'Acme Plumbing LLC', website: 'https://acmeplumbingdallas.com', email: 'owner@acmeplumbingdallas.com', status: 'Review Needed' };

    assert((await gate.canEmail(base, fakeDb)).ok === true, 'clean lead must pass');

    const dup = await gate.canEmail({ ...base, website: 'https://alreadygot.com', email: 'x@elsewhere.com' }, fakeDb, { auto: true });
    assert(dup.ok === false && /ledger/.test(dup.reason), 'auto dup-domain send allowed: ' + dup.reason);
    assert((await gate.canEmail({ ...base, website: 'https://alreadygot.com' }, fakeDb)).ok === true, 'manual re-send should stay a human decision');

    const stop = await gate.canEmail({ ...base, website: 'https://stoppedbiz.com', email: 'x@stoppedbiz.com' }, fakeDb, { auto: true });
    assert(stop.ok === false && /STOP/.test(stop.reason), 'STOP list ignored!');

    const q = await gate.canEmail({ ...base, status: 'Unreachable' }, fakeDb);
    assert(q.ok === false && /Unreachable/.test(q.reason), 'quarantined emailable!');

    const followup = await gate.canEmail({ ...base, pitchHistory: [{ plan: 'plan1', channel: 'email', at: 'x' }] }, fakeDb, { auto: true });
    assert(followup.ok === true, 'the ONE scheduled follow-up must be allowed (R28.5): ' + followup.reason);
    const twice = await gate.canEmail({ ...base, pitchHistory: [{ plan: 'plan1', channel: 'email', at: 'x' }, { plan: 'plan1', channel: 'email', at: 'y' }] }, fakeDb, { auto: true });
    assert(twice.ok === false && /hard cap/.test(twice.reason), 'a second cold pitch allowed — that is the MLB bug: ' + twice.reason);

    const nomx = await gate.canEmail({ ...base, email: 'info@treesandshrubsonline.orgmake' }, fakeDb, { auto: true });
    assert(nomx.ok === false && /mail server lookup failed/.test(nomx.reason), 'malformed-domain send allowed');
  });

  await okAsync('R28 ledger: every real send WRITES contacted_domains (was: never written — MLB emailed twice)', async () => {
    const fs = await import('node:fs');
    const prior = JSON.parse(fs.readFileSync('data/contacted_domains.json', 'utf8'));
    const make = await (await fetch(`${BASE}/api/leads`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ companyName: 'Ledger Test Roofing LLC', website: 'https://ledger-test-roofing.com', email: 'owner@gmail.com', niche: 'Roofing', location: 'Dallas, TX' }),
    })).json();
    const lead = (make.lead || make.leadData || make).id ? (make.lead || make.leadData || make) : make;
    const r = await fetch(`${BASE}/api/leads/${lead.id}/outreach`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ channel: 'Email' }),
    });
    const b = await r.json();
    const res = b.result || b;
    assert(res.success === true || res.mode === 'CLIENT_LAUNCH', 'send failed: ' + JSON.stringify(b).slice(0, 200));
    const after = JSON.parse(fs.readFileSync('data/contacted_domains.json', 'utf8'));
    assert(after.some((x) => x.domain === 'ledger-test-roofing.com'), `ledger not written! before=${prior.length} after=${after.length}`);
  });

  await okAsync('R28 outcomes + STOP: console can mark replied/dead and stop a domain forever', async () => {
    const fs = await import('node:fs');
    const gate = (await import('node:module')).createRequire(import.meta.url)('../services/quality-gate.js');
    const make = await (await fetch(`${BASE}/api/leads`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ companyName: 'Outcome Test Plumbing LLC', website: 'https://outcome-test-plumbing.com', email: 'info@gmail.com', niche: 'Plumbing', location: 'Miami, FL' }),
    })).json();
    const lead = make.lead || make.leadData || make;
    const o = await (await fetch(`${BASE}/api/leads/${lead.id}/outcome`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ outcome: 'Replied' }),
    })).json();
    assert(o.ok === true && o.lead.outcome === 'Replied', 'outcome not saved: ' + JSON.stringify(o).slice(0, 150));
    const bad = await fetch(`${BASE}/api/leads/${lead.id}/outcome`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ outcome: 'Emoji-only gibberish' }),
    });
    assert(bad.status === 400, 'garbage outcome accepted!');
    const s = await (await fetch(`${BASE}/api/leads/${lead.id}/stop`, { method: 'POST' })).json();
    assert(s.ok === true && s.domain === 'outcome-test-plumbing.com', 'stop failed: ' + JSON.stringify(s).slice(0, 150));
    const stored = JSON.parse(fs.readFileSync('data/contacted_domains.json', 'utf8')).find((x) => x.domain === 'outcome-test-plumbing.com');
    assert(stored && stored.stopped === true, 'STOP flag not persisted');
    const verdict = await gate.canEmail({ ...lead, status: s.lead.status }, { isDomainStopped: (d) => d === 'outcome-test-plumbing.com' });
    assert(verdict.ok === false && /stop/i.test(verdict.reason), 'stopped lead still emailable: ' + verdict.reason);
  });

  await okAsync('R29 auditor: structured-data check — AI-search visibility is now measured', async () => {
    const httpd = await import('node:http');
    const GOOD = `<!doctype html><html><head><title>Harrison Plumbing LLC</title><meta name="description" content="Plumbers in Dallas"><script type="application/ld+json">{"@type":"LocalBusiness"}</script></head><body><a href="mailto:owner@harrisonplumbing.example">mail</a><a href="tel:2145551234">call</a></body></html>`;
    const BAD = `<!doctype html><html><head><title>Harrison Plumbing LLC</title></head><body><a href="mailto:owner@harrisonplumbing.example">mail</a></body></html>`;
    const hits = { good: 0, bad: 0 };
    const mock = httpd.createServer((req, res) => {
      res.setHeader('content-type', 'text/html');
      const want = req.url.includes('good') ? GOOD : BAD;
      hits[req.url.includes('good') ? 'good' : 'bad']++;
      res.end(want);
    }).listen(0);
    await new Promise((r) => mock.on('listening', r));
    const { createRequire: cr } = await import('node:module');
    const auditor = cr(import.meta.url)('../services/auditor.js');
    try {
      const withSchema = await auditor.auditWebsite(`http://127.0.0.1:${mock.address().port}/good`);
      assert(withSchema.hasSchema === true, 'hasSchema must be true when JSON-LD present');
      assert(!withSchema.issuesDetected.some((i) => /AI search/i.test(i)), 'AI-search issue fired despite schema!');
      const noSchema = await auditor.auditWebsite(`http://127.0.0.1:${mock.address().port}/bad`);
      assert(noSchema.hasSchema === false, 'hasSchema must be false without JSON-LD');
      assert(noSchema.issuesDetected.some((i) => /Invisible to AI search/.test(i)), 'AEO issue not recorded');
      assert(noSchema.issuesDetected.some((i) => /meta description/i.test(i)), 'meta-description issue not recorded');
    } finally { mock.close(); }
  });

  await okAsync('R29 variants: audit-driven A/B — slow site → A-speed, no schema → B-ai, deterministic per lead', async () => {
    const { createRequire: cr } = await import('node:module');
    const lm = cr(import.meta.url)('../services/lmStudio.js');
    const slowLead = { id: 'a-1', companyName: 'Harrison Plumbing LLC', contactPerson: 'John Smith', niche: 'Plumbers', location: 'Dallas, TX', ttfbMs: 3100, techStack: ['WordPress'], issuesDetected: ['Slow mobile load costs enquiries'], hasSchema: true };
    const blindLead = { id: 'b-1', companyName: 'Summit Roofing LLC', contactPerson: 'Jane Roe', niche: 'Roofers', location: 'Tampa, FL', ttfbMs: 400, techStack: [], issuesDetected: ['Invisible to AI search — no structured data (schema.org) for assistants to read'], hasSchema: false };
    const va = lm.pickVariant(slowLead);
    const vb = lm.pickVariant(blindLead);
    assert.equal(va, 'A-speed', 'slow audited lead must take A-speed');
    assert.equal(vb, 'B-ai', 'schema-less lead must take B-ai');
    const fa = lm.generateSmartFallback(slowLead);
    const fb = lm.generateSmartFallback(blindLead);
    assert(fa.pitches.coldEmail.body.includes('3.1s') && fa.pitches.coldEmail.body.includes('WordPress'), 'A-speed lost the measured facts');
    const bb = fb.pitches.coldEmail.body;
    assert(bb.includes('structured data') && /ChatGPT/.test(bb) && bb.includes('was nowhere in those results') && bb.includes('AEO audit'), 'B-ai lost the receipt structure');
    assert.equal(fb.pitches.coldEmail.subject, "ChatGPT can't find Summit Roofing LLC", 'B-ai subject wrong');
    assert.equal(fa.outreachVariant, 'A-speed', 'variant not stamped on fallback result');
    assert.equal(lm.pickVariant(slowLead), va, 'variant must be deterministic per lead');
    for (const f of [fa, fb]) {
      const words = f.pitches.coldEmail.body.split(/\s+/).length;
      assert(words <= 140, `plan1 pitch too long: ${words} words`);
      assert(f.pitches.coldEmail.body.includes('$1,000 build + $200/month care plan'), 'offer facts missing');
      assert(f.pitches.coldEmail.body.includes('Founder, BeSpokeHQ · bespoke-hq.com'), 'sign-off missing');
    }
  });

  await okAsync('R30.1 map view: console ships the map; lat/lon persist through createLead', async () => {
    const consoleHtml = fs.readFileSync(path.join(ROOT, 'public/console.html'), 'utf8');
    for (const needle of ['data-view="map"', 'id="map-canvas"', 'CITY_COORDS', 'ensureLeaflet', 'openstreetmap.org', 'pin-card', 'map-empty-overlay', 'renderMap failed']) {
      assert(consoleHtml.includes(needle), 'map view missing: ' + needle);
    }
    const { createRequire: cr } = await import('node:module');
    const db = cr(import.meta.url)('../services/db.js');
    const L = db.createLead({ companyName: 'Map Pin Roofing LLC', website: 'https://mappinroofing.com', niche: 'Roofing', location: 'Tampa, FL', lat: 27.9506, lon: -82.4572, leadScore: 88, leadTier: 'HOT' });
    assert.equal(L.lat, 27.9506, 'lat dropped by createLead!');
    assert.equal(L.lon, -82.4572, 'lon dropped by createLead!');
    assert.equal(L.leadScore, 88, 'score mangled');
    db.deleteLead(L.id);
  });

  await okAsync('R30 Overpass: query mapping, harvest via mock, gate filtering, no-website leads (phone-first, gate-blocked)', async () => {
    const { createRequire: cr } = await import('node:module');
    const ov = cr(import.meta.url)('../services/overpass.js');
    const gate = cr(import.meta.url)('../services/quality-gate.js');

    // query mapping: niche → OSM filters, city extraction, unknown niche → null
    const q = ov.buildQuery('Emergency Plumbers', 'Miami, FL', 30);
    assert(q.includes('craft"="plumber"') && q.includes('area[name="Miami"]'), 'plumber query wrong: ' + q);
    assert(ov.buildQuery('Totally Unknown Trade', 'Miami, FL') === null, 'unknown niche must map to null');

    // harvest against a mock Overpass endpoint
    const httpd = await import('node:http');
    const mock = httpd.createServer((req, res) => {
      let b = '';
      req.on('data', (c) => b += c);
      req.on('end', () => {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ elements: [
          { type: 'way', id: 101, center: { lat: 1, lon: 2 }, tags: { name: 'Millard Roofing Tampa', website: 'https://millardroofingtampa.com', phone: '813-661-4522' } },
          { type: 'node', id: 102, tags: { name: "Casey's Landscaping", 'addr:street': 'Taft St', 'addr:city': 'Hollywood', phone: '+1 786 320 2758' } },
          { type: 'node', id: 103, tags: { name: 'Bajaj RE Auto Rickshaw Price', website: 'https://junk.example' } },
          { type: 'node', id: 104, tags: { name: 'No Name Shop' } },
        ] }));
      });
    }).listen(0);
    await new Promise((r) => mock.on('listening', r));
    const prevEp = process.env.OVERPASS_BASE_URL;
    process.env.OVERPASS_BASE_URL = `http://127.0.0.1:${mock.address().port}`;
    try {
      const out = await ov.harvest({ niche: 'Roofing and Siding Contractors', location: 'Tampa, FL', limit: 30 });
      assert(out.withWebsite.length === 1 && out.withWebsite[0].name === 'Millard Roofing Tampa', 'with-website split wrong');
      assert(out.noWebsite.length === 1 && out.noWebsite[0].phone.includes('2758'), 'no-website split wrong (junk name must be gated out)');

      // no-website lead creation: honest score, phone-first, OSM source, deduped
      const made = ov.createNoWebsiteLeads(out.noWebsite, { niche: 'Roofing and Siding Contractors', location: 'Tampa, FL' }, 5);
      assert(made.length === 1, 'expected 1 no-website lead, got ' + made.length);
      const L = made[0];
      assert.equal(L.leadTier, 'HOT', 'phone+street should reach HOT');
      assert(L.leadScore >= 85, 'score too low: ' + L.leadScore);
      assert.equal(L.channelUsed, 'Phone / Call', 'no-website lead must be phone-lane');
      assert(L.website === '' && (L.allPhones || []).length === 1, 'contact fields wrong');
      assert(Array.isArray(L.scoreReasons) && L.scoreReasons.some((r) => /no website/i.test(r)), 'scoreReasons missing');
      // the critical safety: the gate can NEVER auto-email a no-website lead
      const verdict = await gate.canEmail(L, { isDomainStopped: () => false, isDomainContacted: () => false });
      assert(verdict.ok === false, 'no-website lead was emailable!');
      const again = ov.createNoWebsiteLeads(out.noWebsite, { niche: 'Roofing and Siding Contractors', location: 'Tampa, FL' }, 5);
      assert(again.length === 0, 'no-website dedupe failed');
    } finally {
      if (prevEp === undefined) delete process.env.OVERPASS_BASE_URL; else process.env.OVERPASS_BASE_URL = prevEp;
      mock.close();
    }
  });

  await okAsync('R29.1 competitor receipts: pitch names real rivals; hygiene excludes quarantined', async () => {
    const { createRequire: cr } = await import('node:module');
    const lm = cr(import.meta.url)('../services/lmStudio.js');
    const db = cr(import.meta.url)('../services/db.js');
    const base = { niche: 'Test Roofers R29', location: 'Testville, TX' };
    const c1 = db.createLead({ ...base, companyName: 'Apex Roofing Pros LLC', website: 'https://apexroofpros.com', status: 'Review Needed', leadScore: 80, leadTier: 'HOT' });
    const c2 = db.createLead({ ...base, companyName: 'Ironclad Roofing Co', website: 'https://ironcladroofing.com', status: 'Review Needed', leadScore: 75, leadTier: 'WARM' });
    const target = { id: 'r29-target', companyName: 'Summit Roofing LLC', contactPerson: 'Jane Roe', niche: 'Test Roofers R29', location: 'Testville, TX', ttfbMs: 400, techStack: [], issuesDetected: ['Invisible to AI search — no structured data (schema.org) for assistants to read'], hasSchema: false, website: 'https://summitroofs.com' };
    const comps = lm.competitorNames(target);
    assert(comps.includes('Apex Roofing Pros LLC') && comps.includes('Ironclad Roofing Co'), 'competitors not found: ' + JSON.stringify(comps));
    const fb = lm.generateSmartFallback(target);
    const body = fb.pitches.coldEmail.body;
    assert(body.includes('Apex Roofing Pros LLC'), 'pitch lacks the competitor receipt');
    assert(body.includes('was nowhere in those results'), 'receipt sting missing');
    assert(body.includes('AEO audit'), 'free-audit CTA missing');
    assert(body.includes("$1,000 build + $200/month care plan"), 'offer facts missing');
    assert(body.split(/\s+/).length <= 145, 'receipt pitch too long');
    db.updateLead(c1.id, { status: 'Unreachable', leadTier: 'QUARANTINED' });
    const comps2 = lm.competitorNames(target);
    assert(!comps2.includes('Apex Roofing Pros LLC'), 'quarantined competitor was named!');
    db.deleteLead(c1.id); db.deleteLead(c2.id);
  });

  await okAsync('R29 send-time: booking CTA + CAN-SPAM footer (address + STOP) on every send; variant in ledger', async () => {
    // NOTE: the test server is a child process — its env is snapshotted at boot
    // (rig sets SENDER_ADDRESS + BOOKING_URL) and it uses REAL DNS MX lookups.
    // CLIENT_LAUNCH only builds a mailto (nothing is delivered).
    {
      const make = await (await fetch(`${BASE}/api/leads`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ companyName: 'CapTest Plumbing LLC', website: 'https://capprotestplumbing.com', email: 'owner@gmail.com', niche: 'Plumbing', location: 'Dallas, TX' }),
      })).json();
      const lead = make.lead || make.leadData || make;
      await fetch(`${BASE}/api/leads/${lead.id}`, {
        method: 'PUT', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ outreachVariant: 'A-speed' }),
      });
      const b = await (await fetch(`${BASE}/api/leads/${lead.id}/outreach`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ channel: 'Email' }),
      })).json();
      const res = b.result || b;
      assert(res.success === true, 'send failed: ' + JSON.stringify(b).slice(0, 150));
      const body = decodeURIComponent((res.mailtoUrl || '').split('body=')[1] || '');
      assert(body.includes('100 Test St, Suite 2, Dallas, TX 75201'), 'physical address missing from footer');
      assert(body.includes('https://cal.com/bespokehq/15min'), 'booking CTA missing');
      assert(/reply\s*stop/i.test(body), 'STOP opt-out missing');
      const stored = await (await fetch(`${BASE}/api/leads/${lead.id}`)).json();
      const entry = (stored.lead ? stored.lead.pitchHistory : stored.pitchHistory) || [];
      assert(entry.length > 0 && entry[entry.length - 1].variant === 'A-speed', 'variant not recorded in pitchHistory');
    }
  });

  await okAsync('R29 daily cap: AUTO_SEND_DAILY_CAP counts real sends and throttles autopilot only', async () => {
    const { createRequire: cr } = await import('node:module');
    const autopilot = cr(import.meta.url)('../services/autopilot.js');
    assert.equal(autopilot.sendCap(), 30, 'default cap must be 30');
    process.env.AUTO_SEND_DAILY_CAP = '5';
    assert.equal(autopilot.sendCap(), 5, 'env override failed');
    delete process.env.AUTO_SEND_DAILY_CAP;
    const today = new Date().toISOString().slice(0, 10);
    const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
    const n = autopilot.dailySentCount([
      { pitchHistory: [{ channel: 'email', at: today + 'T10:00:00Z' }, { channel: 'email', at: today + 'T11:00:00Z' }] },
      { pitchHistory: [{ channel: 'email', at: yesterday + 'T10:00:00Z' }] },
      { pitchHistory: [] },
      {},
    ]);
    assert.equal(n, 2, `dailySentCount wrong: ${n} (must count today's email sends only)`);
  });

  await okAsync('console v3: single-app sidebar absorbs the CRM', async () => {
    const home = await (await fetch(`${BASE}/`)).text();
    for (const needle of ['view-dashboard', 'view-leads', 'view-outreach', 'view-analytics', 'view-hunter', 'view-settings', 'view-guide', 'BespokeCharts', 'activity-list', 'bulkbar', 'Lead Console']) {
      assert(home.includes(needle), `console v3 missing: ${needle}`);
    }
    assert(!/Advanced CRM/.test(home), 'stale Advanced CRM hand-off link still present');
    for (const banned of ['set-groq-key', 'set-claude-key', 'set-smtp-pass', 'set-ingest-secret', 'set-smtp-host', 'set-ai-provider']) {
      assert(!home.includes(banned), `secret/config editor leaked into console settings: ${banned}`);
    }
    const cfg = await (await fetch(`${BASE}/api/settings`)).json();
    assert(cfg.settings.eff && typeof cfg.settings.eff.smtpConfigured === 'boolean', 'eff config summary missing');
  });

  await okAsync('console at / · CRM at /crm', async () => {
    const home = await (await fetch(`${BASE}/`)).text();
    assert(/Lead Console/.test(home) && /BeSpokeHQ/.test(home), '/ does not serve the console');
    const crm = await (await fetch(`${BASE}/crm`)).text();
    assert(/SHIFT/.test(crm) === false, 'CRM page has brand residue');
    assert(/app-header|lead-grid|crm/i.test(crm) || crm.includes('Advanced'), '/crm does not serve the CRM');
  });

  await okAsync('activity feed: events recorded and served', async () => {
    const r = await (await fetch(`${BASE}/api/activity`)).json();
    assert(r.ok && Array.isArray(r.events) && r.events.length >= 1, 'no events: ' + JSON.stringify(r).slice(0, 150));
    assert(r.events.some((e) => e.type === 'lead'), 'lead event missing');
    assert(r.events.every((e) => e.t && e.type && e.text), 'malformed event shape');
  });

  await okAsync('stats + settings survive rebrand', async () => {
    const statsWrap = await (await fetch(`${BASE}/api/stats`)).json();
    assert(typeof statsWrap.stats?.total === 'number' && statsWrap.stats.total >= 2, JSON.stringify(statsWrap).slice(0, 150));
    const settings = await (await fetch(`${BASE}/api/settings`)).json();
    const s = JSON.stringify(settings);
    assert(!/rinarto|shifthq/i.test(s), 'SHIFT residue in settings API');
  });

  await okAsync('secrets never leak via API; blank save keeps stored keys', async () => {
    const clue = 'TOPSECRET-leakcheck';
    const post = (body) => fetch(`${BASE}/api/settings`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    await post({ smtp: { host: 'smtp.gmail.com', port: 587, user: 'evan@gmail.com', pass: clue }, aiKeys: { groq: clue } });
    const g1 = await (await fetch(`${BASE}/api/settings`)).json();
    assert(!JSON.stringify(g1).includes(clue), 'stored secret leaked via GET /api/settings');
    assert(g1.settings.smtp.passSource === 'saved' && g1.settings.aiKeys.groqSource === 'saved', 'source flags missing');
    await post({ smtp: { host: 'smtp.gmail.com' }, aiKeys: {} });
    const g2 = await (await fetch(`${BASE}/api/settings`)).json();
    assert(g2.settings.smtp.passSource === 'saved' && g2.settings.aiKeys.groqSource === 'saved', 'blank save wiped stored secrets');
    await post({ smtp: { pass: 'scrubbed' }, aiKeys: { groq: 'scrubbed' } });
  });

console.log('\n── 5. Auth & multi-admin (fresh server, OTP dev mode, fail-closed SMTP) ──');
{
  const { spawn: sp } = await import('node:child_process');
  const AUTH_PORT = 5231; const BASE2 = `http://127.0.0.1:${AUTH_PORT}`;
  const env2 = { ...baseEnv(), PORT: String(AUTH_PORT), NODE_ENV: 'test', AUTH_DEV_OTP: '1',
    ADMIN_EMAILS: 'anubhavtiwari4004@gmail.com,evan595404@gmail.com', GROQ_API_KEY: '', SMTP_HOST: '', SMTP_PASS: '', INGEST_URL: '' };
  const child = sp('node', ['server.js'], { env: env2, stdio: ['ignore', 'pipe', 'pipe'] });
  let logs2 = '';
  child.stdout.on('data', (d) => { logs2 += d; });
  child.stderr.on('data', (d) => { logs2 += d; });
  // wait for boot deterministically (health is the open canary route)
  let up = false;
  for (let i = 0; i < 40 && !up; i++) {
    try { up = (await fetch(`http://127.0.0.1:${AUTH_PORT}/api/health`)).status === 200; } catch { await new Promise((r) => setTimeout(r, 250)); }
  }
  assert(up, 'auth server never came up');
  try {
    const jar = {};
    const post2 = (p, body) => fetch(BASE2 + p, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(jar.cookie ? { Cookie: jar.cookie } : {}) }, body: JSON.stringify(body || {}) });
    const get2 = (p) => fetch(BASE2 + p, { headers: jar.cookie ? { Cookie: jar.cookie } : {} });

    await okAsync('logged-out: APIs 401, pages redirect, health stays open', async () => {
      assert((await get2('/api/leads')).status === 401, '/api/leads must be 401 signed out');
      const h = await get2('/api/health'); assert(h.status === 200, 'health must stay open');
      assert((await get2('/api/sync')).status === 401, '/api/sync must be gated');
      const pg = await fetch(BASE2 + '/', { redirect: 'manual' }); const loc = pg.headers.get('location') || '';
      assert(pg.status >= 300 && pg.status < 400 && loc.includes('/login'), '/ must redirect to /login, got ' + pg.status + ' ' + loc);
      assert((await get2('/login')).status === 200, 'login page must serve');
    });

    await okAsync('wrong password → generic 401, no account enumeration', async () => {
      const r = await post2('/api/auth/login', { email: 'anubhavtiwari4004@gmail.com', password: 'totally-wrong' });
      assert(r.status === 401, 'expected 401, got ' + r.status);
      const j = await r.json();
      assert(!/exist|unknown|no such|not found/i.test(j.error), 'error leaks account existence: ' + j.error);
    });

    await okAsync('seeded admin + default password → OTP step (dev code in test mode)', async () => {
      const r = await post2('/api/auth/login', { email: 'anubhavtiwari4004@gmail.com', password: 'Admin@123' });
      const j = await r.json();
      assert(j.ok && j.step === 'otp' && /^\d{6}$/.test(j.devCode || ''), 'otp step broken: ' + JSON.stringify(j).slice(0, 140));
      jar.otpEmail = 'anubhavtiwari4004@gmail.com'; jar.devCode = j.devCode;
    });

    await okAsync('wrong OTP → attempts countdown; right OTP → session + mustChange', async () => {
      const bad = await post2('/api/auth/verify', { email: jar.otpEmail, code: '000000' });
      assert(bad.status === 400, 'wrong code must 400');
      const bj = await bad.json(); assert(/attempt/.test(bj.error), 'no attempts-left hint: ' + bj.error);
      const good = await post2('/api/auth/verify', { email: jar.otpEmail, code: jar.devCode });
      assert(good.status === 200, 'good code failed: ' + good.status);
      const sc = good.headers.get('set-cookie') || '';
      assert(/bq_engine_session=/.test(sc) && /HttpOnly/i.test(sc), 'session cookie missing/Not HttpOnly');
      jar.cookie = sc.split(';')[0];
      const me = await (await get2('/api/auth/me')).json();
      assert(me.ok && me.email === jar.otpEmail && me.mustChange === true, 'me must show mustChange=true');
    });

    await okAsync('forced change: mismatch + short rejected; good password saved', async () => {
      assert((await post2('/api/auth/change-password', { password: 'MyNewPass1', password2: 'Different9' })).status === 400, 'mismatch must 400');
      assert((await post2('/api/auth/change-password', { password: 'short', password2: 'short' })).status === 400, 'short must 400');
      const g = await post2('/api/auth/change-password', { password: 'MyNewPass1', password2: 'MyNewPass1' });
      assert(g.status === 200, 'good change failed: ' + g.status);
    });

    await okAsync('default password dead after change; gated APIs open with session', async () => {
      assert((await post2('/api/auth/login', { email: jar.otpEmail, password: 'Admin@123' })).status === 401, 'default password still works!');
      assert((await get2('/api/leads')).status === 200, 'leads with session must 200');
    });

    await okAsync('single active session: fresh sign-in kills the old cookie', async () => {
      const l = await (await post2('/api/auth/login', { email: jar.otpEmail, password: 'MyNewPass1' })).json();
      const v = await post2('/api/auth/verify', { email: jar.otpEmail, code: l.devCode });
      jar.cookie2 = (v.headers.get('set-cookie') || '').split(';')[0];
      const oldS = await fetch(BASE2 + '/api/leads', { headers: { Cookie: jar.cookie } });
      const newS = await fetch(BASE2 + '/api/leads', { headers: { Cookie: jar.cookie2 } });
      assert(oldS.status === 401 && newS.status === 200, 'old session must die when a new one starts');
      jar.cookie = jar.cookie2;
    });

    await okAsync('admin management: add + duplicate-block + list + self-reset 403 + SMTP-down reset fails closed', async () => {
      assert((await post2('/api/admins', { email: 'evan595404@gmail.com' })).status === 400, 'duplicate must 400');
      assert((await post2('/api/admins', { email: 'fresh.admin@gmail.com' })).status === 200, 'add admin failed');
      const list = await (await get2('/api/admins')).json();
      assert(list.admins.length === 3 && list.admins.some((a) => a.email === 'fresh.admin@gmail.com'), 'admin list wrong: ' + JSON.stringify(list.admins));
      assert((await post2('/api/admins/reset', { email: jar.otpEmail })).status === 403, 'self-reset must 403');
      const rs = await post2('/api/admins/reset', { email: 'fresh.admin@gmail.com' });
      assert(rs.status === 503, 'reset with SMTP down must fail closed (503), got ' + rs.status);
    });

    await okAsync('second seeded admin signs in on default password + OTP', async () => {
      const l = await (await post2('/api/auth/login', { email: 'evan595404@gmail.com', password: 'Admin@123' })).json();
      assert(l.ok && l.step === 'otp', 'second admin login failed: ' + JSON.stringify(l).slice(0, 140));
      assert((await post2('/api/auth/verify', { email: 'evan595404@gmail.com', code: l.devCode })).status === 200, 'second admin verify failed');
    });

    await okAsync('sync endpoint: reload-from-database with a live session', async () => {
      const s = await post2('/api/sync', {});
      assert(s.status === 200, 'sync must 200 with session, got ' + s.status);
      const j = await s.json();
      assert(j.ok && typeof j.leads === 'number' && j.storage === 'json', 'sync payload wrong: ' + JSON.stringify(j).slice(0, 120));
    });

    await okAsync('mailer: Resend HTTPS path delivers; failures fail closed; no transport → clear error', async () => {
      const httpd = await import('node:http');
      const seen = { headers: {}, body: null, status: 200 };
      const mock = httpd.createServer((req, res) => {
        let b = '';
        req.on('data', (c) => b += c);
        req.on('end', () => {
          seen.headers = req.headers; seen.body = JSON.parse(b || '{}');
          res.statusCode = seen.status;
          res.end(JSON.stringify(seen.status === 200 ? { id: 're-1' } : { name: 'validation_error', message: 'You can only send testing emails to your own address until you verify a domain' }));
        });
      }).listen(0);
      await new Promise((r) => mock.on('listening', r));
      const { createRequire: cr } = await import('node:module');
      const req2 = cr(import.meta.url);
      const prev = { k: process.env.RESEND_API_KEY, u: process.env.RESEND_API_URL, h: process.env.SMTP_HOST, u2: process.env.SMTP_USER, f: process.env.SMTP_FROM, r: process.env.REPLY_TO_EMAIL };
      try {
        process.env.RESEND_API_KEY = 're_test_key';
        process.env.RESEND_API_URL = `http://127.0.0.1:${mock.address().port}/emails`;
        process.env.SMTP_FROM = 'evan@bespoke-hq.com';
        process.env.SMTP_USER = 'evan@bespoke-hq.com';
        process.env.REPLY_TO_EMAIL = 'anubhavtiwari4004@gmail.com';
        const emailer = req2('../services/emailer.js');

        const good = await emailer.sendRawMail('admin@gmail.com', 'Your code', '123456');
        assert(good.ok === true && good.via === 'resend', 'resend path failed: ' + JSON.stringify(good));
        assert(seen.headers.authorization === 'Bearer re_test_key', 'bearer header missing');
                assert(seen.body.to && seen.body.to[0] === 'admin@gmail.com' && seen.body.text === '123456' && /evan@bespoke-hq\.com>?$/.test(seen.body.from), 'resend payload wrong: ' + JSON.stringify(seen.body));
        assert(seen.body.reply_to === 'anubhavtiwari4004@gmail.com', 'reply_to missing from payload');

        seen.status = 403;
        const bad = await emailer.sendRawMail('admin@gmail.com', 's', 'b');
        assert(bad.ok === false && /Resend send failed/.test(bad.error) && /verif/i.test(bad.error), 'resend failure must fail closed with hint: ' + JSON.stringify(bad));

        delete process.env.RESEND_API_KEY;
        delete process.env.REPLY_TO_EMAIL;
        delete process.env.SMTP_FROM;
        delete process.env.SMTP_USER;
        const none = await emailer.sendRawMail('admin@gmail.com', 's', 'b');
        assert(none.ok === false && /No mail transport/.test(none.error), 'no-transport error unclear: ' + JSON.stringify(none));
      } finally {
        if (prev.k === undefined) delete process.env.RESEND_API_KEY; else process.env.RESEND_API_KEY = prev.k;
        if (prev.u === undefined) delete process.env.RESEND_API_URL; else process.env.RESEND_API_URL = prev.u;
        if (prev.h === undefined) delete process.env.SMTP_HOST; else process.env.SMTP_HOST = prev.h;
        if (prev.u2 === undefined) delete process.env.SMTP_USER; else process.env.SMTP_USER = prev.u2;
        if (prev.f === undefined) delete process.env.SMTP_FROM; else process.env.SMTP_FROM = prev.f;
        if (prev.r === undefined) delete process.env.REPLY_TO_EMAIL; else process.env.REPLY_TO_EMAIL = prev.r;
        mock.close();
      }
    });

    await okAsync('logout ends the session for real', async () => {
      await post2('/api/auth/logout', {});
      assert((await get2('/api/leads')).status === 401, 'session must be dead after logout');
    });

    await okAsync('boot log: both admins seeded', () => {
      assert(/\[auth\] seeded 2 admin/.test(logs2), 'seed log missing: ' + logs2.slice(-300));
    });
  } finally {
    child.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 400));
  }
}
} finally {
  server.kill('SIGTERM');
  await new Promise(r => setTimeout(r, 500));
  // reset seeds so the delivered folder ships clean
  fs.writeFileSync(path.join(ROOT, 'data/leads.json'), '[]');
  fs.writeFileSync(path.join(ROOT, 'data/settings.json'), '{}');
  fs.writeFileSync(path.join(ROOT, 'data/contacted_domains.json'), '[]');
  fs.writeFileSync(path.join(ROOT, 'data/users.json'), '[]');
  fs.writeFileSync(path.join(ROOT, 'data/activity.json'), '[]');
}

/* ═══════════════ N. CONSOLE BEHAVIOR — the Map view must actually OPEN (jsdom) ═══════════════
 * R30.2 regression: the Map nav button existed but `navigate('map')` bounced to the dashboard
 * (no TITLES.map entry) and renderView() never called renderMap(). Needle-grep tests cannot see
 * that — only a real DOM click can. These checks boot console.html in jsdom with a stubbed
 * fetch and drive the router exactly like a user does. */
console.log('\n── N. Console behavior: Map view opens on click, boots from hash, falls back offline ──');
{
  const { JSDOM, VirtualConsole } = require('jsdom');
  const consoleHtml = fs.readFileSync(path.join(ROOT, 'public/console.html'), 'utf8');
  const flush = (ms = 30) => new Promise((r) => setTimeout(r, ms));

  // minimal Leaflet stub — enough surface for renderMapInner; records every map creation
  function makeFakeLeaflet(log) {
    const layerGroup = { clearLayers() {}, addTo() { return layerGroup; } };
    const marker = { bindPopup() { return marker; }, addTo() { return marker; } };
    const map = {
      setView() { return map; }, invalidateSize() {}, fitBounds() {},
      getContainer() { return log.el; },
    };
    return {
      map(el) { log.mapCreations++; log.el = el; return map; },
      tileLayer() { return { addTo() { return this; } }; },
      layerGroup() { return layerGroup; },
      circleMarker() { return marker; },
    };
  }

  function bootConsole({ hash = '', leads = [], L = null } = {}) {
    const errors = [];
    const vc = new VirtualConsole();
    vc.on('jsdomError', (e) => errors.push(String((e && e.message) || e)));
    vc.on('error', (...a) => errors.push(a.map(String).join(' ')));
    const dom = new JSDOM(consoleHtml, {
      url: 'http://127.0.0.1:5099/console' + hash,
      runScripts: 'dangerously',
      pretendToBeVisual: true,
      virtualConsole: vc,
      beforeParse(window) {
        window.fetch = (p) => Promise.resolve({ status: 200, json: async () => {
          const s = String(p);
          if (s.includes('/api/leads')) return { ok: true, leads };
          if (s.includes('/api/auth')) return { ok: true, email: 'tester@bespokehq.dev' };
          return { ok: true, settings: {}, events: [], storage: 'json', autopilot: {},
            lmStudio: { connected: false, providers: [] } };
        } });
        window.LEAFLET_LOAD_TIMEOUT = 60; // never stall the suite on CDN waits
        if (L) window.L = L;
      },
    });
    return { dom, errors };
  }

  await okAsync('R30.2 map router: CLICKING the Map nav opens the map view (no dashboard bounce), re-entry does not double-init', async () => {
    const log = { mapCreations: 0, el: null };
    const { dom, errors } = bootConsole({ L: makeFakeLeaflet(log) });
    try {
      const doc = dom.window.document;
      const btn = doc.querySelector('button.nav-item[data-view="map"]');
      assert(btn, 'map nav button missing from sidebar');
      btn.click();
      await flush(150);
      assert(doc.getElementById('view-map').classList.contains('active'), '#view-map did not activate on click — router bounced (TITLES.map missing?)');
      assert(/map/i.test(doc.getElementById('tb-title').textContent), 'toolbar title did not switch to the map view');
      assert(log.mapCreations === 1, 'renderMap did not initialize the leaflet map exactly once (got ' + log.mapCreations + ')');
      assert(doc.getElementById('map-empty-overlay'), '0-pin empty overlay missing — renderMap did not run to completion');
      // navigate away and back — the map object must be reused, not re-created
      doc.querySelector('button.nav-item[data-view="leads"]').click();
      await flush(30);
      doc.querySelector('button.nav-item[data-view="map"]').click();
      await flush(120);
      assert(log.mapCreations === 1, 're-entering the map view re-initialized the map (double-init guard broken)');
      assert(errors.length === 0, 'console threw while opening the map: ' + errors.join(' | '));
    } finally { dom.window.close(); }
  });

  await okAsync('R30.2 map router: deep link #/map boots straight into the map view', async () => {
    const log = { mapCreations: 0, el: null };
    const { dom, errors } = bootConsole({ hash: '#/map', L: makeFakeLeaflet(log) });
    try {
      await flush(150);
      const doc = dom.window.document;
      assert(doc.getElementById('view-map').classList.contains('active'), 'booting with #/map did not open the map view');
      assert(log.mapCreations === 1, '#/map boot did not call renderMap');
      assert(errors.length === 0, 'console threw on #/map boot: ' + errors.join(' | '));
    } finally { dom.window.close(); }
  });

  await okAsync('R30.2 map fallback: with Leaflet unavailable and real pins, the SVG scatter renders and pins open their card', async () => {
    const leads = [
      { id: 'pin-1', companyName: 'Armour Roofing LLC', niche: 'Roofing', location: 'Tampa, FL',
        status: 'Review Needed', leadTier: 'HOT', leadScore: 88, phone: '+1 813 555 0117', lat: 27.9506, lon: -82.4572, source: 'osm' },
      { id: 'pin-2', companyName: 'Stay Dry Roofing', niche: 'Roofing', location: 'Tampa, FL',
        status: 'Review Needed', leadTier: 'WARM', leadScore: 76, email: 'crew@staydry.example.com', lat: 28.0587, lon: -82.4139, source: 'osm' },
      // R31: SERP-sourced leads must NEVER appear on the map (OSM finds only)
      { id: 'pin-3', companyName: 'Legacy SERP Lead', niche: 'Roofing', location: 'Tampa, FL',
        status: 'Review Needed', leadTier: 'HOT', leadScore: 90, lat: 27.0, lon: -82.0 },
    ];
    const { dom, errors } = bootConsole({ leads }); // no window.L → CDN path must fail fast → SVG fallback
    try {
      const doc = dom.window.document;
      doc.querySelector('button.nav-item[data-view="map"]').click();
      await flush(700); // covers boot refresh + LEAFLET_LOAD_TIMEOUT(60ms) + render
      const dots = doc.querySelectorAll('#map-canvas svg circle');
      assert(dots.length === 2, 'map must plot exactly the 2 OSM leads and exclude the SERP lead (got ' + dots.length + ')');
      dots[0].dispatchEvent(new dom.window.Event('click', { bubbles: true }));
      await flush(30);
      const card = doc.getElementById('mf-card');
      assert(card && card.style.display === 'block', 'clicking a fallback pin did not open its card');
      assert(card.innerHTML.includes('tel:'), 'pin card does not carry the tap-to-call phone link');
      assert(card.textContent.includes('Armour Roofing LLC'), 'pin card shows the wrong company');
      assert(errors.length === 0, 'console threw in fallback mode: ' + errors.join(' | '));
    } finally { dom.window.close(); }
  });
}

/* ═══════════════ O. R30.3 anti-wipe guard — TiDB flushes can never mass-delete ═══════════════
 * The TiDB store treats process memory as truth and prunes rows missing from it. With a second
 * instance (or stale memory) that design could wipe production. The guard refuses ANY flush
 * that would delete more than 10 rows or 25% of the table, whichever is larger. */
console.log('\n── O. R30.3 TiDB anti-wipe guard ──');
{
  const { pruneGuard } = require('../services/tidb-store.js');
  ok('R30.3 pruneGuard: small normal prunes always pass', () => {
    assert(pruneGuard('leads', 0, 500) === true, 'empty prune must pass');
    assert(pruneGuard('leads', 5, 500) === true, '5 of 500 must pass');
    assert(pruneGuard('leads', 10, 40) === true, '10 of 40 (limit 10) must pass');
  });
  ok('R30.3 pruneGuard: mass deletes refused (10 rows or 25% of table, whichever is larger)', () => {
    assert(pruneGuard('leads', 11, 40) === false, '11 of 40 (limit 10) must be refused');
    assert(pruneGuard('leads', 26, 100) === false, '26 of 100 (limit 25) must be refused');
    assert(pruneGuard('leads', 25, 100) === true, 'exactly at the limit must pass');
    assert(pruneGuard('leads', 361, 361) === false, 'a full-table wipe from lost memory must be refused');
  });
}


/* ═══════════════ P. R31 — expanded hunting domain, OSM-only map, auto-follow-ups ═══════════════ */
console.log('\n── P. R31 expansion: 30 niches × 107 cities, all OSM-mappable, follow-ups due ──');
{
  const { createRequire: cr31 } = await import('node:module');
  const ap = cr31(import.meta.url)('../services/autopilot.js');
  const ov31 = cr31(import.meta.url)('../services/overpass.js');
  const em31 = cr31(import.meta.url)('../services/emailer.js');
  const db31 = cr31(import.meta.url)('../services/db.js');

  ok('R31 rotation: 30 niches × 107+ cities = ~3,200 combos (was 61 fixed pairs)', () => {
    assert(ap.ROTATION_NICHES.length >= 25, 'niche list too small: ' + ap.ROTATION_NICHES.length);
    assert(ap.ROTATION_CITIES.length >= 100, 'city list too small: ' + ap.ROTATION_CITIES.length);
    assert(ap.ROTATION_SIZE === ap.ROTATION_NICHES.length * ap.ROTATION_CITIES.length,
      'rotation must be the full cross-product');
    const us = ap.ROTATION_CITIES.filter(c => /, [A-Z]{2}$/.test(c)).length;
    const uk = ap.ROTATION_CITIES.filter(c => !/,/.test(c)).length;
    const ca = ap.ROTATION_CITIES.filter(c => /, (ON|BC|AB|QC|MB|NS|SK)$/.test(c)).length;
    const au = ap.ROTATION_CITIES.filter(c => /Australia$/.test(c)).length;
    assert(us >= 50 && uk >= 20 && ca >= 10 && au >= 8, 'market mix wrong: US=' + us + ' UK=' + uk + ' CA=' + ca + ' AU=' + au);
  });

  ok('R31 OSM coverage: EVERY rotation niche maps to an Overpass query (no dead map cycles)', () => {
    const unmapped = ap.ROTATION_NICHES.filter((n) => !ov31.buildQuery(n, 'Test City'));
    assert.deepStrictEqual(unmapped, [], 'niches with no OSM mapping: ' + unmapped.join(' | '));
  });

  ok('R31 OSM cadence: every 2nd cycle by default (OSM_EVERY), was every 3rd', () => {
    assert(ap.OSM_EVERY === 2, 'OSM_EVERY default must be 2, got ' + ap.OSM_EVERY);
  });

  ok('R31 follow-up selection: exactly-once-pitched + overdue + has email — nothing else', () => {
    const today = '2026-10-12';
    const mk = (o) => Object.assign({ status: 'Outreach Sent', pitchHistory: [{ plan: 'plan1' }], email: 'a@b.com', nextFollowUpDate: '2026-10-01' }, o);
    const due = mk({ id: 'due' });
    const picked = ap.pickFollowUpTargets([
      due,
      mk({ id: 'future', nextFollowUpDate: '2027-01-01' }),
      mk({ id: 'twice', pitchHistory: [{}, {}] }),
      mk({ id: 'never-pitched', pitchHistory: [] }),
      mk({ id: 'no-email', email: '' }),
      mk({ id: 'wrong-status', status: 'Review Needed' }),
      mk({ id: 'no-date', nextFollowUpDate: undefined }),
    ], today);
    assert.deepStrictEqual(picked.map(l => l.id), ['due'], 'selection picked: ' + picked.map(l => l.id).join(','));
  });

  ok('R31 follow-up copy: variant-aware, honest, signed by Evan, compliance left to the send path', () => {
    const fast = em31.followUpMessage({ contactPerson: 'John Smith', companyName: 'Armour Roofing', outreachVariant: 'A-speed', ttfbMs: 3400, niche: 'Roofing', location: 'Tampa, FL' });
    assert(fast.subject.includes('Armour Roofing'), 'speed subject must name the company');
    assert(fast.body.includes('3.4s'), 'speed follow-up must cite the MEASURED load time');
    const noMeasure = em31.followUpMessage({ companyName: 'X', outreachVariant: 'A-speed', ttfbMs: null });
    assert(!/[0-9.]+s on mobile/.test(noMeasure.body.replace(/— when I checked[^.]*\./, '')) || !noMeasure.body.includes('NaN'), 'no fabricated timing');
    const ai = em31.followUpMessage({ companyName: 'Stay Dry', outreachVariant: 'B-ai', niche: 'Roofing', location: 'Brisbane, Australia' });
    assert(ai.body.includes('AEO audit'), 'ai follow-up must offer the AEO audit');
    for (const m of [fast, ai]) {
      assert(m.body.includes('Evan') && m.body.includes('bespoke-hq.com'), 'follow-up must carry the Evan sign-off');
      assert(!/reply\s*stop/i.test(m.body), 'compliance footer is appended at send time — must not be baked in');
    }
  });

  await okAsync('R31 source tagging: leads carry source through createLead (map filter depends on it)', async () => {
    const L = db31.createLead({ companyName: 'OSM Tagged Co', website: 'https://osmtagged.example.com', niche: 'Roofing', location: 'Tampa, FL', source: 'osm', leadScore: 80, leadTier: 'HOT' });
    assert(L.source === 'osm', 'source not persisted through createLead');
    const back = db31.getLeads().find(l => l.id === L.id);
    assert(back && back.source === 'osm', 'source lost on read-back');
  });

  ok('R31 console: map filter + copy shipped', () => {
    const h = fs.readFileSync(path.join(ROOT, 'public/console.html'), 'utf8');
    assert(h.includes("if (l.source !== 'osm') continue;"), 'pinData OSM-only filter missing');
    assert(h.includes('OpenStreetMap finds only'), 'map toolbar copy missing');
    assert(h.includes('every 2nd autopilot cycle'), 'empty-state copy missing');
  });
}

console.log(`\n══════════ RESULT: ${passed} passed, ${failed} failed ══════════`);
process.exit(failed ? 1 : 0);

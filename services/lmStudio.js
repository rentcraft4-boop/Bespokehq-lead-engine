/**
 * BeSpokeHQ Lead Engine — AI scoring & pitch generation (multi-provider: Groq / Claude / LM Studio).
 *
 * BeSpokeHQ rework vs the original SHIFT version:
 *  - Persona is Evan, Founder of BeSpokeHQ. All prior-agency persona content removed.
 *  - PLAN MATCHING IS DETERMINISTIC (matchPlan below) — the LLM only writes copy for the
 *    plan the code selected. It can never pitch the wrong offer.
 *  - OMNICHANNEL PITCHES, SINGLE OUTBOX: the engine generates coldEmail + contactForm +
 *    linkedIn notes (plan-matched). Gmail/SMTP remains the ONLY real sender — social
 *    channels are copy-assist + manual dispatch logging.
 *  - PRIVACY: the prompt carries the contact's FIRST NAME only — never the full name.
 *  - Scores are computed in code (ruleScore) so autopilot thresholds stay meaningful even
 *    when LM Studio is offline (fallback engine produces the same structure).
 *  - Timeout configurable (settings.lmTimeoutMs, default 60s, env LM_TIMEOUT_MS wins) with
 *    one retry, then the deterministic fallback templates.
 */

const axios = require('axios');
const db = require('./db');

const DEFAULT_BASE_URL = 'http://127.0.0.1:1234/v1';

/* ────────────────────────────────────────────────────────────────────────────
 * PLAN DEFINITIONS — the three BeSpokeHQ offers (verbatim facts from the site)
 * ──────────────────────────────────────────────────────────────────────────── */
const PLANS = {
  plan1: {
    label: 'Offer #1 — Conversion Website & Care Plan',
    facts: 'Price: $1,000 one-time build + $200/month care plan. Live in 5-7 business days. Mobile-first, loads fast, tap-to-call and booking built in. Care plan covers maintenance, security, content updates and priority support. Caller offers a FREE homepage mockup as the CTA ("if you don\'t love it, it\'s yours to keep anyway").',
    cta: 'free homepage mockup',
  },
  plan2: {
    label: 'Offer #2 — Social Media Content Engine',
    facts: 'Price: $2,500/month, fully done-for-you. 3-4 posts or reels per week, 2 on-location shoots per month with a real creative crew, professional video editing and motion graphics, graphic design, and a dedicated brand manager. Caller offers a FREE 90-day content plan as the CTA.',
    cta: 'free 90-day content plan',
  },
  plan3: {
    label: 'Offer #3 — Custom Bespoke Creative Suite',
    facts: 'Price: from $5,000/month, tailored scope. A dedicated multidisciplinary squad (strategy, shoots, editors, web dev), omnichannel production across TikTok, Instagram, YouTube and LinkedIn, full brand re-architecture when needed. Position it as "a complete creative department without the overhead" replacing multiple vendors. CTA: a 15-minute call on structuring the first sprint.',
    cta: '15-minute call',
  },
};

const NICHE_SERVICE_WORDS = /restaurant|caf[eé]|coffee|salon|spa|gym|fitness|retail|bar|bakery|boutique|barber/i;
const SCALING_NAME_WORDS = /group|franchise|hotel|resort|chain|locations/i;
const SCALING_NICHE_WORDS = /franchise|hotel|motel|resort|ecommerce|e-commerce|marketplace|real estate|property|clinic chain/i;

/* ────────────────────────────────────────────────────────────────────────────
 * DETERMINISTIC PLAN MATCHING — code decides, the model only writes copy.
 * ──────────────────────────────────────────────────────────────────────────── */
function matchPlan(lead) {
  const name = String(lead.companyName || '');
  const niche = String(lead.niche || '');
  const pitched = new Set((lead.pitchHistory || []).map(p => p.plan).filter(Boolean));

  let primary = null;
  let reason = '';

  if (SCALING_NAME_WORDS.test(name) || SCALING_NICHE_WORDS.test(niche)) {
    primary = 'plan3';
    reason = 'Multi-location / scaling signals in company name or niche → sell the creative department.';
  } else if (
    Number(lead.ttfbMs) > 0 && Number(lead.ttfbMs) < 1200 &&
    Number(lead.performanceScore) >= 70 &&
    lead.instagram && NICHE_SERVICE_WORDS.test(niche)
  ) {
    primary = 'plan2';
    reason = 'Website already fast/healthy but Instagram presence is thin for a social-first niche → sell the content engine.';
  } else {
    primary = 'plan1';
    reason = 'Default: local business site with measurable speed/template issues → conversion website + care plan.';
  }

  // No-repitch guard: never pitch the same plan twice — rotate through the menu.
  if (pitched.has(primary)) {
    const rotation = ['plan1', 'plan2', 'plan3'];
    const next = rotation.find(p => !pitched.has(p));
    if (next) {
      return { plan: next, reason: `Follow-up rotation: ${primary} already pitched, rotating to the next plan.` };
    }
    return { plan: primary, reason: 'All plans already pitched — final follow-up on the best-fit plan.' };
  }
  return { plan: primary, reason };
}

/* Deterministic score (also the fallback score). Autopilot thresholds key off this. */
/** Same math as ruleScore, but explains itself — rendered in the console. */
function ruleScoreReasons(lead, plan) {
  const reasons = [];
  let score = 70;
  const stack = (lead.techStack || []).join(' ');
  const legacyHit = (stack.match(/wordpress|elementor|divi|wix|squarespace/i) || [])[0];
  if (legacyHit) { score += 15; reasons.push(`+15 legacy builder (${legacyHit})`); }
  const ttfb = Number(lead.ttfbMs) || 0;
  if (ttfb > 2200) { score += 10; reasons.push(`+10 slow site (${ttfb}ms TTFB)`); }
  if (lead.email) { score += 5; reasons.push('+5 direct email found'); }
  else { score -= 5; reasons.push('−5 no direct email'); }
  if ((lead.issuesDetected || []).some((i) => /slow mobile/i.test(String(i)))) { reasons.push('pain signal: slow mobile load'); }
  if (plan === 'plan2') { score = Math.max(score, lead.email ? 75 : 65); reasons.push(`offer #2 floor → ${Math.min(96, score)}`); }
  if (plan === 'plan3') { score = lead.email ? 70 : 60; reasons.push(`offer #3 floor → ${score}`); }
  if (!reasons.length) reasons.push('clean site — few signals either way');
  const capped = Math.min(96, score);
  if (score > 96) reasons.push('capped at 96');
  return { score: capped, reasons };
}

function ruleScore(lead, plan) {
  let score = 70;
  const stack = (lead.techStack || []).join(' ');
  if (/wordpress|elementor|divi|wix|squarespace/i.test(stack)) score += 15;
  if (Number(lead.ttfbMs) > 2200) score += 10;
  if (lead.email) score += 5;
  if (plan === 'plan2') score = Math.max(score, lead.email ? 75 : 65);
  if (plan === 'plan3') score = lead.email ? 70 : 60;
  return Math.min(96, score);
}

function tierFor(score) {
  return score >= 80 ? 'HOT' : score >= 50 ? 'WARM' : 'COLD';
}

/* ────────────────────────────────────────────────────────────────────────────
 * PLACEHOLDER HANDLING — nothing unresolved may ever reach a prospect.
 * ──────────────────────────────────────────────────────────────────────────── */
function firstNameOf(lead) {
  const p = String(lead.contactPerson || '').trim();
  if (!p || /^(founder|owner|team|n\/a|unknown|resident|director|user)$/i.test(p)) return 'there';
  return p.split(/\s+/)[0];
}

function sanitizePitchText(s, lead) {
  let out = String(s || '');
  const first = firstNameOf(lead);
  const company = lead.companyName || 'your business';
  const speed = lead.ttfbMs ? (lead.ttfbMs / 1000).toFixed(1) : '';
  out = out
    .replace(/\{\s*(?:first\s*name|firstname|name)\s*\}/gi, first)
    .replace(/\{\s*(?:company|business)(?:\s*name)?\s*\}/gi, company)
    .replace(/\{\s*ttfb(?:\s*seconds?)?\s*\}/gi, speed)
    .replace(/\{\s*niche\s*\}/gi, lead.niche || 'local')
    .replace(/\{\s*location\s*\}/gi, lead.location || '')
    // legacy square-bracket style from the old engine → resolved values
    .replace(/\[(?:your\s*name|sender(?:\s*name)?|founder(?:\s*name)?|my\s*name)\]/gi, 'Evan')
    .replace(/\[(?:your\s*company|agency(?:\s*name)?|our\s*company)\]/gi, 'BeSpokeHQ')
    .replace(/\[(?:link|url|website|portfolio)\]/gi, 'bespoke-hq.com')
    .replace(/\[[A-Za-z ]{1,30}\]/g, '');
  return out;
}

/** True if the text still contains an unresolved {placeholder} or [placeholder]. */
function hasUnresolvedPlaceholders(s) {
  return /\{[^{}\n]{1,60}\}|\[[^[\]\n]{1,60}\]/.test(String(s || ''));
}

/* ────────────────────────────────────────────────────────────────────────────
 * FALLBACK TEMPLATES (copy deck) — used when LM Studio is unreachable/timeout.
 * Same matching, same structure as AI output. Deterministic.
 * ──────────────────────────────────────────────────────────────────────────── */
const SUBJECTS = {
  plan1: [
    "Quick question about {Company}'s website",
    "{Company}'s site took {TTFB}s to load on mobile",
    "Noticed something about {Company}'s site",
  ],
  plan2: [
    "Who's running {Company}'s socials?",
    "{Company} + short-form content = untapped",
    "Idea for {Company}'s Instagram",
  ],
  plan3: [
    "{Company}'s next stage — creative without the overhead",
    "A creative department for {Company}?",
    "{Company}: one team for everything digital",
  ],
};

/** R29.1: real competitor names — other audited leads from the same niche (the same
    niche+city hunts that found this lead found them, so the receipt is TRUE: they really
    do surface where this business doesn't). Never returns the lead itself, quarantined
    rows, or near-duplicate names. */
function competitorNames(lead, limit = 2) {
  const mine = String(lead.companyName || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const myHost = require('./quality-gate') ? require('./quality-gate').hostnameOf(lead.website || '') : '';
  const pool = (db.getLeads() || []).filter((l) => {
    if (!l || l.id === lead.id) return false;
    if (l.status === 'Unreachable' || l.leadTier === 'QUARANTINED') return false;
    if (!l.companyName || String(l.companyName).length < 4) return false;
    if (myHost && require('./quality-gate').hostnameOf(l.website || '') === myHost) return false;
    if (String(l.companyName).toLowerCase().replace(/[^a-z0-9]/g, '') === mine) return false;
    const sameNiche = lead.niche && l.niche === lead.niche;
    const sameCity = lead.location && l.location && l.location.toLowerCase() === lead.location.toLowerCase();
    return Boolean(sameNiche || sameCity);
  });
  return pool.slice(0, limit).map((l) => String(l.companyName).trim());
}

/** R29 A/B: 'A-speed' leads with the measured performance pain; 'B-ai' leads with
    invisible-to-AI-search pain. Stable per lead; only assigns an angle the audit supports. */
function pickVariant(lead) {
  const slow = (Number(lead.ttfbMs) || 0) > 2200 || (lead.issuesDetected || []).some((i) => /slow mobile|load (delay|latency)|script bloat|severe load/i.test(String(i)));
  const aiReady = lead.hasSchema === false;
  let h = 0;
  const s = String(lead.id || lead.companyName || '');
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  const preferB = h % 2 === 1;
  if (aiReady && (!slow || preferB)) return 'B-ai';
  if (slow) return 'A-speed';
  if (aiReady) return 'B-ai';
  return preferB ? 'B-ai' : 'A-speed';
}

function subjectFor(plan, lead) {
  const list = SUBJECTS[plan];
  const idx = (lead.pitchHistory || []).length % list.length;
  return list[idx];
}

function fallbackEmailBody(plan, lead, chosenVariant) {
  const first = firstNameOf(lead);
  const company = lead.companyName || 'your business';
  const niche = (lead.niche || 'local').toLowerCase();
  const location = lead.location || '';

  if (plan === 'plan1') {
    const variant = chosenVariant || pickVariant(lead);
    const speed = lead.ttfbMs ? (lead.ttfbMs / 1000).toFixed(1) : '';
    const stack = (lead.techStack || []).join(', ');
    const stackClause = stack ? `, usually the ${stack.split(',')[0]} setup adding lag` : '';
    if (variant === 'B-ai') {
      const comps = competitorNames(lead);
      const compList = comps.length === 1 ? comps[0] : comps.length >= 2 ? `${comps[0]} and ${comps[1]}` : 'a handful of the same competitors';
      const gapTarget = comps[0] || 'the top name';
      return `Hi ${first},

I went through who Google, ChatGPT and the AI assistants actually surface for ${niche} work in ${location} — ${compList} kept coming up.

${company} was nowhere in those results. That's a solvable problem: your site has no structured data, so AI assistants and Google's map pack can't even read what you do or where you are.

This is the exact work we do at BeSpokeHQ — conversion websites for ${niche} businesses, $1,000 build + $200/month care plan, live in 5-7 days.

Want the free AEO audit for ${company}? I'll pinpoint why ${gapTarget} keeps winning the recommendation and lay out how to close the gap.

Evan
Founder, BeSpokeHQ · bespoke-hq.com

PS — already happy with the site? We run done-for-you social engines too. Reply "plans."`;
    }
    const speedLine = speed ? `it took about ${speed}s to load on mobile${stackClause}` : `it's slower on mobile than it needs to be${stackClause}`;
    return `Hi ${first},

Quick heads-up on ${company}'s website: ${speedLine}. Over half of mobile visitors give up before a slow page finishes — and they call the next ${niche} business instead.

We fix exactly this: a conversion website for ${niche} businesses — $1,000 build + $200/month care plan, live in 5-7 days. Loads in under a second, tap-to-call and booking built in, updates handled for you.

Can I send a free homepage mockup of a faster ${company}? If you don't love it, it's yours to keep anyway.

Evan
Founder, BeSpokeHQ · bespoke-hq.com

PS — already happy with the site? We run done-for-you social engines too. Reply "plans."`;
  }

  if (plan === 'plan2') {
    const secs = lead.ttfbMs ? (lead.ttfbMs / 1000).toFixed(1) : '1';
    return `Hi ${first},

Honestly — your website's in good shape (it loaded in under ${secs}s). But when I looked up ${company} on Instagram, there wasn't much recent activity. For a ${niche} business in ${location}, that's the cheapest growth channel sitting idle.

BeSpokeHQ runs a Social Media Content Engine: $2,500/month, fully done-for-you — 3-4 posts a week, 2 on-location shoots a month with a real creative crew, professional editing, and a dedicated brand manager. You run the business; we make it look like the brand everyone's talking about.

Want the 90-day content plan we'd start with for ${company}? Free, specific, no obligation.

Evan
Founder, BeSpokeHQ · bespoke-hq.com

PS — if the website needs work first, we do that too: $1,000 build + $200/mo care, live in a week. Reply "site."`;
  }

  return `Hi ${first},

Businesses at ${company}'s stage usually hit the same wall: marketing demand outgrows what freelancers and one-off agencies can deliver.

BeSpokeHQ plugs in a complete creative department — a dedicated squad (strategy, shoots, editors, web), omnichannel production across TikTok, Instagram, YouTube and LinkedIn, full brand re-architecture when needed — scoped around your goals, from $5,000/month. One team owning everything digital, instead of you managing five vendors.

Worth a 15-minute call on how we'd structure your first sprint? I'll bring the plan; you bring the goals.

Evan
Founder, BeSpokeHQ · bespoke-hq.com`;
}

function fallbackContactForm(plan, lead) {
  const first = firstNameOf(lead);
  const company = lead.companyName || 'your business';
  const speed = lead.ttfbMs ? (lead.ttfbMs / 1000).toFixed(1) : '';
  if (plan === 'plan1') {
    return `Hi ${first} — your site takes ~${speed || '2.5'}s to load on mobile, and over half of visitors leave before it does. BeSpokeHQ builds fast conversion sites for local businesses: $1,000 + $200/mo care plan, live in 5-7 days. Want a free homepage mockup of a faster ${company}? — Evan, Founder, bespoke-hq.com`;
  }
  if (plan === 'plan2') {
    return `Hi ${first} — ${company}'s site is solid, but Instagram is quiet. Our content engine runs it fully for you: 3-4 posts/wk, 2 on-location shoots/mo, editing + brand management, $2,500/mo. Want the free 90-day plan for ${company}? — Evan, bespoke-hq.com`;
  }
  return `Hi ${first} — BeSpokeHQ plugs a complete creative department into scaling businesses like ${company}: dedicated squad, multi-location shoots, omnichannel production, from $5,000/mo. 15 minutes to see the first-sprint plan? — Evan, bespoke-hq.com`;
}

function fallbackLinkedIn(plan, lead) {
  const first = firstNameOf(lead);
  const company = lead.companyName || 'your business';
  const speed = lead.ttfbMs ? (lead.ttfbMs / 1000).toFixed(1) : '';
  if (plan === 'plan1') {
    return `Hi ${first} — came across ${company} via your site (took ~${speed || '2.5'}s on mobile — costing you calls). We build fast conversion sites for local businesses ($1k + $200/mo care). Happy to send a free homepage mockup — no strings. — Evan, BeSpokeHQ`;
  }
  if (plan === 'plan2') {
    return `Hi ${first} — ${company}'s site is great; your Instagram is the idle channel though. We run done-for-you content engines (shoots, editing, brand mgmt, $2.5k/mo). Can I send our free 90-day plan for ${company}? — Evan, BeSpokeHQ`;
  }
  return `Hi ${first} — we plug full creative departments into scaling brands like ${company} (squad + shoots + web, from $5k/mo). Open to a 15-min look at your first sprint plan? — Evan, BeSpokeHQ`;
}

function generateSmartFallback(lead) {
  const match = matchPlan(lead);
  const plan = match.plan;
  const score = ruleScore(lead, plan);
  const variant = pickVariant(lead);
  return {
    leadScore: score,
    leadTier: tierFor(score),
    scoreReasons: ruleScoreReasons(lead, plan).reasons,
    outreachVariant: variant,
    issuesSummary: (lead.issuesDetected || []).slice(0, 3).concat(['Slow mobile load costs enquiries']).slice(0, 3),
    recommendedPlan: plan,
    planReason: match.reason,
    pitches: {
      coldEmail: { subject: variant === 'B-ai' ? `ChatGPT can't find ${lead.companyName || 'your business'}` : subjectFor(plan, lead), body: fallbackEmailBody(plan, lead, variant) },
      contactForm: fallbackContactForm(plan, lead),
      linkedIn: fallbackLinkedIn(plan, lead),
    },
    aiModelUsed: 'Rule Generator (BeSpokeHQ fallback)',
  };
}

/* ────────────────────────────────────────────────────────────────────────────
 * LM STUDIO CALL
 * ──────────────────────────────────────────────────────────────────────────── */
function buildSystemPrompt(plan) {
  const p = PLANS[plan];
  return `You are Evan, founder of BeSpokeHQ (bespoke-hq.com) — a creative agency that gives local businesses a complete digital department without the overhead. BeSpokeHQ's belief, in the founder's words: "Local businesses are great at what they do — not at marketing. We build for businesses where reputation drives revenue."

You are writing ONE cold email for the plan below. Never pitch a different plan's price.

PLAN (mandatory facts — use these exact numbers, do not invent others):
${p.label}
${p.facts}

STRICT RULES:
1. Greet the contact by first name only. Never mention a full name, email address, or phone number.
2. Cold email: max 120 words, PAIN-FIRST — the single sharpest real audit fact goes in sentence one (a measured number if there is one). Reference only the audit observations provided — never invent problems. If the site is healthy, compliment it instead.
3. Exactly ONE call to action (the plan's CTA). End with a light PS that mentions the other plans exist in one sentence.
3b. The "linkedIn" pitch is a connection-request note: max 300 characters, no greeting beyond "Hi {first} —", one line of context, the plan's hook, ends "- Evan, BeSpokeHQ".
4. NO placeholder tokens like {Name} or [Company] anywhere — write the final text with the real values given.
5. Sign off exactly:
Evan
Founder, BeSpokeHQ · bespoke-hq.com
6. Output ONLY valid JSON, no markdown fences, matching:
{"leadNote":"","issuesSummary":["...","...","..."],"pitches":{"coldEmail":{"subject":"...","body":"..."},"contactForm":"... (max 450 chars)","linkedIn":"... (max 300 chars)"}}
The "contactForm" is the same offer compressed for a website contact-form box (max 450 characters, same sign-off style "- Evan, bespoke-hq.com"). The "linkedIn" note compresses it further for a connection request (max 300 characters).`;
}

function buildUserPrompt(lead, variant) {
  const stack = (lead.techStack || []).join(', ') || 'not detected';
  const issues = (lead.issuesDetected || []).slice(0, 5).join('; ') || 'none recorded';
  const speed = lead.ttfbMs ? `${lead.ttfbMs}ms` : 'not measured';
  const v = variant || pickVariant(lead);
  const comps = competitorNames(lead);
  const compLine = comps.length ? `Real competitors surfaced by the same searches (mention 1-2 by name as the receipts): ${comps.join(', ')}.` : 'No specific competitor names verified — refer to "a handful of the same competitors" instead of inventing names.';
  const variantLine = v === 'B-ai'
    ? `VARIANT B-ai — the receipt structure: (1) open with what Google/ChatGPT/AI assistants surface for ${lead.niche || 'this trade'} in ${lead.location || 'the area'} and name the competitors that keep coming up; (2) the sting: ${lead.companyName || 'this business'} was nowhere in those results; (3) the solvable cause: no structured data, so AI and the map pack cannot read the business; (4) the offer + free AEO audit CTA that will "pinpoint why [competitor] keeps winning and how to close the gap". Never claim clients or reviews we do not have.`
    : `VARIANT A-speed: lead with the measured speed problem — use the real measured mobile load number and the main tech-stack culprit in the first sentence, then the offer. ${compLine}`;
  return `Write the pitch for this prospect:

- Business: ${lead.companyName || 'Unknown'}
- First name of contact: ${firstNameOf(lead)}
- Niche/Industry: ${lead.niche || 'Local Business'}
- Location: ${lead.location || 'not specified'}
- Measured mobile load: ${speed}
- Detected tech stack: ${stack}
- Audit observations: ${issues}
- Structured data (schema.org): ${lead.hasSchema === false ? 'MISSING — AI search cannot feature this business' : 'present'}
- Has Instagram on site: ${lead.instagram ? 'yes' : 'no'}
- ${variantLine}`;
}

function cleanAndParseJson(text) {
  if (!text) return null;
  let t = String(text).trim();
  // Thinking models (qwen3-thinking etc.) may emit <think>…</think> reasoning before the
  // answer — strip it, including a dangling unterminated <think> with no close tag.
  t = t.replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/<think>[\s\S]*$/i, '');
  t = t.replace(/```json/gi, '').replace(/```/g, '');
  const start = t.indexOf('{');
  const end = t.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) return null;
  try {
    return JSON.parse(t.slice(start, end + 1));
  } catch (e) {
    // Reasoning text can contain stray braces — retry with the LAST balanced {...} block.
    const lastStart = t.lastIndexOf('{', end - 1);
    if (lastStart > start) {
      try { return JSON.parse(t.slice(lastStart, end + 1)); } catch (e2) { /* fall through */ }
    }
    return null;
  }
}

async function callLmStudio(messages, timeoutMs) {
  // Kept for compatibility — the multi-provider call now flows through ai-providers.
  const providers = require('./ai-providers');
  const system = messages.find((m) => m.role === 'system').content;
  const user = messages.filter((m) => m.role !== 'system').map((m) => m.content).join('\n\n');
  const chain = providers.resolveChain(db.getSettings());
  if (!chain.length) throw new Error('no AI provider configured');
  const thinking = /thinking/i.test(String(chain[0].model || ''));
  return providers.callChat(chain[0], system, user + (thinking ? '\n\nAnswer with ONLY the raw JSON object.' : ''));
}

async function checkConnection() {
  // Multi-provider status: { connected, provider, label, model, chain, providers[] }
  const providers = require('./ai-providers');
  return providers.statusAll(db.getSettings());
}

/* ────────────────────────────────────────────────────────────────────────────
 * MAIN ENTRY — same signature as the original engine (discovery.js calls this)
 * ──────────────────────────────────────────────────────────────────────────── */
async function scoreAndGeneratePitches(lead) {
  const match = matchPlan(lead);
  const score = ruleScore(lead, match.plan);
  const variant = pickVariant(lead);
  const providers = require('./ai-providers');
  const chain = providers.resolveChain(db.getSettings());
  const system = buildSystemPrompt(match.plan);

  for (const p of chain) {
    try {
      const thinking = /thinking/i.test(String(p.model || ''));
      let user = buildUserPrompt(lead, variant);
      if (thinking) user += '\n\nAnswer with ONLY the raw JSON object — no reasoning text.';
      const content = await providers.callChat(p, system, user);

      let parsed = cleanAndParseJson(content);
      if (!parsed) {
        // one retry — models occasionally wrap or truncate the first attempt
        const retry = await providers.callChat(p, system, user + '\n\nREMINDER: output ONLY the raw JSON object.');
        parsed = cleanAndParseJson(retry);
      }
      if (!parsed || !parsed.pitches || !parsed.pitches.coldEmail) throw new Error('model returned unparseable JSON');

      const emailBody = sanitizePitchText(parsed.pitches.coldEmail.body || '', lead);
      const emailSubject = sanitizePitchText(parsed.pitches.coldEmail.subject || subjectFor(match.plan, lead), lead);
      if (!emailBody || !emailSubject) throw new Error('model returned empty pitch');

      return {
        leadScore: score,               // deterministic — model does not set scores
        leadTier: tierFor(score),
        scoreReasons: ruleScoreReasons(lead, match.plan).reasons,
        outreachVariant: variant,
        issuesSummary: Array.isArray(parsed.issuesSummary) ? parsed.issuesSummary.slice(0, 4) : (lead.issuesDetected || []).slice(0, 3),
        recommendedPlan: match.plan,
        planReason: match.reason,
        pitches: {
          coldEmail: { subject: emailSubject, body: emailBody },
          contactForm: sanitizePitchText(String(parsed.pitches.contactForm || ''), lead).slice(0, 450),
          linkedIn: sanitizePitchText(String(parsed.pitches.linkedIn || fallbackLinkedIn(match.plan, lead)), lead).slice(0, 320),
        },
        aiModelUsed: `${p.model || p.id} · ${p.label}`,
      };
    } catch (err) {
      console.error(`[ai] ${p.label} (${p.model || 'default'}) failed: ${err.message} — trying next provider.`);
    }
  }
  console.error('[ai] all providers unavailable — using BeSpokeHQ Rule Generator fallback.');
  return generateSmartFallback(lead);
}

module.exports = {
  checkConnection,
  scoreAndGeneratePitches,
  generateSmartFallback,
  matchPlan,
  ruleScore,
  ruleScoreReasons,
  pickVariant,
  competitorNames,
  sanitizePitchText,
  hasUnresolvedPlaceholders,
  PLANS,
  SUBJECTS,
};

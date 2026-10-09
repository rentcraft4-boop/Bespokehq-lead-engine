'use strict';
/* ────────────────────────────────────────────────────────────────────────────
   R28 QUALITY GATE — the single source of qualification truth.

   Every rule below is paid for by a real mistake we shipped to a real inbox:
   homework portals got pitches (study.com), NASA got "Rocket Thrust Equation",
   MLB got emailed TWICE, a mangled address bounced (…orgmake), Singapore
   physios leaked into a US/UK/CA/AU rotation. If a test ever fails here,
   the fixture it failed on is in test/rebrand.test.mjs — do not loosen the
   gate to make a test pass; add the counter-evidence instead.

   Layers (all must agree before an email can leave):
     1. isBusinessCandidate  — discovery-time shape gate (name + domain + geo)
     2. classifyLead         — same rules against a saved lead (second net)
     3. validateEmail        — syntax check (no more .orgmake bounces)
     4. hasMX                — real DNS MX lookup, cached, fail-closed
     5. canEmail             — the send-time bouncer: status, STOP list,
                               ledger dedupe (auto), syntax, MX
   ──────────────────────────────────────────────────────────────────────────── */

const dns = require('dns').promises;

/* ── 1. Domains that are never a local business's own site ── */
const BLOCKED_DOMAINS = [
  // search / social / video / community
  'google.', 'bing.com', 'yahoo.com', 'duckduckgo.', 'msn.', 'youtube.com', 'facebook.com',
  'instagram.com', 'linkedin.com', 'twitter.com', 'x.com', 'tiktok.com', 'pinterest.', 'reddit.com',
  'quora.com', 'nextdoor.', 'discord.', 'twitch.', 'threads.net', 'snapchat.',
  // homework / essays / Q&A / reference / journals
  'study.com', 'chegg.com', 'coursehero.com', 'numerade.com', 'brainly.', 'bartleby.com',
  'gradesfixer.com', 'sparknotes.', 'cliffsnotes.', 'enotes.', 'quizlet.', 'scribd.',
  'slideshare.', 'academia.edu', 'researchgate.', 'ssrn.', 'jstor.', 'sciencedirect.',
 'springer.', 'nature.com', 'sciencedaily.', 'iosrjournals.org', 'libretexts.', 'man7.org',
  'stackoverflow.', 'stackexchange.', 'github.com', 'gitlab.com', 'medium.com', 'substack.',
  'wordpress.com', 'blogspot.', 'wix.com', 'wikipedia.org', 'wikimedia.', 'wiktionary.',
  'merriam-webster.', 'dictionary.com', 'cambridge.org', 'britannica.', 'yourdictionary.',
  'vocabulary.com', 'wordnik.', 'kitchendemy.com', 'scienceinsights.', 'maweb.net',
  // news / media / lifestyle publishing
  'nytimes.com', 'washingtonpost.', 'wsj.com', 'bbc.co', 'theguardian.com', 'telegraph.co',
  'independent.co', 'dailymail.', 'thesun.', 'forbes.com', 'bloomberg.com', 'reuters.com',
  'apnews.com', 'cnn.com', 'foxnews.com', 'nbcnews.com', 'cbsnews.com', 'abcnews.',
  'usatoday.com', 'newsweek.', 'time.com', 'businessinsider.', 'buzzfeed.', 'npr.org',
  'aljazeera.', 'thisoldhouse.com', 'housebeautiful.', 'goodhousekeeping.', 'bhg.com',
  'thespruce.', 'hgtv.com', 'diynetwork.com', 'bobvila.com', 'familyhandyman.',
  // sports / entertainment / tickets
  'mlb.com', 'mlb.se', 'padres.com', 'revolutionsoccer.net', 'sjearthquakes.com', 'nfl.com',
  'nba.com', 'nhl.com', 'espn.com', 'mlssoccer.com', 'fifa.com', 'uefa.com', 'presidentscup.',
  'pgatour.com', 'imdb.com', 'rottentomatoes.', 'spotify.com', 'netflix.com', 'hulu.com',
  // marketplaces / retailers / brands (multinationals are not prospects)
  'amazon.', 'ebay.', 'newegg.com', 'walmart.com', 'target.com', 'bestbuy.com',
  'homedepot.com', 'lowes.com', 'aliexpress.', 'alibaba.', 'temu.', 'shein.', 'etsy.com',
  'wayfair.', 'overstock.', 'eldoradofurniture.com', 'dyson.co.uk', 'dyson.com', 'trane.com',
  'carrier.com', 'lennox.com', 'rheem.com', 'goodmanmfg.', 'autotrader.com',
  'autotrader.co.uk', 'cars.com', 'cargurus.', 'carvana.', 'vroom.com', 'autoscout24.',
  'autoexpress.', 'topgear.', 'caranddriver.', 'motortrend.', 'edmunds.', 'kbb.com',
  'autoblog.com', 'autozone.com', 'advanceautoparts.',
  // directories / aggregators / lead-gen middlemen (incl. where our salvage lives)
  'yelp.', 'tripadvisor.', 'yellowpages.', 'whitepages.', 'superpages.', 'manta.com',
  'bbb.org', 'angi.com', 'angieslist.com', 'homeadvisor.com', 'thumbtack.com', 'bark.com',
  'porch.com', 'houzz.', 'fixr.com', 'networx.', 'cmac.ws', 'localsearch.com',
  'chamberofcommerce.com', 'opencare.com', 'healthgrades.com', 'ratemds.com', 'vitals.com',
  'zocdoc.com', 'realself.com', 'justdial.com', 'indiamart.', 'sulekha.com', 'tradeindia.',
  'threebestrated.', 'thomsonlocal.', 'which.co.uk', 'yell.com', 'checkatrade.com',
  'trustatrader.com', 'mybuilder.com', 'ratedpeople.com', 'realtor.com', 'zillow.com',
  'trulia.', 'redfin.com', 'loopnet.com', 'crexi.com', 'rightmove.co', 'zoopla.co',
  'onthemarket.com', 'primelocation.com', 'restoreadvisor.com', 'trustbank.sg',
  // government / education / institutional
  'nasa.gov', 'nps.gov', 'usda.gov', 'noaa.gov', 'census.gov', 'irs.gov', 'usa.gov',
  'gov.uk', 'nhs.uk', 'europa.eu', 'un.org', 'who.int', 'harvard.edu', 'mit.edu',
  'stanford.edu', 'yale.edu', 'ebs.edu', 'ycdsb.ca', 'tcdsb.ca', 'naperville203.org',
  // national finance / insurance giants
  'thegeneral.com', 'geico.com', 'progressive.com', 'allstate.com', 'statefarm.com',
  'libertymutual.com', 'nationwide.com', 'usaa.com', 'aaa.com', 'dbs.com', 'ocbc.com',
  'uob.com', 'chase.com', 'bankofamerica.com', 'wellsfargo.com', 'citibank.',
  // nonprofits / foundations
  'nwf.org', 'arborday.org', 'redcross.org', 'unicef.org', 'wwf.org', 'sierraclub.',
  'nature.org', 'audubon.',
  // misc observed offenders
  'ecotree.green', 'skyteamaviation.com', 'onewebcare.com', 'winfinity.com.sg',
  'physiotherapy.org.sg', 'physioconnectlakeside.com', 'tractorjunction.com',
  'key.me', 'ifs.be', 'planetspark.in', 'centreabilio.ca', 'searchterms.com',
  'projectreal.gg', 'airbuild.in', 'strpropmanagement.com',
];

/* Institutional TLD suffixes — never a local trade business */
const BLOCKED_SUFFIXES = [
  '.gov', '.gov.uk', '.gov.au', '.gc.ca', '.edu', '.edu.au', '.edu.sg',
  '.ac.uk', '.ac.za', '.mil', '.org.sg', '.gov.sg', '.gob.mx',
];

/* Geo guard: engine works US / UK / CA / AU only. These ccTLDs leaked in. */
const ALLOWED_TLD_LABELS = new Set(['com', 'net', 'org', 'us', 'uk', 'ca', 'au', 'co', 'biz', 'info']);
const ALLOWED_COMPOUND = ['.co.uk', '.org.uk', '.com.au', '.net.au', '.org.au', '.co.nz'];

/* ── 2. Name-shape rules (evidence-derived) ── */
const JUNK_NAME_RULES = [
  { re: /\b\d+\+?\s+(plumbers|chiropractors|dentists|electricians|roofers|hvac|lawyers|attorneys|therapists|salons|clinics|movers|contractors|mechanics|builders|agents)\b/i, why: 'listicle count headline ("N plumbers in…")' },
  { re: /\[\s*20\d{2}\s*\]/, why: 'bracketed year — article headline' },
  { re: /\bstock (photo|image|footage|f)|royalty[- ]free|shutterstock|gettyimages/i, why: 'stock-photo page' },
  { re: /\b(investment trust|reit|holdings plc|index fund)\b/i, why: 'financial instrument, not a local business' },
  { re: /\b(kuala lumpur|jakarta|mumbai|delhi|bangalore|karachi|lahore|manila|hong kong|bangkok|shah alam|ho chi minh)\b/i, why: 'outside US/UK/CA/AU markets' },
  { re: /\bthis is a test\b|^test lead$|^test\s*\d*$/i, why: 'test row, not a business' },
  { re: /\bgratis\b/i, why: 'non-English portal wording' },
  { re: /\bnear me\b/i, why: 'SEO doorway page ("near me")' },
  { re: /local time/i, why: 'time-zone info page' },
  { re: /\bprices?\b|\bcost\b/i, why: 'price/article page' },
  { re: /best \d+|top \d+/i, why: 'listicle' },
  { re: /\bvs\.?\b/i, why: 'comparison article' },
  { re: /^what (is|are|do|does)\b|^who (is|was)\b|^why (is|do|does)\b|^how (to|do|does|much|many)\b/i, why: 'question/article page' },
  { re: /^find (a|an|the|out)\b|^find \w+ (in|near)\b/i, why: 'directory/search page' },
  { re: /^the (history|story|science|anatomy|role|characteristics|basics) of\b/i, why: 'educational article' },
  { re: /\b(equation|formula|calculator|worksheet|syllabus|textbook|lecture|assignment|homework|essay|quiz|exam)\b/i, why: 'academic content' },
  { re: /\b(guide|tutorial|tips|examples?|pictures|photos|images|wallpaper|meaning|definition|alternatives|coupon|promo code|deals?|discount|review s?\b)/i, why: 'content/article page' },
  { re: /\blocator\b|\bjobs\b|\bhiring\b|\bcareers?\b|\bsalary\b|\binternship/i, why: 'jobs/locator page' },
  { re: /\bthrust\b|\bphysics\b|\bkinetic\b|\bmolecule|\becosystem|\bphotosynthesis\b/i, why: 'science topic, not a business' },
  { re: /\bsingapore\b|\bmalaysia\b|\bindia\b|\bdubai\b/i, why: 'outside US/UK/CA/AU markets' },
  { re: /\blyrics\b|\bfull movie|\bwatch online|\bstream(ing)? free/i, why: 'entertainment page' },
  { re: /^home$/i, why: 'generic "Home" title' },
  { re: /^untitled|^new page|^welcome to our website$/i, why: 'placeholder title' },
  { re: /^personal$|^general$|^services$|^solutions$|^imports$|^answers$|^resolved?$/i, why: 'generic single-word non-name' },
  { re: /^\(?\d+[\.\)]?$/, why: 'numeric fragment as name' },
  { re: /^(update|apply|contact|fees|login|sign in|register)\b/i, why: 'app/portal UI page' },
  { re: /\b(wattage|battery signal|driver download|user manual|refresh rate|error fix)\b/i, why: 'support/how-to content' },
];
const ALLCAPS_FILE = /^[A-Z0-9_]{8,}$/;
const BIZ_HINT = /(plumb|roof|electric|electrical|hvac|air.?cond|heating|cooling|landscap|lawn|garden|tree (service|care|removal)|contract|remodel|renovat|construction|builder|moving|movers|storage|locksmith|pest control|exterminat|clean\w*|maid|paint\w*|garage door|fence|deck|patio|paving|concrete|gutter|solar|drywall|flooring|tile|carpent|handyman|excavat|demolition|junk removal|trucking|delivery|courier|auto ?repair|mechanic|transmission|\btire|body shop|detailing|\btow\b|windshield|dental|dentist|chiropract|physio|physical therapy|med ?spa|botox|aesthetic|dermatolog|salon|\bspa\b|barber|massage|tattoo|\bvet\b|groom|attorney|lawyer|law firm|injury|solicitor|account|bookkeep|tax service|insur|realty|property (management|maintenance)|restoration|water damage|pressure wash|handy|repair|septic|chimney|sprinkler|irrigation|pool service|wellness|clinic)/i;
const CORPORATE_SUFFIX = /\b(llc|l\.l\.c\.?|ltd|limited|inc\.?|corp|corporation|company|co\.|group|partners|enterprises?|associates|industries|holdings)\b/i;

/* ── hostname helpers ── */
function hostnameOf(url) {
  try { return new URL(url).hostname.replace(/^www\./, '').toLowerCase(); } catch (e) { return ''; }
}
function tldLabel(hostname) {
  const h = hostname.replace(/\.$/, '');
  for (const c of ALLOWED_COMPOUND) if (h.endsWith(c)) return c.slice(1);
  return h.split('.').pop() || '';
}

/* ── layer 1+2: classification ── */
function classifyCandidate({ name, url, snippet = '', market = '' }) {
  const n = String(name || '').trim();
  const host = hostnameOf(url);
  if (!n || n.length < 3) return { ok: false, reason: 'name too short to be a business (' + (n || 'empty') + ')' };
  if (ALLCAPS_FILE.test(n) && n.includes('_')) return { ok: false, reason: 'ALLCAPS filename shape, not a business name' };
  for (const r of JUNK_NAME_RULES) if (r.re.test(n)) return { ok: false, reason: r.why };

  const hostBlocked = isBlockedHost(host);
  if (hostBlocked) return { ok: false, reason: hostBlocked };

  const t = tldLabel(host);
  const compoundOK = ALLOWED_COMPOUND.some((c) => host.endsWith(c));
  if (t && !compoundOK && !ALLOWED_TLD_LABELS.has(t)) return { ok: false, reason: `geo leak — .${t} is outside US/UK/CA/AU rotation` };

  if (!BIZ_HINT.test(n) && !CORPORATE_SUFFIX.test(n)) {
    return { ok: false, reason: 'no local-business or corporate signal in name' };
  }
  return { ok: true, reason: '' };
}

function isBlockedHost(host) {
  if (!host) return null;
  for (const s of BLOCKED_SUFFIXES) if (host === s.slice(1) || host.endsWith(s)) return `institutional domain (${s})`;
  for (const d of BLOCKED_DOMAINS) {
    const bare = d.endsWith('.');
    if (bare ? host.includes(d.slice(0, -1)) : (host === d || host.endsWith('.' + d))) {
      return `non-business domain (${host})`;
    }
  }
  return null;
}

function classifyLead(lead) {
  return classifyCandidate({ name: lead.companyName, url: lead.website || '', market: lead.location || '' });
}

/* ── layer 3: email syntax ── */
const EMAIL_RE = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,24}$/;
function validateEmail(email) {
  const e = String(email || '').trim();
  if (!e) return { ok: false, reason: 'no email address' };
  if (!EMAIL_RE.test(e)) return { ok: false, reason: `malformed email address (${e})` };
  if (e.includes('..')) return { ok: false, reason: 'malformed email (consecutive dots)' };
  const dom = e.split('@')[1].toLowerCase();
  const blocked = isBlockedHost(dom);
  if (blocked) return { ok: false, reason: 'recipient domain is not a business: ' + blocked };
  return { ok: true, reason: '' };
}

/* ── layer 4: real MX lookup (cached, fail-closed, test-injectable) ── */
const mxCache = new Map();
let mxResolver = (domain) => dns.resolveMx(domain);
function setMxResolver(fn) { mxResolver = fn; mxCache.clear(); }

async function hasMX(email) {
  const e = String(email || '').trim().toLowerCase();
  const dom = e.includes('@') ? e.split('@')[1] : '';
  if (!dom || !dom.includes('.')) return false;
  if (mxCache.has(dom)) return mxCache.get(dom);
  let ok = false;
  try {
    const records = await Promise.race([
      mxResolver(dom),
      new Promise((_, rej) => setTimeout(() => rej(new Error('mx timeout')), 8000)),
    ]);
    ok = Array.isArray(records) && records.length > 0 && records.some((r) => r && r.exchange);
  } catch (err) {
    ok = false; // NXDOMAIN, timeout, no records → fail closed
  }
  mxCache.set(dom, ok);
  return ok;
}

/* ── layer 5: the send-time bouncer ──
   canEmail(lead, db, { auto }) → { ok, reason }
     auto=true  (autopilot): strict — ledger dedupe enforced
     auto=false (human send): ledger check skipped (human decision), rest enforced */
async function canEmail(lead, db, opts = {}) {
  const st = String(lead.status || '');
  if (['Unreachable', 'Stopped', 'Archived', 'Not Interested / Lost'].includes(st)) {
    return { ok: false, reason: `lead status is "${st}" — never emailable` };
  }
  const cls = classifyLead(lead);
  if (!cls.ok) return { ok: false, reason: 'quality gate: ' + cls.reason };
  if (lead.email && lead.email.trim()) {
    const v = validateEmail(lead.email);
    if (!v.ok) return { ok: false, reason: v.reason };
  } else {
    return { ok: false, reason: 'no email address on lead' };
  }
  // R28.5: exactly ONE follow-up is legitimate (markSent schedules +3d). What the
  // ledger forbids is a second COLD pitch — MLB got two. One pitch + one follow-up = cap.
  const touches = Array.isArray(lead.pitchHistory) ? lead.pitchHistory.length : 0;
  if (touches >= 2) {
    return { ok: false, reason: `already emailed ${touches} times — one pitch + one follow-up is the hard cap` };
  }
  const domain = hostnameOf(lead.website || '');
  if (opts.auto && domain && typeof db.isDomainStopped === 'function') {
    if (db.isDomainStopped(domain)) return { ok: false, reason: 'domain is on the STOP list' };
    if (typeof db.isDomainContacted === 'function' && db.isDomainContacted(domain)) {
      return { ok: false, reason: 'domain already in contacted ledger — never contact twice' };
    }
  }
  if (typeof db.isDomainStopped === 'function' && domain && db.isDomainStopped(domain)) {
    return { ok: false, reason: 'domain is on the STOP list' };
  }
  const mx = await hasMX(lead.email);
  if (!mx) return { ok: false, reason: `mail server lookup failed for ${String(lead.email).split('@')[1]} — dead or mistyped address` };
  return { ok: true, reason: '' };
}

module.exports = {
  BLOCKED_DOMAINS, BLOCKED_SUFFIXES, ALLOWED_TLD_LABELS, JUNK_NAME_RULES,
  hostnameOf, isBlockedHost, classifyCandidate, classifyLead,
  validateEmail, hasMX, canEmail, setMxResolver,
  _internal: { ALLCAPS_FILE, BIZ_HINT, CORPORATE_SUFFIX, tldLabel },
  R28: true,
};

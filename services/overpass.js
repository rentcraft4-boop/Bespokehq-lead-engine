'use strict';
/* ────────────────────────────────────────────────────────────────────────────
   R30 — OpenStreetMap Overpass harvest: find REAL businesses by trade + city,
   free, keyless, legal (ODbL — we credit OpenStreetMap contributors).

   The gold: businesses with NO website tag. They are invisible in search AND
   AI search — the exact profile that converts best for Offer #1, and they
   cannot be found by any search-engine crawler. Phone-first lane (they have
   no site → no email → the gate will never auto-email them; that's by design).

   Businesses WITH a website flow into the normal audit → score pipeline.
   ──────────────────────────────────────────────────────────────────────────── */

const axios = require('axios');
const db = require('./db');
const qualityGate = require('./quality-gate');

/* Engine niche names → OpenStreetMap tag filters (Overpass QL regex values). */
const NICHE_MAP = [
  { match: /plumb/i, filters: ['["craft"="plumber"]'] },
  { match: /hvac|air.?conditioning|heating|cooling|furnace/i, filters: ['["craft"="hvac"]', '["shop"="hvac"]', '["craft"="plumber"]'] },
  { match: /roof/i, filters: ['["craft"="roofer"]'] },
  { match: /electric/i, filters: ['["craft"="electrician"]'] },
  { match: /landscap|garden|tree|hardscap/i, filters: ['["craft"="gardener"]', '["craft"="tree_service"]', '["shop"="garden_centre"]'] },
  { match: /contract|remodel|renovat|construction|builder|handyman/i, filters: ['["craft"="carpenter"]', '["craft"="builder"]', '["craft"="handicraft"]', '["office"="construction_company"]'] },
  { match: /moving|storage/i, filters: ['["office"="moving_company"]', '["shop"="storage_rental"]'] },
  { match: /locksmith|security/i, filters: ['["craft"="locksmith"]'] },
  { match: /pest/i, filters: ['["craft"="pest_control"]'] },
  { match: /clean/i, filters: ['["craft"="cleaning"]', '["office"="cleaning_company"]'] },
  { match: /cafe|coffee|roaster|bakery/i, filters: ['["shop"="cafe"]', '["shop"="coffee"]', '["shop"="bakery"]', '["shop"="confectionery"]'] },
  { match: /paint|decorat/i, filters: ['["craft"="painter"]'] },
  { match: /pool/i, filters: ['["craft"="pool_maintenance"]', '["shop"="swimming_pool"]'] },
  { match: /med ?spa|botox|aesthetic|skin|beauty/i, filters: ['["shop"="beauty"]', '["leisure"="spa"]'] },
  { match: /dentist|dental/i, filters: ['["amenity"="dentist"]', '["healthcare"="dentist"]'] },
  { match: /physio|chiropract|wellness/i, filters: ['["healthcare"="physiotherapist"]', '["healthcare"="chiropractor"]'] },
  { match: /attorney|lawyer|law/i, filters: ['["office"="lawyer"]'] },
  { match: /real estate|realtor|estate agent|letting agent/i, filters: ['["office"="estate_agent"]'] },
  { match: /cpa|tax|account/i, filters: ['["office"="tax_advisor"]', '["office"="accountant"]'] },
  { match: /architect/i, filters: ['["office"="architect"]'] },
  { match: /auto ?repair|mechanic|auto service|MOT/i, filters: ['["shop"="car_repair"]'] },
  { match: /detailing|car wash/i, filters: ['["shop"="car_wash"]', '["shop"="car_repair"]'] },
  { match: /veterinary|vet\b|pet clinic/i, filters: ['["amenity"="veterinary"]'] },
  { match: /barber|hair|salon/i, filters: ['["shop"="hairdresser"]'] },
  { match: /massage|spa/i, filters: ['["shop"="massage"]', '["leisure"="spa"]'] },
];

/* Free, public Overpass endpoints (tried in order — live-probed Oct 2026:
   the official endpoint rate-limits aggressively, so we rotate across mirrors
   and pause between attempts. Any one healthy mirror completes the harvest.) */
const ENDPOINTS = (process.env.OVERPASS_ENDPOINTS ||
  'https://overpass-api.de/api/interpreter,https://overpass.kumi.systems/api/interpreter,https://maps.mail.ru/osm/tools/overpass/api/interpreter,https://overpass.private.coffee/api/interpreter')
  .split(',').map((s) => s.trim()).filter(Boolean);
const OVERPASS_UA = 'BeSpokeHQ-LeadEngine/3.5 (open-source; contact via bespoke-hq.com)';

/** Build the Overpass QL query for a niche + city ("Miami, FL" → "Miami"). */
function buildQuery(niche, location, limit) {
  const entry = NICHE_MAP.find((n) => n.match.test(niche || ''));
  if (!entry) return null;
  const city = String(location || '').split(',')[0].trim().replace(/"/g, '');
  if (!city) return null;
  const body = entry.filters
    .map((f) => `  node(area.a)${f}[name];\n  way(area.a)${f}[name];`)
    .join('\n');
  return `[out:json][timeout:25];\narea[name="${city}"]["boundary"="administrative"]->.a;\n(\n${body}\n);\nout center ${Math.min(60, Math.max(5, limit || 30))};`;
}

/** Run one Overpass query with endpoint fallback. Returns raw OSM elements. */
async function queryOverpass(ql) {
  const eps = process.env.OVERPASS_BASE_URL ? [process.env.OVERPASS_BASE_URL] : ENDPOINTS;
  let lastErr = null;
  for (let i = 0; i < eps.length; i++) {
    if (i > 0) await new Promise((r) => setTimeout(r, 1500)); // polite backoff between mirrors
    try {
      const res = await axios.post(eps[i], `data=${encodeURIComponent(ql)}`, {
        timeout: 40000,
        headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': OVERPASS_UA },
      });
      return Array.isArray(res.data && res.data.elements) ? res.data.elements : [];
    } catch (err) {
      lastErr = err;
      console.warn(`[overpass] ${eps[i]} failed (${err.response ? 'HTTP ' + err.response.status : err.message}) — trying next mirror`);
    }
  }
  throw lastErr || new Error('no Overpass endpoint configured');
}

/** Element (+tags) → normalized prospect record. */
function toRecord(el, location) {
  const t = el.tags || {};
  const addr = [t['addr:housenumber'], t['addr:street']].filter(Boolean).join(' ');
  return {
    osmId: `${el.type}/${el.id}`,
    name: String(t.name || '').trim(),
    phone: (t.phone || t['contact:phone'] || t['contact:mobile'] || '').trim(),
    email: (t.email || t['contact:email'] || '').trim(),
    website: (t.website || t['contact:website'] || '').trim(),
    street: addr,
    city: (t['addr:city'] || String(location || '').split(',')[0].trim() || '').trim(),
    lat: el.lat || (el.center && el.center.lat) || null,
    lon: el.lon || (el.center && el.center.lon) || null,
  };
}

/** Harvest OSM for a niche+city. Returns { withWebsite, noWebsite, query }. */
async function harvest({ niche, location, limit = 30 } = {}) {
  const ql = buildQuery(niche, location, limit);
  if (!ql) throw new Error(`No OpenStreetMap mapping for niche "${niche}" — add it to NICHE_MAP.`);
  const elements = await queryOverpass(ql);

  const seen = new Set();
  const recs = [];
  for (const el of elements) {
    const r = toRecord(el, location);
    if (!r.name || r.name.length < 3 || seen.has(r.osmId)) continue;
    seen.add(r.osmId);
    const cls = qualityGate.classifyCandidate({ name: r.name, url: r.website || '', market: location || '' });
    if (!cls.ok) continue; // same gate as everywhere else
    recs.push(r);
  }
  return {
    query: ql,
    withWebsite: recs.filter((r) => r.website),
    noWebsite: recs.filter((r) => !r.website),
  };
}

/** Honest scoring for a business with NO website at all (phone-first prospect). */
function noWebsiteScore(rec) {
  const score = Math.min(90, 70 + (rec.phone ? 15 : 0) + (rec.street ? 5 : 0));
  const reasons = ['+15 no website at all — invisible in search AND AI search'];
  if (rec.phone) reasons.push('+15 phone on file — call lane open');
  if (rec.street) reasons.push('+5 street address verified (OpenStreetMap)');
  return { score, reasons };
}

/** Create leads for no-website prospects. Dedupes on name+city against the DB. */
function createNoWebsiteLeads(records, { niche, location } = {}, cap = 5) {
  const existing = db.getLeads();
  const key = (n, c) => `${String(n || '').toLowerCase().replace(/[^a-z0-9]/g, '')}|${String(c || '').toLowerCase().replace(/[^a-z0-9]/g, '')}`;
  const known = new Set(existing.map((l) => key(l.companyName, l.location)));
  const created = [];
  for (const r of records.slice(0, cap + 10)) {
    if (created.length >= cap) break;
    const k = key(r.name, location);
    if (known.has(k)) continue;
    known.add(k);
    const { score, reasons } = noWebsiteScore(r);
    const lead = db.createLead({
      companyName: r.name,
      website: '', // no site — that IS the pitch
      niche: niche || 'Local Business',
      location: location || r.city,
      email: r.email || '',
      allEmails: r.email ? [r.email] : [],
      phone: r.phone || '',
      allPhones: r.phone ? [r.phone] : [],
      contactFormUrl: '',
      techStack: [],
      ttfbMs: null,
      performanceScore: null,
      issuesDetected: ['No website at all — invisible in Google, maps and AI search'],
      leadScore: score,
      leadTier: score >= 80 ? 'HOT' : 'WARM',
      scoreReasons: reasons,
      recommendedPlan: 'plan1',
      planReason: 'No website — pure Offer #1 play (build + care)',
      lat: (typeof r.lat === 'number' && isFinite(r.lat)) ? r.lat : null,
      lon: (typeof r.lon === 'number' && isFinite(r.lon)) ? r.lon : null,
      status: 'Review Needed',
      channelUsed: 'Phone / Call',
      notes: `OpenStreetMap listing${r.street ? ' · ' + r.street : ''} — no website found. Pitch = "you don't exist online; your competitors do." Phone-first: the quality gate will never auto-email this lead (it has no email) — call or find their email manually.© OpenStreetMap contributors (ODbL)`,
      source: 'osm',
    });
    created.push(lead);
  }
  return created;
}

module.exports = { buildQuery, queryOverpass, harvest, createNoWebsiteLeads, noWebsiteScore, NICHE_MAP, R30: true };

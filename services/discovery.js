const axios = require('axios');
const cheerio = require('cheerio');
const dns = require('dns').promises;
const auditor = require('./auditor');
const lmStudio = require('./lmStudio');
const db = require('./db');
const qualityGate = require('./quality-gate');

const GLOBAL_EXCLUDE_DOMAINS = [
  'yahoo.com', 'bing.com', 'google.', 'duckduckgo.', 'msn.', 'microsoft.',
  'wikipedia.org', 'fandom.com', 'britannica.', 'dictionary.', 'merriam-webster.', 'thesaurus.', 'cambridge.org',
  'facebook.com', 'instagram.com', 'linkedin.com', 'twitter.com', 'x.com', 'youtube.com', 'tiktok.com', 'pinterest.', 'reddit.com',
  'tripadvisor.', 'yelp.', 'yell.com', 'trustpilot.com', 'rightmove.co.uk', 'zoopla.co.uk', 'onthemarket.com', 'primelocation.com',
  'checkatrade.com', 'trustatrader.com', 'mybuilder.com', 'bark.com', 'ratedpeople.com', 'threebestrated.co.uk', 'thomsonlocal.com', 'which.co.uk',
  'angislist.com', 'angi.com', 'homeadvisor.com', 'thumbtack.com', 'yellowpages.com', 'superpages.com', 'manta.com', 'bbb.org', 'chamberofcommerce.com',
  'amazon.', 'gumtree.com', 'ebay.', 'boots.com', 'sephora.', 'lookfantastic.', 'etsy.com', 'nextdoor.',
  'glassdoor.', 'indeed.com', 'totaljobs.', 'reed.co.uk', 'gov.uk', 'gov.ca', 'usa.gov', 'nhs.uk', 'bbc.co.uk', 'theguardian.com', 'telegraph.co.uk',
  'independent.co.uk', 'independent.ie', 'nytimes.com', 'forbes.com', 'cnn.com', 'foxnews.com', 'nbcnews.com', 'cbsnews.com',
  'pornhub.', 'xvideos.', 'xnxx.', 'onlyfans.', 'chaturbate.', 'adult',
  'topcashback.', 'bestwestern.', 'realmadrid.com', 'chelseafc.com', 'arsenal.com'
];

const NON_ENGLISH_SPAM_TLDS = [
  '.ru', '.cn', '.pl', '.br', '.vn', '.ir', '.ua', '.by', '.kr', '.jp', '.tr', '.cz',
  '.ro', '.hu', '.th', '.id', '.mx', '.ar', '.cl', '.gr', '.pt', '.bg', '.hr', '.rs', '.sk'
];

function decodeBingUrl(bingHref) {
  if (!bingHref) return '';
  if (bingHref.includes('bing.com/ck/a')) {
    const match = bingHref.match(/[\?&]u=([a-zA-Z0-9_\-\=]+)/);
    if (match && match[1]) {
      let b64 = match[1];
      if (b64.startsWith('a1') || b64.startsWith('a0')) b64 = b64.substring(2);
      try {
        const decoded = Buffer.from(b64, 'base64').toString('utf8');
        if (decoded.startsWith('http://') || decoded.startsWith('https://')) return decoded;
      } catch (e) {}
    }
  }
  return bingHref.startsWith('http') ? bingHref : '';
}

function decodeYahooUrl(href) {
  if (!href) return '';
  if (href.includes('r.search.yahoo.com')) {
    const match = href.match(/\/RU=([^\/]+)\//);
    if (match && match[1]) {
      try { return decodeURIComponent(match[1]); } catch (e) {}
    }
  }
  return href.startsWith('http') ? href : '';
}

async function isLiveResolvable(urlStr) {
  try {
    const parsed = new URL(urlStr);
    return await Promise.race([
      dns.lookup(parsed.hostname).then(() => true).catch(() => false),
      new Promise(resolve => setTimeout(() => resolve(false), 1200))
    ]);
  } catch (e) {
    return false;
  }
}

function cleanCompanyName(title, hostname) {
  if (!title) return hostname ? hostname.split('.')[0].toUpperCase() : 'Local Business';
  let clean = title.split(/[-–—|•:]/)[0].trim();
  clean = clean.replace(/\b(best|top|independent|leading|emergency|luxury|bespoke|premier|licensed|certified)\b/gi, '').trim();
  if (!clean || clean.length < 3) {
    clean = hostname ? hostname.split('.')[0].replace(/[-_]/g, ' ').toUpperCase() : title;
  }
  return clean.slice(0, 45).trim();
}

class DiscoveryService {
  /**
   * Discover REAL live leads across US, UK, Canada, and global English markets with parallel DNS verification
   */
  async searchNicheLeads(niche, location, limit = 15) {
    const discoveredWebsites = [];
    const seenHostnames = new Set();
    const seenNames = new Set();

    const cleanNiche = niche.replace(/\b(and|&|or|in|near)\b/gi, ' ').replace(/\s+/g, ' ').trim();
    const cleanLoc = location.replace(/,/g, ' ').replace(/\s+/g, ' ').trim();

    const isUs = /\b(us|usa|united states|america|fl|florida|ca|california|tx|texas|ny|new york|il|illinois|ga|georgia|az|arizona|wa|washington|co|colorado|nc|north carolina|oh|ohio|miami|dallas|houston|chicago|los angeles|austin|atlanta|seattle|denver|boston|las vegas|san diego|phoenix|orlando|tampa|philadelphia|charlotte)\b/i.test(location);
    const isCanada = /\b(canada|canadian|toronto|vancouver|montreal|calgary|ottawa|edmonton|winnipeg|quebec|victoria|halifax|ontario|alberta|british columbia|on|bc|ab|qc)\b/i.test(location);
    const isUk = /\b(uk|united kingdom|britain|england|scotland|wales|london|manchester|birmingham|leeds|bristol|edinburgh|glasgow|sheffield|liverpool|newcastle|brighton|surrey|kent|essex|cardiff|belfast)\b/i.test(location);

    let locationSuffix = '';
    if (isUs && !location.toLowerCase().includes('usa') && !location.toLowerCase().includes('united states')) {
      locationSuffix = ' USA';
    } else if (isCanada && !location.toLowerCase().includes('canada')) {
      locationSuffix = ' Canada';
    } else if (isUk && !location.toLowerCase().includes('uk') && !location.toLowerCase().includes('united kingdom')) {
      locationSuffix = ' UK';
    }

    const searchTerms = [
      `${cleanNiche} in ${cleanLoc}${locationSuffix}`,
      `${cleanNiche} ${cleanLoc}${locationSuffix}`,
      `best ${cleanNiche} in ${cleanLoc}`,
      `independent ${cleanNiche} ${cleanLoc}`,
      `top ${cleanNiche} companies ${cleanLoc}`,
      `local ${cleanNiche} ${cleanLoc}`
    ];

    const stopWords = new Set(['and', 'the', 'for', 'with', 'services', 'contractors', 'company', 'repair', 'clinic', 'specialists', 'practice']);
    const nicheWords = cleanNiche.toLowerCase().split(/\s+/).filter(w => w.length > 2 && !stopWords.has(w));

    function addCandidate(rawUrl, title, snippet) {
      if (!rawUrl || !rawUrl.startsWith('http')) return;
      let hostname = '';
      try { hostname = new URL(rawUrl).hostname.replace(/^www\./, '').toLowerCase(); } catch (e) { return; }

      const isExcluded = GLOBAL_EXCLUDE_DOMAINS.some(d => hostname.includes(d) || rawUrl.toLowerCase().includes(d));
      const hasSpamTld = NON_ENGLISH_SPAM_TLDS.some(tld => hostname.endsWith(tld));

      let isMismatch = false;
      if (isUs) {
        isMismatch = hostname.endsWith('.co.uk') || hostname.endsWith('.org.uk') || hostname.endsWith('.uk') || hostname.endsWith('.ca') || hostname.endsWith('.com.au') || hostname.endsWith('.au');
      } else if (isCanada) {
        isMismatch = hostname.endsWith('.co.uk') || hostname.endsWith('.org.uk') || hostname.endsWith('.uk') || hostname.endsWith('.com.au') || hostname.endsWith('.au');
      } else if (isUk) {
        isMismatch = hostname.endsWith('.ca') || hostname.endsWith('.us') || hostname.endsWith('.com.au') || hostname.endsWith('.au');
      }

      if (!isExcluded && !hasSpamTld && !isMismatch && hostname && !seenHostnames.has(hostname)) {
        const fullText = (title + ' ' + snippet + ' ' + hostname + ' ' + rawUrl).toLowerCase();
        const matchesNiche = nicheWords.length === 0 || nicheWords.some(w => fullText.includes(w));

        if (matchesNiche) {
          seenHostnames.add(hostname);
          const cleanTitle = cleanCompanyName(title, hostname);
          const nameKey = cleanTitle.toLowerCase().replace(/[^a-z0-9]/g, '');
          if (nameKey && seenNames.has(nameKey)) return;
          const gate = qualityGate.classifyCandidate({ name: cleanTitle, url: rawUrl, snippet, market: countryCode });
          if (!gate.ok) return; // R28: junk never becomes a candidate — no name, no audit spend
          if (nameKey) seenNames.add(nameKey);
          discoveredWebsites.push({
            title: cleanTitle,
            url: rawUrl,
            snippet: snippet || '',
            niche,
            location
          });
        }
      }
    }

    const mkt = isCanada ? 'en-CA' : isUk ? 'en-GB' : 'en-US';
    const countryCode = isCanada ? 'CA' : isUk ? 'GB' : 'US';

    // Parallel Engine Queries
    const queryPromises = [];
    for (const q of searchTerms) {
      for (const first of [1, 11]) {
        const bingUrl = `https://www.bing.com/search?q=${encodeURIComponent(q)}&first=${first}&setmkt=${mkt}&setlang=${mkt}&cc=${countryCode}`;
        queryPromises.push(
          axios.get(bingUrl, {
            headers: {
              'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/122.0.0.0 Safari/537.36',
              'Accept-Language': `${mkt},en;q=0.9`,
              'Cookie': `_EDGE_S=mkt=${mkt.toLowerCase()}; SRCHHPGUSR=SRCHLANG=en`
            },
            timeout: 4000
          }).then(res => {
            const $ = cheerio.load(res.data);
            $('.b_algo').each((_, el) => {
              const titleEl = $(el).find('h2 a');
              const rawHref = titleEl.attr('href');
              const snippet = $(el).find('.b_caption p, .b_snippet').text().trim();
              const cleanUrl = decodeBingUrl(rawHref);
              addCandidate(cleanUrl, titleEl.text().trim(), snippet);
            });
          }).catch(() => {})
        );
      }

      const yahooUrl = `https://search.yahoo.com/search?p=${encodeURIComponent(q)}&b=1&ei=UTF-8&vc=${countryCode.toLowerCase()}`;
      queryPromises.push(
        axios.get(yahooUrl, {
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/122.0.0.0 Safari/537.36',
            'Accept-Language': `${mkt},en;q=0.9`
          },
          timeout: 4000
        }).then(res => {
          const $ = cheerio.load(res.data);
          $('ol.searchCenterMiddle li').each((_, el) => {
            const titleEl = $(el).find('h3 a, .title a').first();
            const rawHref = titleEl.attr('href');
            const snippet = $(el).find('.compText, p').text().trim();
            const cleanUrl = decodeYahooUrl(rawHref);
            addCandidate(cleanUrl, titleEl.text().trim(), snippet);
          });
        }).catch(() => {})
      );
    }

    await Promise.allSettled(queryPromises);

    // Parallel DNS Verification
    const dnsChecks = await Promise.all(
      discoveredWebsites.map(async (site) => {
        const ok = await isLiveResolvable(site.url);
        return ok ? site : null;
      })
    );

    return dnsChecks.filter(Boolean);
  }

  /**
   * Process a single URL into a full scored lead
   * @param {string} url - Target website URL
   * @param {object} extraData - Extra metadata
   * @param {string} contactFilter - 'any' | 'email_only' | 'phone_only'
   */
  async processSingleUrl(url, extraData = {}, contactFilter = 'any') {
    // 1. Run audit
    const audit = await auditor.auditWebsite(url);

    // 1b. BeSpokeHQ: unreachable site → honest 'Unreachable' lead, no fabricated numbers,
    //     never scored/pitched/auto-emailed. Still saved so the domain hits the contacted ledger.
    if (audit.unreachable) {
      const host = (audit.url || url).replace(/^https?:\/\//, '').replace(/\/.*$/, '');
      return db.createLead({
        companyName: (extraData.companyName && extraData.companyName !== 'Untitled Prospect')
          ? extraData.companyName : host.split('.')[0].toUpperCase(),
        website: audit.url || url,
        niche: extraData.niche || 'Business',
        location: extraData.location || '',
        source: extraData.source || '',
        contactPerson: extraData.contactPerson || '',
        email: extraData.email || '',
        phone: extraData.phone || '',
        techStack: [],
        ttfbMs: null,
        performanceScore: null,
        issuesDetected: ['Site unreachable at audit time: ' + (audit.error || 'unknown')],
        status: 'Unreachable',
        leadScore: 0,
        leadTier: 'QUARANTINED',
        notes: 'Quarantined: audit failed — data is not trustworthy. Never pitched, never auto-emailed.'
      });
      db.logEvent('unreachable', `${(extraData && extraData.companyName) || url} is unreachable — quarantined, never pitched with invented numbers`);
    }

    // 2. Contact Filter Guard
    const hasEmail = Boolean(audit.email && audit.email.length > 0);
    const hasPhone = Boolean(audit.phone && audit.phone.length > 0);

    if (contactFilter === 'email_only' && !hasEmail) return null;
    if (contactFilter === 'phone_only' && !hasPhone) return null;
    if (contactFilter === 'any' && !hasEmail && !hasPhone) return null;

    // 3. Combine with extra data
    const combinedData = {
      companyName: extraData.companyName && extraData.companyName !== 'Untitled Prospect' ? extraData.companyName : audit.companyName,
      website: audit.url,
      niche: extraData.niche || 'Business',
      location: extraData.location || 'USA / UK',
      contactPerson: extraData.contactPerson || '',
      email: audit.email || extraData.email || '',
      allEmails: audit.allEmails || (audit.email ? [audit.email] : []),
      phone: audit.phone || extraData.phone || '',
      allPhones: audit.allPhones || [],
      linkedIn: extraData.linkedIn || audit.linkedIn,
      instagram: extraData.instagram || audit.instagram,
      twitter: extraData.twitter || audit.twitter,
      contactFormUrl: extraData.contactFormUrl || audit.contactFormUrl,
      techStack: audit.techStack,
      ttfbMs: audit.ttfbMs,
      performanceScore: audit.performanceScore,
      issuesDetected: audit.issuesDetected,
      source: extraData.source || '',
      notes: extraData.notes || audit.metaDescription
    };

    // 3b. R28 second net: even a passed audit can't save a non-business shape
    const cls = qualityGate.classifyLead(combinedData);
    if (!cls.ok) {
      return db.createLead({
        ...combinedData,
        leadScore: 0,
        leadTier: 'QUARANTINED',
        status: 'Unreachable',
        issuesDetected: [...(combinedData.issuesDetected || []), 'Quality gate: ' + cls.reason],
        notes: 'Quarantined by quality gate: ' + cls.reason
      });
    }

    // 4. AI Scoring & Pitch Generation with LM Studio
    const aiResult = await lmStudio.scoreAndGeneratePitches(combinedData);

    const fullLead = {
      ...combinedData,
      leadScore: aiResult.leadScore,
      leadTier: aiResult.leadTier,
      scoreReasons: aiResult.scoreReasons || [],
      outreachVariant: aiResult.outreachVariant || '',
      issuesDetected: aiResult.issuesSummary || combinedData.issuesDetected,
      pitches: aiResult.pitches,
      status: 'Review Needed',
      channelUsed: combinedData.email ? 'Email' : combinedData.phone ? 'Phone / Call' : 'Contact Form'
    };

    // Save to database
    return db.createLead(fullLead);
  }

  /**
   * Parse CSV string into leads
   */
  parseCsvLeads(csvContent) {
    const lines = csvContent.trim().split('\n');
    if (lines.length < 2) return [];

    const headers = lines[0].split(',').map(h => h.trim().replace(/^"|"$/g, '').toLowerCase());
    const leads = [];

    for (let i = 1; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line) continue;

      const values = [];
      let inQuotes = false;
      let currentVal = '';
      for (let char of line) {
        if (char === '"') {
          inQuotes = !inQuotes;
        } else if (char === ',' && !inQuotes) {
          values.push(currentVal.trim().replace(/^"|"$/g, ''));
          currentVal = '';
        } else {
          currentVal += char;
        }
      }
      values.push(currentVal.trim().replace(/^"|"$/g, ''));

      const leadObj = {};
      headers.forEach((h, idx) => {
        const val = values[idx] || '';
        if (h.includes('company') || h.includes('name')) leadObj.companyName = val;
        else if (h.includes('web') || h.includes('url') || h.includes('site')) leadObj.website = val;
        else if (h.includes('email') || h.includes('mail')) leadObj.email = val;
        else if (h.includes('phone') || h.includes('tel')) leadObj.phone = val;
        else if (h.includes('niche') || h.includes('industry')) leadObj.niche = val;
        else if (h.includes('location') || h.includes('city') || h.includes('state')) leadObj.location = val;
        else if (h.includes('person') || h.includes('founder') || h.includes('contact')) leadObj.contactPerson = val;
        else if (h.includes('linkedin')) leadObj.linkedIn = val;
        else if (h.includes('instagram')) leadObj.instagram = val;
        else if (h.includes('notes')) leadObj.notes = val;
      });

      if (leadObj.companyName || leadObj.website || leadObj.email || leadObj.phone) {
        leads.push(leadObj);
      }
    }

    return leads;
  }
}

module.exports = new DiscoveryService();

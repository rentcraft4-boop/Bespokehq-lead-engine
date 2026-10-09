const axios = require('axios');
const cheerio = require('cheerio');
const urlModule = require('url');

const DUMMY_EMAILS = [
  'mysite.com', 'example.com', 'domain.com', 'test.com', 'yourdomain.com', 'email.com',
  'sentry.io', 'wixpress.com', 'schema.org', 'w.org', 'wordpress.org', 'themeforest',
  'envato', 'cloudflare.com', 'google.com', 'sample.com', 'company.com', 'mycompany.com'
];

const DUMMY_PHONES = [
  '07123456789', '07123 456789', '01234567890', '01234 567890',
  '123456789', '1234567890', '0000000000', '1111111111', '0123456789'
];

class AuditorService {
  /**
   * Audit a website: tech stack, load speed TTFB, friction issues, and contact points
   */
  async auditWebsite(rawUrl) {
    if (!rawUrl) throw new Error('Website URL is required');

    let targetUrl = rawUrl.trim();
    if (!targetUrl.startsWith('http://') && !targetUrl.startsWith('https://')) {
      targetUrl = 'https://' + targetUrl;
    }

    const startTime = Date.now();
    let response;
    let ttfbMs = 0;

    try {
      response = await axios.get(targetUrl, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
          'Accept-Language': 'en-GB,en;q=0.9'
        },
        timeout: 15000,
        maxRedirects: 5
      });
      ttfbMs = Date.now() - startTime;
    } catch (err) {
      if (targetUrl.startsWith('https://')) {
        try {
          const httpUrl = targetUrl.replace('https://', 'http://');
          const httpStart = Date.now();
          response = await axios.get(httpUrl, {
            headers: {
              'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
            },
            timeout: 15000
          });
          ttfbMs = Date.now() - httpStart;
          targetUrl = httpUrl;
        } catch (err2) {
          return this.createMockAudit(targetUrl, err.message);
        }
      } else {
        return this.createMockAudit(targetUrl, err.message);
      }
    }

    const html = response.data || '';
    const headers = response.headers || {};
    const $ = cheerio.load(typeof html === 'string' ? html : '');

    // Extract Title & Meta
    const pageTitle = $('title').text().trim() || $('meta[property="og:title"]').attr('content') || '';
    const metaDescription = $('meta[name="description"]').attr('content') || $('meta[property="og:description"]').attr('content') || '';

    // Detect Tech Stack
    const techStack = this.detectTechStack($, html, headers);

    // Detect Issues & Performance
    const issuesDetected = [];
    let performanceScore = 100;

    if (ttfbMs > 2500) {
      issuesDetected.push(`Severe load latency (${(ttfbMs / 1000).toFixed(2)}s TTFB) - likely causing visitor drop-off`);
      performanceScore -= 35;
    } else if (ttfbMs > 1200) {
      issuesDetected.push(`Moderate load delay (${(ttfbMs / 1000).toFixed(2)}s TTFB) - slows user experience`);
      performanceScore -= 20;
    }

    if (techStack.includes('WordPress')) {
      const plugins = techStack.filter(t => t.includes('Elementor') || t.includes('Divi') || t.includes('WooCommerce') || t.includes('Plugin'));
      issuesDetected.push(`WordPress CMS overhead${plugins.length ? ` with heavy plugins (${plugins.join(', ')})` : ''}`);
      performanceScore -= 20;
    }

    if (techStack.includes('Wix')) {
      issuesDetected.push('Wix builder script overhead causing DOM rendering bottlenecks');
      performanceScore -= 25;
    }

    if (techStack.includes('Squarespace')) {
      issuesDetected.push('Squarespace template wrapper with rigid layout restrictions');
      performanceScore -= 15;
    }

    const scriptCount = $('script').length;
    if (scriptCount > 30) {
      issuesDetected.push(`High script bloat (${scriptCount} external/inline JavaScript tags)`);
      performanceScore -= 15;
    }

    const hasViewport = $('meta[name="viewport"]').length > 0;
    if (!hasViewport) {
      issuesDetected.push('Missing mobile viewport meta tag - mobile responsiveness broken');
      performanceScore -= 30;
    }

    // R29 AEO: can AI search engines (ChatGPT, Google AI, Perplexity) even read this business?
    const hasSchema = $('script[type="application/ld+json"]').length > 0;
    if (!hasSchema) {
      issuesDetected.push('Invisible to AI search — no structured data (schema.org) for assistants to read');
      performanceScore -= 10;
    }
    if (!metaDescription) {
      issuesDetected.push('No meta description — Google writes its own snippet');
      performanceScore -= 5;
    }

    performanceScore = Math.max(10, Math.min(100, performanceScore));

    // Scrape Contacts & Socials with Deep Crawler (Homepage + Contact Page)
    const contacts = await this.extractDeepContacts($, html, targetUrl);

    // Extract clean company name
    let companyName = $('meta[property="og:site_name"]').attr('content') || '';
    if (!companyName && pageTitle) {
      const parts = pageTitle.split(/[-–—|•:]/);
      companyName = parts[0].trim();
    }
    if (!companyName || companyName.toLowerCase() === 'home' || companyName.length < 2) {
      try {
        const parsed = new URL(targetUrl);
        companyName = parsed.hostname.replace(/^www\./, '').split('.')[0];
        companyName = companyName.charAt(0).toUpperCase() + companyName.slice(1);
      } catch (e) {
        companyName = 'Prospect Business';
      }
    }

    return {
      url: targetUrl,
      companyName,
      pageTitle,
      metaDescription,
      hasSchema,
      techStack,
      ttfbMs,
      performanceScore,
      issuesDetected: issuesDetected.length ? issuesDetected : ['Template bloat, potential for 48-hr high speed overhaul'],
      email: contacts.emails[0] || '',
      allEmails: contacts.emails,
      phone: contacts.phones[0] || '',
      allPhones: contacts.phones,
      linkedIn: contacts.linkedIn || '',
      instagram: contacts.instagram || '',
      twitter: contacts.twitter || '',
      redditUser: contacts.redditUser || '',
      contactFormUrl: contacts.contactFormUrl || '',
      scrapedAt: new Date().toISOString()
    };
  }

  detectTechStack($, html, headers) {
    const stack = [];
    const lowerHtml = (typeof html === 'string' ? html : '').toLowerCase();
    const serverHeader = (headers['server'] || '').toLowerCase();
    const xPoweredBy = (headers['x-powered-by'] || '').toLowerCase();

    // WordPress checks
    if (
      lowerHtml.includes('/wp-content/') ||
      lowerHtml.includes('/wp-includes/') ||
      $('meta[name="generator"]').attr('content')?.toLowerCase().includes('wordpress')
    ) {
      stack.push('WordPress');
      if (lowerHtml.includes('elementor')) stack.push('Elementor');
      if (lowerHtml.includes('et_builder') || lowerHtml.includes('divi')) stack.push('Divi');
      if (lowerHtml.includes('woocommerce') || lowerHtml.includes('wc-ajax')) stack.push('WooCommerce');
      if (lowerHtml.includes('wpbakery') || lowerHtml.includes('js_composer')) stack.push('WPBakery');
      if (lowerHtml.includes('yoast')) stack.push('Yoast SEO');
    }

    // Wix checks
    if (
      lowerHtml.includes('wix.com') ||
      lowerHtml.includes('parastorage.com') ||
      lowerHtml.includes('_wix_') ||
      $('meta[name="generator"]').attr('content')?.toLowerCase().includes('wix')
    ) {
      stack.push('Wix');
    }

    // Squarespace checks
    if (
      lowerHtml.includes('squarespace.com') ||
      lowerHtml.includes('static1.squarespace.com') ||
      $('meta[name="generator"]').attr('content')?.toLowerCase().includes('squarespace')
    ) {
      stack.push('Squarespace');
    }

    // Shopify
    if (
      lowerHtml.includes('cdn.shopify.com') ||
      lowerHtml.includes('shopify.theme') ||
      lowerHtml.includes('myshopify.com')
    ) {
      stack.push('Shopify');
    }

    // Webflow
    if (
      lowerHtml.includes('webflow.com') ||
      $('html').attr('data-wf-page') ||
      $('meta[name="generator"]').attr('content')?.toLowerCase().includes('webflow')
    ) {
      stack.push('Webflow');
    }

    // Front-end libraries
    if (lowerHtml.includes('react') || $('[data-reactroot]').length) stack.push('React');
    if (lowerHtml.includes('vue.js') || lowerHtml.includes('data-v-')) stack.push('Vue.js');
    if (lowerHtml.includes('next.js') || lowerHtml.includes('__next')) stack.push('Next.js');
    if (lowerHtml.includes('jquery')) stack.push('jQuery');
    if (lowerHtml.includes('bootstrap')) stack.push('Bootstrap');
    if (lowerHtml.includes('tailwindcss') || lowerHtml.includes('tailwind')) stack.push('Tailwind CSS');

    if (stack.length === 0) {
      if (serverHeader.includes('cloudflare')) stack.push('Cloudflare');
      if (xPoweredBy.includes('php')) stack.push('PHP');
      stack.push('Custom / Generic HTML');
    }

    return Array.from(new Set(stack));
  }

  async extractDeepContacts($, html, baseUrl) {
    let domain = '';
    try { domain = new URL(baseUrl).hostname.replace(/^www\./, '').toLowerCase(); } catch (e) {}

    const allEmails = new Set();
    const allPhones = new Set();
    let linkedIn = '';
    let instagram = '';
    let twitter = '';
    let redditUser = '';
    let contactFormUrl = '';

    // Extract from Homepage
    const homeContacts = this.extractFromHtmlSnippet($, html);
    homeContacts.emails.forEach(e => allEmails.add(e));
    homeContacts.phones.forEach(p => allPhones.add(p));

    // Social Links & Contact Form from Homepage
    $('a[href]').each((_, el) => {
      const href = $(el).attr('href') || '';
      const fullHref = this.resolveUrl(baseUrl, href);

      if (href.includes('linkedin.com/company/') || href.includes('linkedin.com/in/')) {
        if (!linkedIn) linkedIn = fullHref;
      } else if (href.includes('instagram.com/')) {
        if (!instagram && !href.includes('/p/')) instagram = fullHref;
      } else if (href.includes('twitter.com/') || href.includes('x.com/')) {
        if (!twitter) twitter = fullHref;
      } else if (href.includes('reddit.com/user/') || href.includes('reddit.com/u/')) {
        if (!redditUser) {
          const uMatch = href.match(/reddit\.com\/u(?:ser)?\/([^\/\?]+)/);
          if (uMatch) redditUser = 'u/' + uMatch[1];
        }
      }

      if (!contactFormUrl && /contact|enquir|get-in-touch|book|quote/i.test(href)) {
        if (!href.startsWith('mailto:') && !href.startsWith('tel:') && !href.startsWith('#')) {
          contactFormUrl = fullHref;
        }
      }
    });

    // Deep Crawl: If contact page exists, crawl it to extract direct branch phones and emails
    if (contactFormUrl) {
      try {
        const cRes = await axios.get(contactFormUrl, {
          headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/122.0.0.0 Safari/537.36' },
          timeout: 6000
        });
        const c$ = cheerio.load(cRes.data || '');
        const pageContacts = this.extractFromHtmlSnippet(c$, cRes.data || '');
        pageContacts.emails.forEach(e => allEmails.add(e));
        pageContacts.phones.forEach(p => allPhones.add(p));
      } catch (ce) {}
    }

    // Sort emails: Prioritize emails that match the target domain!
    const sortedEmails = Array.from(allEmails).sort((a, b) => {
      const aMatches = domain && a.endsWith('@' + domain) ? 1 : 0;
      const bMatches = domain && b.endsWith('@' + domain) ? 1 : 0;
      return bMatches - aMatches;
    });

    const sortedPhones = Array.from(allPhones);

    return {
      emails: sortedEmails,
      phones: sortedPhones,
      linkedIn,
      instagram,
      twitter,
      redditUser,
      contactFormUrl
    };
  }

  extractFromHtmlSnippet($, rawHtml) {
    const emails = new Set();
    const phones = new Set();

    // 1. Explicit mailto:
    $('a[href^="mailto:"]').each((_, el) => {
      const mailto = $(el).attr('href').replace('mailto:', '').split('?')[0].trim().toLowerCase();
      if (this.isValidEmail(mailto)) {
        emails.add(mailto);
      }
    });

    // 2. Explicit tel:
    $('a[href^="tel:"]').each((_, el) => {
      const tel = $(el).attr('href').replace('tel:', '').trim();
      if (tel && !this.isDummyPhone(tel)) {
        phones.add(tel.replace(/[^\d+ ]/g, '').trim());
      }
    });

    // 3. Clean DOM of hidden scripts, inputs, templates to avoid placeholder text
    const $clean = cheerio.load(typeof rawHtml === 'string' ? rawHtml : '');
    $clean('script, style, noscript, template, svg, iframe, input, textarea, select, button, meta, link').remove();
    const visibleText = $clean('body').text() || $clean.text();

    // 4. Email Regex on clean visible text
    const emailRegex = /\b([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})\b/gi;
    let match;
    while ((match = emailRegex.exec(visibleText)) !== null) {
      const candidate = this.cleanEmail(match[1]);
      if (this.isValidEmail(candidate)) {
        emails.add(candidate);
      }
    }

    // 5. Phone regex on clean visible text (US, Canada, UK, Australia & Intl)
    const phoneRegexes = [
      // US & Canada: (123) 456-7890, 123-456-7890, 123.456.7890, +1 123 456 7890
      /(?:\+?1[-.\s]?)?\(?[2-9]\d{2}\)?[-.\s]?[2-9]\d{2}[-.\s]?\d{4}/g,
      // UK: +44 ... or 01..., 02..., 07...
      /(?:(?:\+44\s?\(0\)\s?\d{2,5}|\+44\s?\d{2,5}|0\d{2,5})\s?\d{3,4}\s?\d{3,4})/g,
      // Australia: +61 ... or 04...
      /(?:\+?61\s?\(?0?\)?\d{1,4}[-.\s]?\d{3,4}[-.\s]?\d{3,4})/g
    ];

    for (const pr of phoneRegexes) {
      while ((match = pr.exec(visibleText)) !== null) {
        const candidate = match[0].trim();
        if (!this.isDummyPhone(candidate)) {
          phones.add(candidate);
        }
      }
    }

    return {
      emails: Array.from(emails),
      phones: Array.from(phones)
    };
  }

  cleanEmail(candidate) {
    if (!candidate || typeof candidate !== 'string') return '';
    let em = candidate.toLowerCase().trim();
    em = em.replace(/^(?:email|e-mail|mailto|contact|phone|tel|call)[\s:_\-.]*/i, '');
    em = em.replace(/(?:phone|tel|call|contact)$/i, '');
    return em;
  }

  isDummyPhone(phoneStr) {
    if (!phoneStr) return true;
    const digitsOnly = phoneStr.replace(/\D/g, '');
    if (digitsOnly.length < 9 || digitsOnly.length > 15) return true;
    if (/^(\d)\1+$/.test(digitsOnly)) return true;
    if (digitsOnly === '07123456789' || digitsOnly === '01234567890' || digitsOnly === '1234567890' || digitsOnly === '0123456789') return true;
    return DUMMY_PHONES.some(dp => phoneStr.includes(dp));
  }

  isValidEmail(email) {
    if (!email || email.length > 75) return false;
    const invalidExt = ['.png', '.jpg', '.jpeg', '.gif', '.svg', '.webp', '.css', '.js', '.woff'];
    if (invalidExt.some(ext => email.endsWith(ext))) return false;
    if (DUMMY_EMAILS.some(d => email.includes(d))) return false;
    return /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(email);
  }

  resolveUrl(base, relative) {
    try {
      return new URL(relative, base).href;
    } catch (e) {
      return relative;
    }
  }

  createMockAudit(targetUrl, errorMsg) {
    // BeSpokeHQ change: NEVER fabricate audit data. The old version invented a 3800ms TTFB and
    // fake "WordPress / Unreachable" issues for dead sites, which produced dishonest pitches.
    // Unreachable sites now return a marker; callers must record status 'Unreachable' and
    // must not score, pitch, or email the lead.
    return {
      unreachable: true,
      url: targetUrl,
      error: errorMsg || 'Unknown fetch failure',
      checkedAt: new Date().toISOString()
    };
  }
}

module.exports = new AuditorService();

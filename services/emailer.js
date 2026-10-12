/**
 * BeSpokeHQ Lead Engine — outreach emailer.
 *
 * BeSpokeHQ rework vs the original SHIFT version:
 *  - Sender identity: "<name> | BeSpokeHQ" (settings.senderName, default Evan). No SHIFT strings.
 *  - Default template comes from the BeSpokeHQ pitch copy deck (Offer #1 first-touch default,
 *    or the lead's matched plan template).
 *  - ABORT-AT-SEND: if the final subject/body still contains an unresolved {placeholder} or
 *    [placeholder], the send is REFUSED — nothing half-written ever reaches a prospect.
 *  - Unreachable leads are never emailable.
 *  - Auto-sends (autopilot) automatically append the STOP opt-out line.
 *  - Every send records pitchHistory {plan, channel, at} so plan matching can rotate follow-ups.
 */

const nodemailer = require('nodemailer');
const axios = require('axios');
const db = require('./db');
const qualityGate = require('./quality-gate');
const { hasUnresolvedPlaceholders } = require('./lmStudio');

// SMTP config: .env (SMTP_HOST/PORT/USER/PASS/FROM) always wins over Settings.
// Secrets live in .env and never leave this machine.
function getSmtpConfig() {
  const s = db.getSettings().smtp || {};
  return {
    host: (process.env.SMTP_HOST || s.host || '').trim(),
    port: Number(process.env.SMTP_PORT || s.port) || 587,
    user: (process.env.SMTP_USER || s.user || '').trim(),
    pass: process.env.SMTP_PASS || s.pass || '',
    fromEmail: (process.env.SMTP_FROM || s.fromEmail || '').trim(),
  };
}

function getTransporter() {
  const c = getSmtpConfig();
  if (!c.host || !c.user || !c.pass) return null;
  // Timeouts matter: on Render free, outbound SMTP ports are firewall-blocked
  // (silent hang) — without these a send would stall for minutes instead of
  // failing in seconds and routing to the HTTPS path.
  return nodemailer.createTransport({
    host: c.host,
    port: c.port,
    secure: c.port === 465,
    auth: { user: c.user, pass: c.pass },
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 20000,
  });
}

/* ── The one mail deliverer everything uses ──
   Cloud (Render free blocks SMTP ports): RESEND_API_KEY set → Resend HTTPS API,
   sending from your VERIFIED domain address (bespoke-hq.com — see DEPLOY.md).
   Local (Mac): SMTP_* (your Gmail app password) as before. */
async function deliverMail({ to, subject, text }) {
  const settings = db.getSettings();
  const cfg = getSmtpConfig();
  const fromEmail = cfg.fromEmail || cfg.user;
  const fromName = `${settings.senderName || 'Evan'} | BeSpokeHQ`;

  const replyTo = (process.env.REPLY_TO_EMAIL || '').trim();

  const resendKey = (process.env.RESEND_API_KEY || '').trim();
  if (resendKey) {
    if (!fromEmail) {
      return { ok: false, error: 'Resend needs a sender: set SMTP_FROM to the address under your verified domain (e.g. evan@bespoke-hq.com).' };
    }
    try {
      const res = await axios.post(process.env.RESEND_API_URL || 'https://api.resend.com/emails', {
        from: `${fromName} <${fromEmail}>`,
        to: [to],
        subject,
        text,
        ...(replyTo ? { reply_to: replyTo } : {}),
      }, { timeout: 15000, headers: { authorization: `Bearer ${resendKey}`, 'content-type': 'application/json' } });
      return { ok: true, via: 'resend', messageId: res.data && res.data.id };
    } catch (err) {
      if (!err.response) return { ok: false, error: `Resend send failed: ${err.message}` };
      const detail = (err.response.data && err.response.data.message) || JSON.stringify(err.response.data).slice(0, 200);
      const hint = err.response.status === 403 && /verif|test/i.test(String(detail))
        ? ' (Your domain is not verified in Resend yet — or you are sending to a non-account address in test mode. Verify bespoke-hq.com in the Resend dashboard.)'
        : '';
      return { ok: false, error: `Resend send failed: HTTP ${err.response.status} ${detail}${hint}` };
    }
  }

  const transporter = getTransporter();
  if (!transporter) return { ok: false, error: 'No mail transport configured: set RESEND_API_KEY (cloud) or SMTP_HOST/USER/PASS (local).' };
  try {
    const info = await transporter.sendMail({ from: `"${fromName}" <${fromEmail}>`, to, subject, text, ...(replyTo ? { replyTo } : {}) });
    return { ok: true, via: 'smtp', messageId: info.messageId };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

/** Resolve known tokens, then verify nothing unresolved remains. */
function resolveAndCheck(text, lead) {
  const settings = db.getSettings();
  let out = String(text || '');
  const first = String(lead.contactPerson || '').trim().split(/\s+/)[0] || 'there';
  out = out
    .replace(/\{\s*(?:first\s*name|firstname|name)\s*\}/gi, first)
    .replace(/\{\s*(?:company|business)(?:\s*name)?\s*\}/gi, lead.companyName || 'your business')
    .replace(/\{\s*sender\s*name\s*\}/gi, settings.senderName || 'Evan')
    .replace(/\{\s*agency\s*\}/gi, 'BeSpokeHQ')
    .replace(/\[Name\]|\{Name\}/gi, first);
  if (hasUnresolvedPlaceholders(out)) {
    throw new Error('Send aborted: unresolved placeholder left in the pitch text. Edit the pitch and resend.');
  }
  return out;
}

const OPT_OUT = `\n\nYou're getting this one note because your business site is public — reply STOP and you won't hear from me again.`;

function sendTestEmail(toEmail, smtpOverride = {}) {
  const cfg = { ...getSmtpConfig() };
  for (const k of ['host', 'port', 'user', 'pass', 'fromEmail']) {
    if (smtpOverride && smtpOverride[k]) cfg[k] = smtpOverride[k];
  }
  if (!cfg.host || !cfg.user || !cfg.pass) throw new Error('SMTP not configured. Add your Gmail app password in .env (SMTP_PASS) or in Settings → Email first.');
  const transporter = nodemailer.createTransport({
    host: cfg.host,
    port: Number(cfg.port) || 587,
    secure: Number(cfg.port) === 465,
    auth: { user: cfg.user, pass: cfg.pass },
  });
  const settings = db.getSettings();
  const senderEmail = cfg.fromEmail || cfg.user;
  return transporter.sendMail({
    from: `"${settings.senderName || 'Evan'} | BeSpokeHQ" <${senderEmail}>`,
    to: toEmail || settings.senderEmail || senderEmail,
    subject: 'BeSpokeHQ Lead Engine — test email',
    text: `Hello,\n\nThis is a test email confirming your sending account is connected to the BeSpokeHQ Lead Engine.\n\nEvan\nFounder, BeSpokeHQ · bespoke-hq.com`,
  });
}

/**
 * Send the (custom or stored) pitch for a lead.
 * opts.auto = true for autopilot sends → appends the STOP opt-out line.
 */
async function sendOutreachEmail(leadId, customSubject, customBody, opts = {}) {
  const lead = db.getLead(leadId);
  if (!lead) throw new Error('Lead not found');
  const guard = await qualityGate.canEmail(lead, db, { auto: Boolean(opts.auto) });
  if (!guard.ok) throw new Error('Send blocked by quality gate: ' + guard.reason);

  const settings = db.getSettings();
  const plan = lead.recommendedPlan || 'plan1';

  let rawSubject = customSubject || lead.pitches?.coldEmail?.subject || defaultSubject(plan, lead);
  let rawBody = customBody || lead.pitches?.coldEmail?.body || defaultBody(plan, lead);

  const subject = resolveAndCheck(rawSubject, lead);
  let body = resolveAndCheck(rawBody, lead);
  // R29: booking link (Cal.com etc.) as an alternate CTA — only if not already in the pitch
  const booking = (process.env.BOOKING_URL || '').trim();
  if (booking && !body.includes(booking)) body += `\n\nPrefer a quick call? Grab 15 minutes: ${booking}`;
  // R29 compliance footer — CAN-SPAM needs a physical address + easy opt-out on EVERY send,
  // automated or not. Appended at send time so stored pitches always carry fresh details.
  if (!/reply\s*stop/i.test(body)) body += OPT_OUT;
  const senderAddr = (process.env.SENDER_ADDRESS || '').trim();
  if (senderAddr) body += `\n\nBeSpokeHQ · ${senderAddr}`;

  const hasTransport = Boolean((process.env.RESEND_API_KEY || '').trim()) || Boolean(getTransporter());

  if (hasTransport) {
    const delivered = await deliverMail({ to: lead.email, subject, text: body });
    if (!delivered.ok) throw new Error('Email send failed: ' + delivered.error);
    const updated = markSent(lead, 'ACCOUNT_SENT');
    return { success: true, mode: 'ACCOUNT_SENT', messageId: delivered.messageId, lead: updated };
  }

  // Nothing configured at all → hand the pitch to the user's own mail client.
  const mailtoUrl = `mailto:${encodeURIComponent(lead.email)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
  const updated = markSent(lead, 'CLIENT_LAUNCH');
  return {
    success: true,
    mode: 'CLIENT_LAUNCH',
    mailtoUrl,
    lead: updated,
    message: 'No SMTP configured. Opening your email client with the pitch pre-filled and marking the lead as contacted.',
  };
}

/* R31 — follow-up nudge (touch #2). Short, variant-aware, honest: it may only
   reference what the audit actually measured (load time, missing structured data).
   The compliance footer (opt-out + address) is appended by sendOutreachEmail. */
function followUpMessage(lead) {
  const first = String(lead.contactPerson || '').trim().split(/\s+/)[0] || 'there';
  const company = lead.companyName || 'your business';
  const variant = String(lead.outreachVariant || '');
  if (variant.includes('speed')) {
    const speed = lead.ttfbMs ? (lead.ttfbMs / 1000).toFixed(1) + 's' : '';
    return {
      subject: `Re: ${company}'s load time`,
      body: `Hi ${first},

Following up on my last note about ${company}'s website${speed ? ` — when I checked, it loaded in about ${speed} on mobile` : ''}. Every extra second sends callers to the next business.

The offer stands: a free homepage mockup of a faster ${company}, yours to keep either way. Want me to build it?

Evan
Founder, BeSpokeHQ · bespoke-hq.com`,
    };
  }
  return {
    subject: `Re: ${company} and AI search`,
    body: `Hi ${first},

Quick follow-up: more customers are asking AI assistants for a ${String(lead.niche || 'local').toLowerCase()} business in ${lead.location || 'your area'} — and when I looked, ${company}'s site was missing the structured data those assistants rely on most. That's fixable without a rebuild.

Happy to send you a free AEO audit showing exactly where ${company} stands today. Want it?

Evan
Founder, BeSpokeHQ · bespoke-hq.com`,
  };
}

function defaultSubject(plan, lead) {
  const map = {
    plan1: `Quick question about ${lead.companyName}'s website`,
    plan2: `Who's running ${lead.companyName}'s socials?`,
    plan3: `${lead.companyName}'s next stage — creative without the overhead`,
  };
  return map[plan] || map.plan1;
}

/* Offer #1 template — the copy-deck default when a lead has no stored pitch yet. */
function defaultBody(plan, lead) {
  const first = String(lead.contactPerson || '').trim().split(/\s+/)[0] || 'there';
  const company = lead.companyName || 'your business';
  const niche = (lead.niche || 'local').toLowerCase();
  const location = lead.location || '';
  const speed = lead.ttfbMs ? (lead.ttfbMs / 1000).toFixed(1) : '';
  const stack = (lead.techStack || []).join(', ');
  const stackClause = stack ? `, usually the ${stack.split(',')[0]} setup adding lag` : '';
  const speedLine = speed ? `your site took about ${speed}s to load on mobile${stackClause}` : `your site is slower on mobile than it needs to be`;
  return `Hi ${first},

I came across ${company} while looking at ${niche} businesses in ${location} — ${speedLine}.

Here's why that matters: more than half of mobile visitors leave before a slow page finishes — and they call the next ${niche} business instead.

We fix exactly this at BeSpokeHQ: a conversion website built for businesses where reputation drives revenue — $1,000 build + $200/month care plan, live in 5-7 days. Mobile-first, loads in under a second, tap-to-call and booking built in, and updates/security handled for you after launch.

Can I send you a free homepage mockup of a faster ${company}? If you don't love it, it's yours to keep anyway.

Evan
Founder, BeSpokeHQ · bespoke-hq.com`;
}

function markSent(lead, mode) {
  db.logEvent('outreach', `Pitch emailed to ${lead.companyName || 'lead'} (${mode === 'CLIENT_LAUNCH' ? 'via mail client' : 'via Resend/SMTP'})`);
  // R28 fix — the contacted ledger was never written to (MLB got emailed twice).
  const host = qualityGate.hostnameOf(lead.website || '');
  if (host) db.saveContactedDomain(host);
  const history = Array.isArray(lead.pitchHistory) ? lead.pitchHistory.slice() : [];
  const entry = { plan: lead.recommendedPlan || 'plan1', channel: 'email', at: new Date().toISOString() };
  if (lead.outreachVariant) entry.variant = lead.outreachVariant; // R29 A/B attribution
  history.push(entry);
  return db.updateLead(lead.id, {
    status: 'Outreach Sent',
    channelUsed: 'Email',
    lastContactDate: new Date().toISOString(),
    nextFollowUpDate: new Date(Date.now() + 86400000 * 3).toISOString().split('T')[0],
    pitchHistory: history,
  });
}

/* Generic transactional mail (sign-in codes, admin password resets).
   Returns {ok:true} or {ok:false,error} — callers fail closed on error. */
async function sendRawMail(to, subject, text) {
  return deliverMail({ to, subject, text });
}

module.exports = { sendTestEmail, sendOutreachEmail, resolveAndCheck, defaultBody, followUpMessage, getTransporter, getSmtpConfig, sendRawMail, deliverMail };

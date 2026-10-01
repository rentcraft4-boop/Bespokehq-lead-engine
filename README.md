# BeSpokeHQ Lead Engine v2.1.0

The lead generator, fully rebranded and hardened for **BeSpokeHQ** (bespoke-hq.com).
Persona: **Evan, Founder**. Pitches: **omnichannel** (Email / Contact Form / LinkedIn / Reddit / NextDoor). Sending: **your Gmail/SMTP is the only outbox** — social channels are copy-assist, they never auto-send. AI brain: **LM Studio local**. Storage: **local JSON** — nothing leaves the machine. **Data starts from zero** — no legacy SHIFT data anywhere.

---

## What changed vs the original generator

| Area | Change |
|---|---|
| Brand | Every SHIFT/Rinarto/shifthq.co.uk string replaced; old-era settings values auto-clean if ever found |
| Pitch engine | **Plan matching is deterministic code** — Offer #1 ($1,000 + $200/mo) / #2 Social Engine ($2,500/mo) / #3 Creative Suite (from $5,000/mo), matched from lead signals; the LLM only writes copy |
| Channels | Every lead gets **cold email + contact-form + LinkedIn** pitches (plan-matched); Contact Form/Reddit/NextDoor tabs for manual assists. **Only "Send from My Account" (Email) actually delivers** — through your Gmail/SMTP. Everything else: "Copy & Open Target Page" copies the pitch and opens the prospect's page for you to paste (zero ban risk), and logging it just marks the touchpoint |
| Plan guard | A lead already pitched plan X is never re-pitched X (rotates via `pitchHistory`) |
| Honest audits | Unreachable sites are recorded `status:'Unreachable'` — **no fabricated TTFBs**; never scored, pitched, or emailed |
| Security | Server binds **127.0.0.1 only**, open CORS removed + cross-origin requests rejected, atomic JSON writes (crash-safe) |
| Send safety | Any unresolved `{placeholder}`/`[placeholder]` in subject/body **aborts the send**; auto-sends append the "reply STOP" opt-out line |
| Privacy | The LLM prompt carries the contact's **first name only** |
| Fresh data | Ships with **zero leads / empty ledger / default settings**. One command resets everything: `npm run reset-data` |
| Timeouts | LM Studio timeout configurable (`lmTimeoutMs`, default 60s, env `LM_TIMEOUT_MS` overrides) with one retry → fallback engine |

Scoring is computed in code (`ruleScore`), so autopilot thresholds stay meaningful even when LM Studio is offline — the fallback engine writes full BeSpokeHQ pitches (`aiModelUsed: 'Rule Generator (BeSpokeHQ fallback)'`).

---

## Setup on your Mac

```bash
cd bespokehq-lead-engine
cp .env.example .env        # then open .env and paste your GROQ_API_KEY
npm install
npm start                   # → http://127.0.0.1:5050 (loopback only — your machine only)
```

Requirements: Node 18+. **All keys live in `.env`** — the engine loads it on boot and every part (AI brain, site sync, ports) reads from it. **No local model needed** — with a free Groq key the AI runs in the cloud; without any key the Rule Generator writes pitches offline.

> **Fresh start policy:** do NOT copy the old generator's `data/` folder over this one. This build begins with zero leads, an empty contacted-domains ledger and default settings — all BeSpokeHQ data gets created from scratch. If you ever want to wipe back to factory: `npm run reset-data`.

### Gmail sending setup (once)
1. Google Account → Security → **2-Step Verification ON** (required).
2. Google Account → search "App passwords" → create one for "Mail".
3. Open `.env` → paste the code after `SMTP_PASS=` (host/user/From are pre-filled for Gmail). Save → `npm start` → **Send Test Email** in Settings. (The Settings form also works; `.env` wins.)
> 💸 **Costs: everything above is free.** Groq's key is free (no card), Gmail app passwords are free, and you do **not** need to buy a domain — mail sends from your normal Gmail address. Gmail caps regular accounts at ~500 recipients/day; the engine's daily caps sit far below that.

> ⚠️ The old zip contained a live SMTP password. If that password is still active anywhere, **rotate it** (remove + recreate the app password) before going live.

### AI brain — Groq (recommended) · Claude (optional) · LM Studio (optional)
The engine is multi-provider. `auto` mode chains them: **Groq → Claude → LM Studio**, with the built-in Rule Generator as the never-fail floor.

**Groq (free, recommended — no RAM cost, 70B-quality, ~2s pitches):**
1. Get a key at **console.groq.com/keys** (free, no card).
2. Open `.env` → paste it after `GROQ_API_KEY=` → save → `npm start`. (The CRM Settings → AI Brain also works; values in `.env` always win.)
3. Model defaults to `llama-3.3-70b-versatile` (override: Settings → Groq model / `GROQ_MODEL`).

**Claude (whenever you have a key):** paste an Anthropic key in Settings → AI Brain (or `ANTHROPIC_API_KEY=…`). Model defaults to `claude-sonnet-4-5`.
**LM Studio (local, optional):** as before on `127.0.0.1:1234` — see `LM-STUDIO-SETUP.md`.

Keys live on this machine only (env or settings.json) — never synced to the site, never written into pitches. Which brain wrote each pitch is stamped on the lead (`aiModelUsed`) and shown in the console (chip + pitch drawer).

---

## Testing

### Automated (34 checks)
```bash
npm test
```
Covers: brand gate, plan matching (all 3 offers), no-repitch rotation, fallback templates (email + form + LinkedIn), placeholder abort, no-fabricated-audits, server boot/loopback, create→score→outreach flow, CLIENT_LAUNCH mode, LinkedIn-as-manual-assist (never a real send), cross-origin rejection, unreachable-lead email block. The suite resets `data/` to pristine seeds when it finishes.

### Manual smoke (5 minutes)
1. `npm start` → open http://127.0.0.1:5050 — header reads **BeSpokeHQ. AI LEAD ENGINE**; the leads table is empty (fresh start).
2. Discover → **By URL**: a real slow local-business site → lead appears with plan badge + pitch. Email: BeSpokeHQ offer, Evan sign-off, real measured seconds.
3. Open the pitch → tabs: **Cold Email · Contact Form · LinkedIn Note · Reddit DM · NextDoor DM** — LinkedIn Note carries the ≤300-char connection note.
4. **Send from My Account** with no SMTP configured → your mail client opens pre-filled (CLIENT_LAUNCH mode) — nothing actually sends.
5. LinkedIn tab → **Copy & Open Target Page** → pitch copied, prospect's profile opens — sending it logs a manual touchpoint only.
6. Try an unreachable URL → lead marked **Unreachable**, no pitch, cannot be emailed.
7. `npm run reset-data` → back to zero.

---

## Files
```
server.js                  Express app — 127.0.0.1 bind, same-origin guard, Email = sole real sender
services/lmStudio.js       Evan persona · deterministic plan matching · copy-deck templates (email/form/LinkedIn) · fallback engine
services/emailer.js        BeSpokeHQ templates · placeholder abort · opt-out on auto · pitchHistory
services/db.js             atomic writes · settings auto-clean · plan fields
services/auditor.js        honest unreachable (no mock data)
services/discovery.js      unreachable → 'Unreachable' lead; engines unchanged
services/autopilot.js      Unreachable excluded everywhere · atomic ledger · (OFF by default)
services/bridge.js         site sync: dirty-set → signed POST /api/leads-ingest · 60s flush · retry queue
scripts/backfill-to-site.mjs  one-off idempotent full push to the site
public/                    rebranded UI (5 pitch tabs, plan badge)
scripts/reset-data.mjs     npm run reset-data — factory wipe
test/rebrand.test.mjs      the 34-check suite
data/                      your local brain — ships empty; secrets never belong here
```

## Site sync (the bridge — step 2 of the sequence) ✅
The engine pushes every create/update/delete to bespoke-hq.com's signed ingest endpoint (`POST /api/leads-ingest`, HMAC-SHA256 + 5-min replay window, updatedAt-wins, tombstoned deletes). The site's README lives at `bespokehq/leadgen-phase2/README.md` (site-side files + env setup).

**Turn sync on:**
```bash
export INGEST_URL="https://bespoke-hq.com/api/leads-ingest"
export INGEST_SECRET="<LEADS_INGEST_SECRET from the site>"
npm start          # boot log: [bridge] live → …
```
- Flush every 60s (configurable `bridgeIntervalMs` / `BRIDGE_INTERVAL_MS`); failed pushes persist to `data/bridge-queue.json` and drain automatically when the site returns.
- `scripts/backfill-to-site.mjs` = one-off idempotent push of ALL local leads (chunked, 200/batch).
- The engine never holds your DATABASE_URL — one secret, one writable table, that's all.
- Full bridge tests: `node test/bridge.test.mjs` (6 checks: signature, push, tombstone, offline drain).

## Next steps (agreed sequence)
1. ✅ Rebrand + hardening + local run — omnichannel pitches, Gmail-only sending, fresh data
2. ✅ Bridge + ingest → Neon — signed door live (site folder: `leadgen-phase2/`)
3. ⬜ Admin Leads tab on bespoke-hq.com
4. ⬜ Hosting / autopilot go-live decisions

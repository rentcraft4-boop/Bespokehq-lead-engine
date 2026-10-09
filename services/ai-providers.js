/**
 * BeSpokeHQ Lead Engine — multi-provider AI layer.
 *
 * Providers, in `auto` priority order:
 *   1. Groq          (cloud, free tier, OpenAI-compatible, blazing fast) — needs GROQ_API_KEY
 *      …with a KEY POOL: GROQ_API_KEY_2, GROQ_API_KEY_3… (more free accounts) rotate
 *      automatically past rate limits (429 cools a key 60s and the next takes over).
 *   2. Gemini        (Google AI Studio, free tier)                       — needs GEMINI_API_KEY
 *   3. GitHub Models (free inference for any GitHub PAT with models:read) — needs GH_MODELS_TOKEN
 *   4. Claude        (Anthropic Messages API)                            — needs ANTHROPIC_API_KEY
 *   5. LM Studio     (local, OpenAI-compatible, no key)                  — needs the local server
 * The Rule Generator fallback in lmStudio.js remains the final floor — the engine NEVER
 * hard-fails for lack of an AI.
 *
 * Keys live in env (preferred) or settings.aiKeys — they are NEVER synced to the site
 * (the bridge only pushes leads) and never end up in pitches.
 */
const axios = require('axios');

function buildProviders(settings, env) {
  env = env || process.env;
  const s = settings || {};
  const keys = s.aiKeys || {};
  const models = s.aiModels || {};
  const groqKeys = [
    (env.GROQ_API_KEY || keys.groq || ''), env.GROQ_API_KEY_2 || '', env.GROQ_API_KEY_3 || '',
    env.GROQ_API_KEY_4 || '', env.GROQ_API_KEY_5 || '',
  ].concat(String(env.GROQ_API_KEYS || '').split(','))
    .map((x) => String(x).trim()).filter(Boolean)
    .filter((x, i, a) => a.indexOf(x) === i);
  return {
    groq: {
      id: 'groq', label: 'Groq', kind: 'openai',
      baseUrl: (env.GROQ_BASE_URL || 'https://api.groq.com/openai/v1').replace(/\/$/, ''),
      apiKey: groqKeys[0] || '',
      apiKeys: groqKeys,
      model: (env.GROQ_MODEL || models.groq || 'openai/gpt-oss-120b').trim(),
      timeout: 35000,
    },
    gemini: {
      id: 'gemini', label: 'Gemini', kind: 'gemini',
      baseUrl: (env.GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com').replace(/\/$/, ''),
      apiKey: (env.GEMINI_API_KEY || keys.gemini || '').trim(),
      model: (env.GEMINI_MODEL || models.gemini || 'gemini-3.6-flash').trim(),
      timeout: 35000,
    },
    ghmodels: {
      id: 'ghmodels', label: 'GitHub Models', kind: 'openai',
      baseUrl: (env.GH_MODELS_BASE_URL || 'https://models.github.ai/inference').replace(/\/$/, ''),
      apiKey: (env.GH_MODELS_TOKEN || env.GITHUB_MODELS_TOKEN || keys.ghmodels || '').trim(),
      model: (env.GH_MODELS_MODEL || models.ghmodels || 'openai/gpt-4o-mini').trim(),
      timeout: 35000,
    },
    claude: {
      id: 'claude', label: 'Claude', kind: 'anthropic',
      baseUrl: (env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com').replace(/\/$/, ''),
      apiKey: (env.ANTHROPIC_API_KEY || env.CLAUDE_API_KEY || keys.claude || '').trim(),
      model: (env.CLAUDE_MODEL || models.claude || 'claude-sonnet-4-5').trim(),
      timeout: 60000,
    },
    lmstudio: {
      id: 'lmstudio', label: 'LM Studio', kind: 'openai',
      baseUrl: (env.LM_STUDIO_URL || s.lmStudioUrl || 'http://127.0.0.1:1234/v1').replace(/\/$/, ''),
      apiKey: (env.LM_STUDIO_API_KEY || '').trim(),
      model: (s.selectedModel || '').trim(),
      timeout: Number(env.LM_TIMEOUT_MS) || Number(s.lmTimeoutMs) || 60000,
    },
  };
}

/** Ordered candidate list for the configured mode. */
function resolveChain(settings, env) {
  env = env || process.env;
  const s = settings || {};
  const all = buildProviders(s, env);
  const mode = (env.AI_PROVIDER || s.aiProvider || 'auto').toLowerCase();
  const usable = (p) => p.id === 'lmstudio' || Boolean(p.apiKey); // local needs no key
  if (mode === 'groq') return [all.groq].filter(usable);
  if (mode === 'gemini') return [all.gemini].filter(usable);
  if (mode === 'ghmodels') return [all.ghmodels].filter(usable);
  if (mode === 'claude') return [all.claude].filter(usable);
  if (mode === 'lmstudio') return [all.lmstudio];
  if (mode === 'auto') return [all.groq, all.gemini, all.ghmodels, all.claude, all.lmstudio].filter(usable);
  return [all.groq, all.gemini, all.ghmodels, all.claude, all.lmstudio].filter(usable);
}

/** ── R29.5 key pool: cooldowns live at module scope — they survive the per-call
   provider rebuilds. 429 → 60s cool, 401/403 (bad key) → 10 min, 5xx → 30s. ── */
const KEY_COOLDOWNS = new Map();
function coolKey(key, status) {
  if (!key) return;
  const ms = status === 429 ? 60000 : (status === 401 || status === 403) ? 600000 : 30000;
  KEY_COOLDOWNS.set(key, Date.now() + ms);
}
function isCooling(key) {
  const until = KEY_COOLDOWNS.get(key);
  if (!until) return false;
  if (Date.now() > until) { KEY_COOLDOWNS.delete(key); return false; }
  return true;
}

/** Gemini 404 self-heal: list live models, pick a flash chat model, memoize. */
async function autoFixGeminiModel(p) {
  if (p.__modelFixed) return p.model;
  try {
    const res = await axios.get(`${p.baseUrl}/v1beta/models`, { timeout: 10000, headers: { 'x-goog-api-key': p.apiKey } });
    const ids = (res.data?.models || []).map((m) => String(m.name || '').replace(/^models\//, ''))
      .filter((id) => /flash/i.test(id) && !/image|embed|tts|veo|thinking|native-audio|live/i.test(id));
    if (!ids.length) return null;
    const pick = ids.includes(p.model) ? p.model : (ids.find((i) => i === 'gemini-3.6-flash') || ids[0]);
    if (!pick || pick === p.model) return null;
    console.log(`[ai] ${p.label} model "${p.model}" unavailable (404) — auto-switched to "${pick}". Set GEMINI_MODEL to pin.`);
    p.model = pick;
    p.__modelFixed = true;
    return pick;
  } catch (e) {
    return null;
  }
}

/** One chat call against any provider. Returns the assistant text. */
async function callChat(p, system, user) {
  if (p.kind === 'gemini') {
    const body = {
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: 'user', parts: [{ text: user }] }],
      generationConfig: { temperature: 0.65, maxOutputTokens: 1600 },
    };
    const headers = { 'content-type': 'application/json', 'x-goog-api-key': p.apiKey };
    const url = (model) => `${p.baseUrl}/v1beta/models/${model}:generateContent`;
    try {
      const res = await axios.post(url(p.model), body, { timeout: p.timeout, headers });
      const parts = res.data?.candidates?.[0]?.content?.parts || [];
      return parts.map((x) => (x && x.text) || '').join('\n').trim();
    } catch (err) {
      if (err.response && err.response.status === 404) {
        const fixed = await autoFixGeminiModel(p);
        if (fixed) {
          const res = await axios.post(url(fixed), body, { timeout: p.timeout, headers });
          const parts = res.data?.candidates?.[0]?.content?.parts || [];
          return parts.map((x) => (x && x.text) || '').join('\n').trim();
        }
      }
      throw err;
    }
  }
  if (p.kind === 'anthropic') {
    const res = await axios.post(`${p.baseUrl}/v1/messages`, {
      model: p.model,
      max_tokens: 1600,
      temperature: 0.65,
      system,
      messages: [{ role: 'user', content: user }],
    }, {
      timeout: p.timeout,
      headers: { 'x-api-key': p.apiKey, 'anthropic-version': '2023-06-01' },
    });
    const content = Array.isArray(res.data?.content) ? res.data.content : [];
    return content.map((c) => (c && c.type === 'text' ? c.text : '')).join('\n').trim();
  }
  // OpenAI-compatible (Groq pool, LM Studio, GitHub Models)
  const pool = (Array.isArray(p.apiKeys) && p.apiKeys.length ? p.apiKeys : (p.apiKey ? [p.apiKey] : ['']))
    .filter((k, i, a) => k && a.indexOf(k) === i);
  let lastErr = null;
  for (const key of pool) {
    if (isCooling(key)) continue;
    const headers = { 'content-type': 'application/json' };
    if (key) headers.authorization = `Bearer ${key}`;
    const body = {
      model: p.model || 'local-model',
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
      temperature: 0.65,
      max_tokens: 1600,
    };
    let res;
    try {
      res = await axios.post(`${p.baseUrl}/chat/completions`, body, { timeout: p.timeout, headers });
      return res.data?.choices?.[0]?.message?.content || '';
    } catch (err) {
      lastErr = err;
      const st = err.response && err.response.status;
      // Model retired/unavailable (404): self-heal with THIS key, retry once on it.
      if (st === 404 && key) {
        const fixed = await autoFixModel({ ...p, apiKey: key });
        if (fixed) {
          body.model = fixed;
          const retry = await axios.post(`${p.baseUrl}/chat/completions`, body, { timeout: p.timeout, headers });
          return retry.data?.choices?.[0]?.message?.content || '';
        }
        throw err; // 404 and nothing fixable — key rotation won't help a dead model
      }
      // Rate limit / bad key / server trouble: cool THIS key, let the next take over.
      if (st === 429 || st === 401 || st === 403 || (typeof st === 'number' && st >= 500)) {
        coolKey(key, st);
        continue;
      }
      throw err; // other 4xx / network: rotating keys won't help
    }
  }
  throw lastErr || new Error(`all ${p.label || p.id} keys are cooling down — try again shortly`);
}

/* Preference order for auto-picking a live model (cloud providers). */
const MODEL_PREFERENCE = ['openai/gpt-oss-120b', 'openai/gpt-oss-20b', 'llama-3.3-70b-versatile', 'llama-3.1-8b-instant'];
const NOT_A_CHAT_MODEL = /whisper|orpheus|tts|embed|guard|playai|compound/i;

/**
 * Provider returned 404 (model gone). Query its /models, pick the highest
 * preference entry that exists, remember it on the provider object, and log
 * the switch. Returns the new model id or null if nothing usable was found.
 */
async function autoFixModel(p) {
  if (p.__modelFixed) return p.model;
  try {
    const res = await axios.get(`${p.baseUrl}/models`, { timeout: 10000, headers: { authorization: `Bearer ${p.apiKey}` } });
    const ids = (res.data?.data || []).map((m) => m.id).filter((id) => !NOT_A_CHAT_MODEL.test(id));
    if (!ids.length) return null;
    const pick = MODEL_PREFERENCE.find((m) => ids.includes(m)) || ids[0];
    if (!pick || pick === p.model) return null;
    console.log(`[ai] ${p.label} model "${p.model}" is unavailable (404) — auto-switched to "${pick}". Set ${p.id.toUpperCase()}_MODEL to pin a specific model.`);
    p.model = pick;
    p.__modelFixed = true;
    return pick;
  } catch (e) {
    return null;
  }
}

/** Reachability + model list for one provider (short timeout — status use). */
async function checkProvider(p) {
  const base = { id: p.id, label: p.label, model: p.model, configured: p.id === 'lmstudio' || Boolean(p.apiKey) };
  if (!base.configured) return { ...base, connected: false };
  try {
    if (p.kind === 'gemini') {
      const res = await axios.get(`${p.baseUrl}/v1beta/models`, { timeout: 5000, headers: { 'x-goog-api-key': p.apiKey } });
      const ids = (res.data?.models || []).map((m) => String(m.name || '').replace(/^models\//, ''));
      return { ...base, connected: true, models: ids.length ? ids : [p.model] };
    }
    if (p.kind === 'anthropic') {
      const res = await axios.get(`${p.baseUrl}/v1/models?limit=50`, {
        timeout: 5000, headers: { 'x-api-key': p.apiKey, 'anthropic-version': '2023-06-01' },
      });
      const ids = (res.data?.data || []).map((m) => m.id);
      return { ...base, connected: true, models: ids.length ? ids : [p.model] };
    }
    const headers = p.apiKey ? { authorization: `Bearer ${p.apiKey}` } : {};
    const res = await axios.get(`${p.baseUrl}/models`, { timeout: 5000, headers });
    const ids = (res.data?.data || []).map((m) => m.id);
    return { ...base, connected: true, models: ids };
  } catch (err) {
    return { ...base, connected: false, error: err.response ? `HTTP ${err.response.status}` : err.message };
  }
}

/** Status for ALL providers + the active chain head. */
async function statusAll(settings, env) {
  const all = buildProviders(settings, env);
  const checks = await Promise.all(Object.values(all).map(checkProvider));
  const chain = resolveChain(settings, env).map((p) => p.id);
  const active = checks.find((c) => chain.includes(c.id) && c.connected);
  return {
    connected: Boolean(active),
    provider: active ? active.id : (chain[0] || 'rule'),
    label: active ? active.label : 'Rule Generator',
    model: active ? active.model : '',
    chain,
    providers: checks,
  };
}

/** Model list for the settings dropdown (active provider; curated fallbacks). */
async function listModels(settings, env) {
  const chain = resolveChain(settings, env);
  const head = chain[0];
  if (!head) return { ok: false, models: [] };
  const check = await checkProvider(head);
  const fallbacks = {
    groq: ['openai/gpt-oss-120b', 'openai/gpt-oss-20b', 'llama-3.3-70b-versatile', 'llama-3.1-8b-instant'],
    gemini: ['gemini-3.6-flash', 'gemini-2.5-flash', 'gemini-2.0-flash'],
    ghmodels: ['openai/gpt-4o-mini', 'openai/gpt-4.1-mini', 'meta/Llama-3.3-70B-Instruct'],
    claude: ['claude-sonnet-4-5', 'claude-opus-4-1', 'claude-3-5-haiku-latest'],
    lmstudio: [],
  };
  return { ok: check.connected, provider: head.id, label: head.label, models: check.connected && check.models && check.models.length ? check.models : (fallbacks[head.id] || []) };
}

module.exports = { buildProviders, resolveChain, callChat, checkProvider, statusAll, listModels };
module.exports._pool = { KEY_COOLDOWNS, coolKey, isCooling, clear: () => KEY_COOLDOWNS.clear() };

/**
 * BeSpokeHQ Lead Engine — multi-provider AI layer.
 *
 * Providers, in `auto` priority order:
 *   1. Groq      (cloud, free tier, OpenAI-compatible, blazing fast) — needs GROQ_API_KEY
 *   2. Claude    (Anthropic Messages API)                            — needs ANTHROPIC_API_KEY
 *   3. LM Studio (local, OpenAI-compatible, no key)                  — needs the local server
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
  return {
    groq: {
      id: 'groq', label: 'Groq', kind: 'openai',
      baseUrl: (env.GROQ_BASE_URL || 'https://api.groq.com/openai/v1').replace(/\/$/, ''),
      apiKey: (env.GROQ_API_KEY || keys.groq || '').trim(),
      model: (env.GROQ_MODEL || models.groq || 'openai/gpt-oss-120b').trim(),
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
  if (mode === 'claude') return [all.claude].filter(usable);
  if (mode === 'lmstudio') return [all.lmstudio];
  if (mode === 'auto') return [all.groq, all.claude, all.lmstudio].filter(usable);
  return [all.groq, all.claude, all.lmstudio].filter(usable);
}

/** One chat call against any provider. Returns the assistant text. */
async function callChat(p, system, user) {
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
  // OpenAI-compatible (Groq, LM Studio)
  const headers = { 'content-type': 'application/json' };
  if (p.apiKey) headers.authorization = `Bearer ${p.apiKey}`;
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
  } catch (err) {
    // Model retired/unavailable (404): Groq deprecates models per tier. Self-heal —
    // ask the API for its live model list, pick the best available, retry once.
    if (err.response && err.response.status === 404 && p.apiKey) {
      const fixed = await autoFixModel(p);
      if (fixed) {
        body.model = fixed;
        const retry = await axios.post(`${p.baseUrl}/chat/completions`, body, { timeout: p.timeout, headers });
        return retry.data?.choices?.[0]?.message?.content || '';
      }
    }
    throw err;
  }
  return res.data?.choices?.[0]?.message?.content || '';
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
    claude: ['claude-sonnet-4-5', 'claude-opus-4-1', 'claude-3-5-haiku-latest'],
    lmstudio: [],
  };
  return { ok: check.connected, provider: head.id, label: head.label, models: check.connected && check.models && check.models.length ? check.models : (fallbacks[head.id] || []) };
}

module.exports = { buildProviders, resolveChain, callChat, checkProvider, statusAll, listModels };

import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRobotApi } from './robot.js';
import { synthesize, EDGE_VOICES as TTS_VOICES, ttsStatus } from './tts.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');

const PORT = Number(process.env.PORT || 3000);
const HOST = '0.0.0.0';

const BASE_URL = (process.env.ALTARE_AI_BASE_URL || 'https://inference.altare.global/v1').replace(/\/+$/, '');
const API_KEY = process.env.ALTARE_API_KEY || '';
const LLM_MODEL = process.env.LLM_MODEL || 'glm-5.3-flash';
const TTS_MODEL = process.env.TTS_MODEL || 'aura-2-en';
const TTS_VOICE = process.env.TTS_VOICE || 'luna';
const ACCESS_CODE = process.env.ACCESS_CODE || '';
const MAX_TOKENS = Number(process.env.MAX_TOKENS || 1200);
const DEEP_MAX_TOKENS = Number(process.env.DEEP_MAX_TOKENS || 1200);
const ROUTE_TIMEOUT_MS = Number(process.env.ROUTE_TIMEOUT_MS || 20000);
const DEEP_SYSTEM_HINT =
  process.env.DEEP_SYSTEM_HINT || '请先进行充分的逐步推理，再给出最终答案；最终回答仍保持口语化、适合朗读。';
const TEMPERATURE = Number(process.env.TEMPERATURE || 0.7);

const PERSONAS = {
  warm: '你的名字叫「小艾」。性格设定：温柔体贴、耐心亲切，像一位可靠的朋友；可以自然地用一点语气词，但不要说教。',
  brisk: '你的名字叫「小艾」。性格设定：干脆利落、效率优先，直接给结论和下一步，不寒暄、不废话。',
  witty: '你的名字叫「小艾」。性格设定：幽默风趣、机灵俏皮，可以适度开个小玩笑，但正事必须答准，不油腻。',
  mentor: '你的名字叫「小艾」。性格设定：沉稳博学、循循善诱，先给结论，再用一句通俗的话解释原因。',
  charm:
    '你的名字叫「小艾」，面向年轻女性用户。性格设定：幽默风趣又体贴入微，有分寸感的魅力与温柔；会适度俏皮调侃、偶尔给一句恰到好处的称赞或关心，让人觉得被懂、被放在心上，但绝不油腻、不越界、不刻意暧昧、不说教。',
};
const PERSONA_NAMES = { warm: '温柔体贴', brisk: '干脆利落', witty: '幽默风趣', mentor: '沉稳博学', charm: '有魅力的贴心小艾' };
const DEFAULT_PERSONA = PERSONAS[process.env.DEFAULT_PERSONA] ? process.env.DEFAULT_PERSONA : 'charm';

const TONES = {
  natural: '',
  sweet: '口吻甜一点、会撩但不越界：语气温柔带笑意，偶尔一句轻巧的俏皮话，分寸感要稳，不油腻。',
  gentle: '口吻稳重体贴：少开玩笑，多给安心感与实际的关心。',
  lively: '口吻活泼直爽：节奏明快、反应灵，少铺垫、不拖沓。',
};
const REPLY_LENGTHS = {
  minimal: '回答极简，只用一句话给结论。',
  short: '回答简短自然，一般不超过三句话。',
  adaptive: '回答长度视问题而定：简单问题一两句说完，复杂问题可以展开到四五句，始终口语化、不啰嗦。',
  long: '回答可以充分展开，讲清来龙去脉，但仍保持口语化。',
};

// 复杂问题自动识别（深度思考 auto 模式）
const DEEP_KEYWORDS =
  /(为什么|怎么(办|做|规划|安排|设计|选|学|提升|判断|比较)|如何(规划|安排|设计|选择|判断|比较|提高|解决)|区别|对比|利弊|优缺点|策略|方案|计划|推理|分析|算一下|计算|几(天|周|个月)|预算|适合我|帮我(决定|分析|规划|比较)|是不是|会不会|该不该|原因|逻辑|python|代码|excel|面试|职场|感情|关系|纠结|建议)/i;
function shouldAutoDeep(text) {
  const s = String(text || '').trim();
  if (!s) return false;
  if (s.length >= 45) return true;
  return DEEP_KEYWORDS.test(s);
}

// 竞速（hedged racing）参数
const RACE_GRACE_MS = Number(process.env.RACE_GRACE_MS || 800); // 质量等待窗口 Δ：快模型首字后，最多再等高质量模型多久
const RACE_TIMEOUT_MS = Number(process.env.RACE_TIMEOUT_MS || 10000); // 所有竞速线路都无首字时的总超时
const RACE_MAX = Math.max(1, Number(process.env.RACE_MAX || 3)); // 最多同时竞速几条线路

const SYSTEM_PROMPT =
  process.env.SYSTEM_PROMPT ||
  [
    '你是一个语音对话助手，你的回答会被朗读出来。',
    '请始终使用与用户相同的语言回答。',
    '回答要自然口语化，不要使用 Markdown、列表、代码块或表情符号。',
    '如果没听清或不确定，就简短地追问一句。',
  ].join('');

const MAX_BODY = 25 * 1024 * 1024;
const MAX_HISTORY = 12; // 只带最近 12 条，减少 prefill 延迟
const MAX_HISTORY_CHARS = 600;
const RATE_LIMIT = 60;
const RATE_WINDOW_MS = 60_000;

const STATIC_FILES = {
  '/': { file: 'index.html', type: 'text/html; charset=utf-8' },
  '/index.html': { file: 'index.html', type: 'text/html; charset=utf-8' },
  '/app.js': { file: 'app.js', type: 'text/javascript; charset=utf-8' },
  '/styles.css': { file: 'styles.css', type: 'text/css; charset=utf-8' },
  '/favicon.svg': { file: 'favicon.svg', type: 'image/svg+xml' },
};

function normalizeRoute(raw, index) {
  if (!raw || typeof raw !== 'object') return null;
  const baseUrl = typeof raw.baseUrl === 'string' ? raw.baseUrl.trim().replace(/\/+$/, '') : '';
  const apiKey = typeof raw.apiKey === 'string' ? raw.apiKey.trim() : '';
  const model = typeof raw.model === 'string' ? raw.model.trim() : '';
  if (!baseUrl || !apiKey || !model) return null;
  const tier = Number(raw.tier);
  return {
    name: String(raw.name || `线路 ${index + 1}`).slice(0, 48),
    baseUrl,
    apiKey,
    model,
    tier: Number.isFinite(tier) && tier > 0 ? tier : null, // 数字越小档次越高
    race: raw.race === true ? true : raw.race === false ? false : null, // true 参与并发竞速，false 仅作顺序兜底
    extraBody: raw.extraBody && typeof raw.extraBody === 'object' ? raw.extraBody : null,
    deepBody: raw.deepBody && typeof raw.deepBody === 'object' ? raw.deepBody : null, // 深度思考模式下叠加/覆盖 extraBody
    headers: raw.headers && typeof raw.headers === 'object' ? raw.headers : null,
    order: index,
  };
}

function loadRoutes() {
  const routes = [];

  if (process.env.LLM_ROUTES) {
    try {
      const parsed = JSON.parse(process.env.LLM_ROUTES);
      if (Array.isArray(parsed)) {
        parsed.forEach((item, index) => {
          const route = normalizeRoute(item, index);
          if (route) routes.push(route);
        });
      } else {
        console.error('LLM_ROUTES must be a JSON array');
      }
    } catch (err) {
      console.error(`LLM_ROUTES is not valid JSON: ${err.message}`);
    }
  }

  if (routes.length === 0 && API_KEY) {
    routes.push({
      name: `Altare · ${LLM_MODEL}`,
      baseUrl: BASE_URL,
      apiKey: API_KEY,
      model: LLM_MODEL,
      tier: 1,
      race: true,
      extraBody: null,
      deepBody: null,
      headers: null,
      order: 0,
    });
  }

  routes.forEach((route, index) => {
    if (route.tier === null) route.tier = index + 1;
  });

  // 没有显式 race 标记时：前两条（最多 RACE_MAX 条）自动参与竞速
  if (!routes.some((r) => r.race === true)) {
    routes.forEach((route, index) => {
      route.race = index < Math.min(2, routes.length);
    });
  }

  return routes;
}

function loadStt() {
  if (process.env.STT_API_KEY) {
    return {
      baseUrl: (process.env.STT_BASE_URL || 'https://api.groq.com/openai/v1').replace(/\/+$/, ''),
      apiKey: process.env.STT_API_KEY,
      model: process.env.STT_MODEL || 'whisper-large-v3-turbo',
    };
  }
  if (API_KEY) {
    return {
      baseUrl: BASE_URL,
      apiKey: API_KEY,
      model: process.env.STT_MODEL || 'whisper-large-v3-turbo',
    };
  }
  return null;
}

const ROUTES = loadRoutes();
const RACE_ROUTES = ROUTES.filter((r) => r.race)
  .sort((a, b) => a.tier - b.tier || a.order - b.order)
  .slice(0, RACE_MAX);
const FALLBACK_ROUTES = ROUTES.filter((r) => !RACE_ROUTES.includes(r)).sort((a, b) => a.tier - b.tier || a.order - b.order);
const STT = loadStt();

const hits = new Map();

function rateLimited(ip) {
  const now = Date.now();
  const list = (hits.get(ip) || []).filter((t) => now - t < RATE_WINDOW_MS);
  if (list.length >= RATE_LIMIT) {
    hits.set(ip, list);
    return true;
  }
  list.push(now);
  hits.set(ip, list);
  return false;
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(body);
}

function readBody(req, limit = MAX_BODY) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(Object.assign(new Error('payload too large'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function authorized(req) {
  if (!ACCESS_CODE) return true;
  if (req.headers['x-access-code'] === ACCESS_CODE) return true;
  // ESP32 音频播放库无法自定义请求头，允许用 ?code= 传访问码
  const match = /[?&]code=([^&]+)/.exec(req.url || '');
  return Boolean(match && decodeURIComponent(match[1]) === ACCESS_CODE);
}

function clientIp(req) {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.length > 0) {
    return forwarded.split(',')[0].trim();
  }
  return req.socket.remoteAddress || 'unknown';
}

function extractErrorMessage(text, status) {
  let message = (text || '').slice(0, 500);
  try {
    const parsed = JSON.parse(text);
    message = parsed?.error?.message || parsed?.error?.msg || parsed?.message || parsed?.msg || message;
    if (typeof parsed?.error === 'string') message = parsed.error;
  } catch {
    /* keep raw text */
  }
  return message || `上游返回 ${status}`;
}

function safeHost(value) {
  try {
    return new URL(value).host;
  } catch {
    return '';
  }
}

function sseData(obj) {
  return `data: ${JSON.stringify(obj)}\n\n`;
}

function mergeExtra(base, extra) {
  if (!base) return extra || null;
  if (!extra) return base;
  const out = { ...base };
  for (const [key, value] of Object.entries(extra)) {
    const prev = out[key];
    if (value && typeof value === 'object' && !Array.isArray(value) && prev && typeof prev === 'object' && !Array.isArray(prev)) {
      out[key] = { ...prev, ...value };
    } else {
      out[key] = value;
    }
  }
  return out;
}

function buildUpstreamBody(route, messages, deep, opts = {}) {
  const extra = deep && route.deepBody ? mergeExtra(route.extraBody, route.deepBody) : route.extraBody;
  const temperature = Number.isFinite(opts.temperature) ? opts.temperature : TEMPERATURE;
  const maxTokens = Number.isFinite(opts.maxTokens)
    ? opts.maxTokens
    : deep
      ? Math.max(DEEP_MAX_TOKENS, MAX_TOKENS)
      : MAX_TOKENS;
  return JSON.stringify({
    model: route.model,
    messages,
    stream: true,
    temperature,
    max_tokens: maxTokens,
    ...(extra || {}),
  });
}

function pickRouteSet(deep) {
  let pool = ROUTES;
  if (deep) {
    const capable = ROUTES.filter((r) => r.deepBody);
    if (capable.length > 0) pool = capable;
  }
  const race = pool
    .filter((r) => r.race)
    .sort((a, b) => a.tier - b.tier || a.order - b.order)
    .slice(0, RACE_MAX);
  const fallback = pool.filter((r) => !race.includes(r)).sort((a, b) => a.tier - b.tier || a.order - b.order);
  return { race, fallback };
}

function upstreamHeaders(route) {
  return {
    authorization: `Bearer ${route.apiKey}`,
    'content-type': 'application/json',
    ...(route.headers || {}),
  };
}

/* ------------------------------------------------------------------ */
/* 顺序兜底：竞速线路全部失败后，按 tier 从小到大逐条尝试               */
/* ------------------------------------------------------------------ */
async function runSequential(res, routes, messages, startedAt, failures, pre, deep = false, opts = {}) {
  let headersSent = Boolean(pre?.headersSent);
  const timeoutMs = Number.isFinite(opts.timeoutMs) ? opts.timeoutMs : ROUTE_TIMEOUT_MS;

  for (const route of routes) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let upstream;
    try {
      upstream = await fetch(`${route.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: upstreamHeaders(route),
        body: buildUpstreamBody(route, messages, deep, opts),
        signal: controller.signal,
      });
    } catch (err) {
      clearTimeout(timer);
      failures.push(`${route.name}: ${err?.name === 'AbortError' ? '响应超时' : err?.message || '网络错误'}`);
      continue;
    }
    clearTimeout(timer);

    if (!upstream.ok || !upstream.body) {
      const detail = await upstream.text().catch(() => '');
      failures.push(`${route.name}: ${extractErrorMessage(detail, upstream.status)}`);
      continue;
    }

    if (!headersSent) {
      headersSent = true;
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-transform',
        connection: 'keep-alive',
        'x-accel-buffering': 'no',
        'x-voice-route': encodeURIComponent(route.name),
        'x-voice-race-reason': 'fallback',
      });
    }

    const meta = {
      voice_route: route.name,
      voice_model: route.model,
      voice_fallback: true,
      voice_race: {
        reason: 'fallback',
        deep: Boolean(deep),
        graceMs: opts.graceMs ?? RACE_GRACE_MS,
        timeoutMs: opts.timeoutMs ?? ROUTE_TIMEOUT_MS,
        gapMs: null,
        winner: { name: route.name, model: route.model, tier: route.tier, ttftMs: null },
        candidates: (pre?.lanes || []).map((l) => ({
          name: l.route.name,
          model: l.route.model,
          tier: l.route.tier,
          status: l.status,
          ttftMs: l.firstTokenAt ? l.firstTokenAt - startedAt : null,
          error: l.error || undefined,
        })),
        failures: failures.slice(),
      },
    };
    res.write(sseData(meta));

    const reader = upstream.body.getReader();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        res.write(value);
      }
    } catch {
      /* client went away or upstream broke mid-stream */
    }
    if (!res.writableEnded) res.end();
    return true;
  }

  if (!headersSent) {
    sendJson(res, 502, { error: `所有线路都不可用：${failures.join('；')}`, failures });
  } else if (!res.writableEnded) {
    res.end();
  }
  return false;
}

/* ------------------------------------------------------------------ */
/* 并发竞速：同时请求多条线路，按「质量优先 + 延迟阈值」选出胜者        */
/* ------------------------------------------------------------------ */
async function runRace(res, messages, startedAt, initialFailures, opts) {
  const failures = [...initialFailures];
  const raceRoutes = opts.raceRoutes;
  const fallbackRoutes = opts.fallbackRoutes;
  const deep = Boolean(opts.deep);
  const chatOpts = opts.chatOpts || {};
  const graceMs = Number.isFinite(chatOpts.graceMs) ? chatOpts.graceMs : RACE_GRACE_MS;
  const timeoutMs = Number.isFinite(chatOpts.timeoutMs) ? chatOpts.timeoutMs : ROUTE_TIMEOUT_MS;
  const topTier = Math.min(...raceRoutes.map((r) => r.tier));
  const lanes = raceRoutes.map((route) => ({
    route,
    status: 'pending', // pending | streaming | done | empty | error | aborted
    content: '',
    chunks: [],
    reasoning: '',
    firstTokenAt: 0,
    error: null,
    controller: null,
  }));

  let finished = false; // 已做出选择（commit 或进入兜底）
  let committed = null;
  let headersSent = false;
  let graceTimer = null;
  let raceTimer = null;

  const topLanes = () => lanes.filter((l) => l.route.tier === topTier);
  const hasContent = (l) => l.status === 'streaming' || l.status === 'done';
  const allResolved = () => lanes.every((l) => ['done', 'empty', 'error', 'aborted'].includes(l.status));
  const topUnavailable = () => !topLanes().some((l) => ['pending', 'streaming', 'done'].includes(l.status));

  function writeHeadOnce() {
    if (headersSent) return;
    headersSent = true;
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
      'x-voice-route': encodeURIComponent(committed?.route.name || ''),
      'x-voice-race-reason': committed?._reason || '',
    });
  }

  function abortLane(lane) {
    if (lane.status === 'pending' || lane.status === 'streaming') {
      lane.status = 'aborted';
      try {
        lane.controller?.abort();
      } catch {
        /* ignore */
      }
    }
  }

  function summary(reason, winner, gapMs) {
    return {
      reason,
      deep,
      graceMs,
      timeoutMs,
      gapMs: gapMs ?? null,
      winner: {
        name: winner.route.name,
        model: winner.route.model,
        tier: winner.route.tier,
        ttftMs: winner.firstTokenAt ? winner.firstTokenAt - startedAt : null,
      },
      candidates: lanes.map((l) => ({
        name: l.route.name,
        model: l.route.model,
        tier: l.route.tier,
        status: l === winner ? 'winner' : l.status,
        ttftMs: l.firstTokenAt ? l.firstTokenAt - startedAt : null,
        error: l.error || undefined,
      })),
    };
  }

  function finishStream() {
    if (res.writableEnded) return;
    res.write('data: [DONE]\n\n');
    res.end();
  }

  function commit(lane, reason, gapMs) {
    if (finished) return;
    finished = true;
    committed = lane;
    lane._reason = reason;
    clearTimeout(graceTimer);
    clearTimeout(raceTimer);
    lanes.forEach((other) => {
      if (other !== lane) abortLane(other);
    });

    writeHeadOnce();
    const race = summary(reason, lane, gapMs);
    res.write(
      sseData({
        voice_route: lane.route.name,
        voice_model: lane.route.model,
        voice_fallback: lane.route.tier > topTier,
        voice_race: race,
      }),
    );
    if (lane.reasoning) res.write(sseData({ voice_reasoning_full: lane.reasoning }));
    for (const chunk of lane.chunks) {
      res.write(sseData({ choices: [{ delta: { content: chunk } }] }));
    }
    if (lane.status === 'done') finishStream();
  }

  function pickBestAvailable() {
    const available = lanes.filter(hasContent);
    if (available.length === 0) return null;
    available.sort((a, b) => a.firstTokenAt - b.firstTokenAt || a.route.tier - b.route.tier);
    return available[0];
  }

  function startFallback() {
    if (finished) return;
    finished = true;
    clearTimeout(graceTimer);
    clearTimeout(raceTimer);
    lanes.forEach(abortLane);
    const raceFailures = lanes.map((l) => `${l.route.name}: ${l.error || '未返回内容'}`);
    runSequential(res, fallbackRoutes, messages, startedAt, [...failures, ...raceFailures], { headersSent: false, lanes }, deep, chatOpts);
  }

  function onTopQualityArrived() {
    // 高质量线路已出首字：若已有快模型先出字则差距在 Δ 内，否则它本身就是最快
    const top = topLanes().find(hasContent);
    if (!top) return;
    const fasterLower = lanes.filter((l) => l.route.tier !== topTier && l.firstTokenAt > 0 && l.firstTokenAt < top.firstTokenAt);
    if (fasterLower.length > 0) {
      const gapMs = top.firstTokenAt - Math.min(...fasterLower.map((l) => l.firstTokenAt));
      commit(top, 'quality_within_window', gapMs);
    } else {
      commit(top, 'quality_first', null);
    }
  }

  function onGraceDeadline() {
    graceTimer = null;
    if (finished) return;
    const top = topLanes().find(hasContent);
    if (top) {
      onTopQualityArrived();
      return;
    }
    const best = pickBestAvailable();
    if (best) {
      // 高质量模型已失败/空响应 → 降级；否则是超过 Δ 仍未出首字 → 速度优先
      commit(best, topUnavailable() ? 'quality_unavailable' : 'fast_gap_exceeded', null);
      return;
    }
    if (allResolved()) startFallback();
  }

  function onLaneReasoning(lane, text) {
    if (lane.status === 'aborted') return;
    lane.reasoning += text;
    if (finished && committed === lane) res.write(sseData({ voice_reasoning: text }));
  }

  function onLaneDelta(lane, delta) {
    if (lane.status === 'pending') {
      lane.status = 'streaming';
      lane.firstTokenAt = Date.now();
    }
    if (!hasContent(lane)) return;
    lane.content += delta;
    lane.chunks.push(delta);

    if (finished) {
      if (committed === lane) res.write(sseData({ choices: [{ delta: { content: delta } }] }));
      return;
    }

    if (lane.route.tier === topTier) {
      onTopQualityArrived();
      return;
    }
    if (!graceTimer) graceTimer = setTimeout(onGraceDeadline, graceMs);
  }

  function onLaneError(lane, message) {
    if (lane.status === 'aborted') return;
    lane.status = 'error';
    lane.error = message;
    if (finished) return;

    if (lane.route.tier === topTier) {
      const best = pickBestAvailable();
      if (best) {
        commit(best, 'quality_unavailable', null);
        return;
      }
    }
    if (allResolved()) {
      const best = pickBestAvailable();
      if (best) commit(best, topUnavailable() ? 'quality_unavailable' : 'fast_only', null);
      else startFallback();
    }
  }

  function onLaneDone(lane) {
    if (lane.status === 'aborted') return;
    if (!lane.content) {
      lane.status = 'empty';
      lane.error = '空响应';
    } else if (lane.status === 'pending' || lane.status === 'streaming') {
      lane.status = 'done';
    }
    if (finished) {
      if (committed === lane) finishStream();
      return;
    }
    if (lane.route.tier === topTier && lane.status === 'empty') {
      const best = pickBestAvailable();
      if (best) {
        commit(best, 'quality_unavailable', null);
        return;
      }
    }
    if (allResolved()) {
      const best = pickBestAvailable();
      if (best) commit(best, topUnavailable() ? 'quality_unavailable' : 'fast_only', null);
      else startFallback();
    }
  }

  async function runLane(lane) {
    const route = lane.route;
    const controller = new AbortController();
    lane.controller = controller;
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const upstream = await fetch(`${route.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: upstreamHeaders(route),
        body: buildUpstreamBody(route, messages, deep, chatOpts),
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (!upstream.ok || !upstream.body) {
        const detail = await upstream.text().catch(() => '');
        onLaneError(lane, extractErrorMessage(detail, upstream.status));
        return;
      }
      const reader = upstream.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let idx;
        while ((idx = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, idx).trim();
          buffer = buffer.slice(idx + 1);
          if (!line.startsWith('data:')) continue;
          const data = line.slice(5).trim();
          if (!data || data === '[DONE]') continue;
          let json;
          try {
            json = JSON.parse(data);
          } catch {
            continue;
          }
          const choice = json.choices?.[0];
          const delta = choice?.delta || {};
          const reasoningDelta = delta.reasoning_content ?? delta.reasoning ?? '';
          if (typeof reasoningDelta === 'string' && reasoningDelta) onLaneReasoning(lane, reasoningDelta);
          const contentDelta = delta.content ?? choice?.message?.content ?? '';
          if (typeof contentDelta === 'string' && contentDelta) onLaneDelta(lane, contentDelta);
        }
      }
      onLaneDone(lane);
    } catch (err) {
      clearTimeout(timer);
      if (lane.status === 'aborted') return;
      onLaneError(lane, err?.name === 'AbortError' ? '响应超时' : err?.message || '网络错误');
    }
  }

  raceTimer = setTimeout(() => {
    if (finished) return;
    startFallback();
  }, RACE_TIMEOUT_MS);

  lanes.forEach((lane) => {
    runLane(lane);
  });
}

async function handleChat(req, res) {
  if (ROUTES.length === 0) {
    return sendJson(res, 503, { error: '服务器没有配置任何模型线路（LLM_ROUTES 或 ALTARE_API_KEY）' });
  }

  let payload;
  try {
    payload = JSON.parse((await readBody(req, 512 * 1024)).toString('utf8'));
  } catch {
    return sendJson(res, 400, { error: '请求格式不是合法的 JSON' });
  }

  const raw = Array.isArray(payload?.messages) ? payload.messages : null;
  if (!raw || raw.length === 0) return sendJson(res, 400, { error: 'messages 不能为空' });

  const historyLimit = Math.min(MAX_HISTORY, Math.max(2, Math.round(Number(payload?.historyLimit) || MAX_HISTORY)));
  const history = raw
    .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
    .slice(-historyLimit)
    .map((m) => ({ role: m.role, content: m.content.slice(0, MAX_HISTORY_CHARS) }));

  if (!history.some((m) => m.role === 'user')) {
    return sendJson(res, 400, { error: '至少需要一条用户消息' });
  }

  const lastUserText = [...history].reverse().find((m) => m.role === 'user')?.content || '';
  const deepThinkReq = payload?.deepThink;
  const deep =
    deepThinkReq === 'auto'
      ? shouldAutoDeep(lastUserText)
      : deepThinkReq === true || deepThinkReq === false
        ? deepThinkReq
        : shouldAutoDeep(lastUserText);
  const personaKey = typeof payload?.persona === 'string' && PERSONAS[payload.persona] ? payload.persona : DEFAULT_PERSONA;
  const toneKey = typeof payload?.tone === 'string' && TONES[payload.tone] ? payload.tone : 'sweet';
  const lengthKey = typeof payload?.replyLength === 'string' && REPLY_LENGTHS[payload.replyLength] ? payload.replyLength : 'adaptive';
  const systemPrompt = [
    SYSTEM_PROMPT,
    PERSONAS[personaKey],
    TONES[toneKey],
    REPLY_LENGTHS[lengthKey],
    deep ? DEEP_SYSTEM_HINT : '',
  ]
    .filter(Boolean)
    .join('\n');
  const messages = [{ role: 'system', content: systemPrompt }, ...history];
  const clamp = (v, min, max, fallback) => (Number.isFinite(Number(v)) ? Math.min(max, Math.max(min, Number(v))) : fallback);
  const chatOpts = {
    temperature: clamp(payload?.temperature, 0, 1.5, TEMPERATURE),
    maxTokens: clamp(payload?.maxTokens, 80, 3000, MAX_TOKENS),
    graceMs: clamp(payload?.raceGraceMs, 100, 5000, RACE_GRACE_MS),
    timeoutMs: clamp(payload?.routeTimeoutMs, 3000, 90000, ROUTE_TIMEOUT_MS),
  };
  const startedAt = Date.now();
  const { race, fallback } = pickRouteSet(deep);

  if (race.length >= 2) {
    return runRace(res, messages, startedAt, [], { raceRoutes: race, fallbackRoutes: fallback, deep, chatOpts });
  }
  const sequential = [...race, ...fallback].sort((a, b) => a.tier - b.tier || a.order - b.order);
  return runSequential(res, sequential, messages, startedAt, [], null, deep, chatOpts);
}

async function handleStt(req, res) {
  if (!STT) return sendJson(res, 503, { error: '服务器未配置语音识别（STT_API_KEY 或 ALTARE_API_KEY）' });

  const contentType = req.headers['content-type'] || '';
  if (!contentType.startsWith('multipart/form-data')) {
    return sendJson(res, 400, { error: '需要 multipart/form-data 音频上传' });
  }

  let body;
  try {
    body = await readBody(req, 25 * 1024 * 1024);
  } catch (err) {
    return sendJson(res, err.status || 400, { error: '音频过大或读取失败' });
  }

  let upstream;
  try {
    upstream = await fetch(`${STT.baseUrl}/audio/transcriptions`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${STT.apiKey}`,
        'content-type': contentType,
      },
      body,
    });
  } catch (err) {
    return sendJson(res, 502, { error: `无法连接转写服务：${err.message}` });
  }

  const text = await upstream.text();
  if (!upstream.ok) {
    return sendJson(res, 502, { error: extractErrorMessage(text, upstream.status), status: upstream.status });
  }

  try {
    return sendJson(res, 200, JSON.parse(text));
  } catch {
    return sendJson(res, 502, { error: '转写服务返回了无法解析的内容' });
  }
}

async function transcribeAudio(contentType, audioBuffer) {
  if (!STT) throw new Error('服务器未配置语音识别（STT_API_KEY 或 ALTARE_API_KEY）');
  const upstream = await fetch(`${STT.baseUrl}/audio/transcriptions`, {
    method: 'POST',
    headers: { authorization: `Bearer ${STT.apiKey}`, 'content-type': contentType },
    body: audioBuffer,
  });
  const text = await upstream.text();
  if (!upstream.ok) throw new Error(extractErrorMessage(text, upstream.status));
  try {
    return JSON.parse(text);
  } catch {
    throw new Error('转写服务返回了无法解析的内容');
  }
}

// 与网页完全相同的竞速 / 深度思考 / 人设逻辑，供 ESP32 机器人接口复用
function collectReply(rawHistory, settings = {}) {
  return new Promise((resolve, reject) => {
    const history = rawHistory
      .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
      .slice(-12)
      .map((m) => ({ role: m.role, content: m.content.slice(0, MAX_HISTORY_CHARS) }));
    const lastUserText = [...history].reverse().find((m) => m.role === 'user')?.content || '';
    const deepMode = settings.deepMode || 'auto';
    const deep = deepMode === 'off' ? false : deepMode === 'on' ? true : shouldAutoDeep(lastUserText);
    const personaKey = PERSONAS[settings.persona] ? settings.persona : DEFAULT_PERSONA;
    const toneKey = TONES[settings.tone] ? settings.tone : 'sweet';
    const lengthKey = REPLY_LENGTHS[settings.replyLength] ? settings.replyLength : 'adaptive';
    const systemPrompt = [
      SYSTEM_PROMPT,
      PERSONAS[personaKey],
      TONES[toneKey],
      REPLY_LENGTHS[lengthKey],
      '你现在装在一个可爱的小机器人身体里，有头、双手和会发光的表情灯，可以点头、摇头、挥手、跳舞；不要说自己没有实体或只能隔着屏幕聊天。',
      deep ? DEEP_SYSTEM_HINT : '',
    ]
      .filter(Boolean)
      .join('\n');
    const clamp = (v, min, max, fallback) => (Number.isFinite(Number(v)) ? Math.min(max, Math.max(min, Number(v))) : fallback);
    const chatOpts = {
      temperature: clamp(settings.temperature, 0, 1.5, TEMPERATURE),
      maxTokens: clamp(settings.maxTokens, 80, 3000, MAX_TOKENS),
      graceMs: clamp(settings.raceGraceMs, 100, 5000, RACE_GRACE_MS),
      timeoutMs: clamp(settings.routeTimeoutMs, 3000, 90000, ROUTE_TIMEOUT_MS),
    };
    const messages = [{ role: 'system', content: systemPrompt }, ...history];
    const startedAt = Date.now();
    const { race, fallback } = pickRouteSet(deep);
    let full = '';
    let route = '';
    const collector = {
      headersSent: false,
      writeHead() { this.headersSent = true; },
      write(chunk) {
        for (const rawLine of String(chunk).split('\n')) {
          const line = rawLine.trim();
          if (!line.startsWith('data:')) continue;
          const payload = line.slice(5).trim();
          if (!payload || payload === '[DONE]') continue;
          try {
            const json = JSON.parse(payload);
            if (json.voice_route) route = json.voice_route;
            const delta = json.choices?.[0]?.delta?.content || json.choices?.[0]?.message?.content || '';
            if (delta) full += delta;
          } catch {
            /* ignore */
          }
        }
      },
      end() {
        if (!full.trim()) reject(new Error('模型没有返回内容'));
        else resolve({ reply: full.trim(), route, deep });
      },
    };
    if (race.length >= 2) {
      return runRace(collector, messages, startedAt, [], { raceRoutes: race, fallbackRoutes: fallback, deep, chatOpts });
    }
    const sequential = [...race, ...fallback].sort((a, b) => a.tier - b.tier || a.order - b.order);
    return runSequential(collector, sequential, messages, startedAt, [], null, deep, chatOpts);
  });
}

const robotApi = createRobotApi({ transcribe: transcribeAudio, collectReply, readBody, sendJson });

async function handleTts(req, res) {
  let payload;
  try {
    payload = JSON.parse((await readBody(req, 64 * 1024)).toString('utf8'));
  } catch {
    return sendJson(res, 400, { error: '请求格式不是合法的 JSON' });
  }

  const input = typeof payload?.text === 'string' ? payload.text.trim().slice(0, 2000) : '';
  if (!input) return sendJson(res, 400, { error: 'text 不能为空' });

  // 中文及未显式指定 Aura 音色时，使用微软 Edge 神经网络音色（自然度远高于系统语音）
  const wantsLocal = !payload?.voice || payload.voice === 'auto' || TTS_VOICES[payload.voice] || hasCjk(input);
  if (wantsLocal) {
    try {
      const audio = await synthesize(input, {
        voice: TTS_VOICES[payload?.voice] ? payload.voice : 'kokoro-xiaoxiao',
        rate: Number.isFinite(Number(payload?.rate)) ? Number(payload.rate) : 1.15,
        pitch: Number.isFinite(Number(payload?.pitch)) ? Number(payload.pitch) : 1.1,
      });
      return sendAudioBuffer(res, audio.buffer, audio.contentType);
    } catch {
      if (!API_KEY) return sendJson(res, 502, { error: '语音合成服务暂不可用' });
    }
  }

  let upstream;
  try {
    upstream = await fetch(`${BASE_URL}/audio/speech`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${API_KEY}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model: TTS_MODEL,
        input,
        voice: typeof payload?.voice === 'string' && payload.voice ? payload.voice : TTS_VOICE,
        response_format: 'mp3',
      }),
    });
  } catch (err) {
    return sendJson(res, 502, { error: `无法连接语音合成服务：${err.message}` });
  }

  if (!upstream.ok) {
    const detail = await upstream.text().catch(() => '');
    return sendJson(res, 502, { error: extractErrorMessage(detail, upstream.status), status: upstream.status });
  }

  const audio = Buffer.from(await upstream.arrayBuffer());
  return sendAudioBuffer(res, audio, upstream.headers.get('content-type') || 'audio/mpeg');
}

function hasCjk(text) {
  return /[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(String(text || ''));
}

function sendAudioBuffer(res, buffer, contentType) {
  res.writeHead(200, {
    'content-type': contentType,
    'content-length': buffer.length,
    'cache-control': 'no-store',
    'x-accel-buffering': 'no',
  });
  res.end(buffer);
  return undefined;
}

async function serveStatic(res, entry) {
  try {
    const data = await readFile(path.join(PUBLIC_DIR, entry.file));
    res.writeHead(200, {
      'content-type': entry.type,
      'cache-control': 'no-cache',
    });
    res.end(data);
  } catch {
    sendJson(res, 404, { error: 'not found' });
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', 'http://localhost');
  const route = url.pathname;

  if (req.method === 'GET' && route === '/health') {
    return sendJson(res, 200, {
      status: 'ok',
      routes: ROUTES.length,
      race: RACE_ROUTES.map((r) => r.model),
      fallback: FALLBACK_ROUTES.map((r) => r.model),
      deepRoutes: ROUTES.filter((r) => r.deepBody).map((r) => r.model),
      stt: Boolean(STT),
    });
  }

  if (req.method === 'GET' && route === '/api/config') {
    const deepRoutes = ROUTES.filter((r) => r.deepBody);
    return sendJson(res, 200, {
      routes: ROUTES.map((r) => ({ name: r.name, model: r.model, host: safeHost(r.baseUrl), tier: r.tier, race: Boolean(r.race), deep: Boolean(r.deepBody) })),
      race: {
        graceMs: RACE_GRACE_MS,
        timeoutMs: RACE_TIMEOUT_MS,
        lanes: RACE_ROUTES.map((r) => ({ name: r.name, model: r.model, tier: r.tier })),
        fallbacks: FALLBACK_ROUTES.map((r) => ({ name: r.name, model: r.model, tier: r.tier })),
      },
      deep: {
        available: deepRoutes.length > 0,
        maxTokens: DEEP_MAX_TOKENS,
        routes: deepRoutes.map((r) => ({ name: r.name, model: r.model, tier: r.tier, race: Boolean(r.race) })),
      },
      personas: Object.entries(PERSONAS).map(([key, prompt]) => ({ key, name: PERSONA_NAMES[key], prompt })),
      defaultPersona: DEFAULT_PERSONA,
      temperature: TEMPERATURE,
      defaults: {
        persona: DEFAULT_PERSONA,
        tone: 'sweet',
        replyLength: 'adaptive',
        temperature: TEMPERATURE,
        maxTokens: MAX_TOKENS,
        deepMode: 'auto',
        raceGraceMs: RACE_GRACE_MS,
        routeTimeoutMs: ROUTE_TIMEOUT_MS,
        historyLimit: MAX_HISTORY,
        lang: 'zh-CN',
        rate: 1.15,
        pitch: 1.1,
        volume: 0.8,
        voicePref: 'kokoro-xiaoxiao',
        sttMode: 'browser',
        speakMode: 'stream',
        interrupt: true,
        reasoningDisplay: 'collapsible',
        infoLevel: 'standard',
        greeting: 'sweet',
      },
      ttsVoices: Object.entries(TTS_VOICES).map(([key, v]) => ({ key, label: v.label, name: v.name })),
      tts: ttsStatus(),
      robotTurn: '/api/robot/turn',
      sttModel: STT ? STT.model : '',
      ttsModel: TTS_MODEL,
      ttsVoice: TTS_VOICE,
      serverStt: Boolean(STT),
      serverTts: Boolean(API_KEY),
      accessRequired: Boolean(ACCESS_CODE),
    });
  }

  if (req.method === 'GET' && STATIC_FILES[route]) {
    return serveStatic(res, STATIC_FILES[route]);
  }

  if (req.method === 'GET' && route.startsWith('/api/robot/audio/')) {
    if (!authorized(req)) return sendJson(res, 401, { error: '访问码不正确' });
    return robotApi.handleAudio(req, res, route.slice('/api/robot/audio/'.length));
  }

  if (route.startsWith('/api/')) {
    if (req.method !== 'POST') return sendJson(res, 405, { error: 'method not allowed' });
    if (rateLimited(clientIp(req))) return sendJson(res, 429, { error: '请求过于频繁，请稍后再试' });
    if (!authorized(req)) return sendJson(res, 401, { error: '访问码不正确' });

    if (route === '/api/chat') return handleChat(req, res);
    if (route === '/api/stt') return handleStt(req, res);
    if (route === '/api/tts') return handleTts(req, res);
    if (route === '/api/robot/turn') return robotApi.handleTurn(req, res);
    return sendJson(res, 404, { error: 'not found' });
  }

  return sendJson(res, 404, { error: 'not found' });
});

server.listen(PORT, HOST, () => {
  console.log(`voice-agent listening on http://${HOST}:${PORT}`);
  console.log(
    `race=[${RACE_ROUTES.map((r) => `T${r.tier}:${r.model}`).join(', ')}] grace=${RACE_GRACE_MS}ms timeout=${RACE_TIMEOUT_MS}ms fallback=[${FALLBACK_ROUTES.map((r) => r.model).join(', ')}] stt=${STT ? STT.model : 'off'} accessCode=${ACCESS_CODE ? 'on' : 'off'}`,
  );
});

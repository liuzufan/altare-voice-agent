import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');

const PORT = Number(process.env.PORT || 3000);
const HOST = '0.0.0.0';

const BASE_URL = (process.env.ALTARE_AI_BASE_URL || 'https://inference.altare.global/v1').replace(/\/+$/, '');
const API_KEY = process.env.ALTARE_API_KEY || '';
const LLM_MODEL = process.env.LLM_MODEL || 'glm-5.3-flash';
const STT_MODEL = process.env.STT_MODEL || 'whisper-large-v3-turbo';
const TTS_MODEL = process.env.TTS_MODEL || 'aura-2-en';
const TTS_VOICE = process.env.TTS_VOICE || 'luna';
const ACCESS_CODE = process.env.ACCESS_CODE || '';
const MAX_TOKENS = Number(process.env.MAX_TOKENS || 400);

const SYSTEM_PROMPT =
  process.env.SYSTEM_PROMPT ||
  [
    '你是一个语音对话助手，你的回答会被朗读出来。',
    '请始终使用与用户相同的语言回答。',
    '回答要口语化、简短自然，一般不超过三句话，不要使用 Markdown、列表、代码块或表情符号。',
    '如果没听清或不确定，就简短地追问一句。',
  ].join('');

const MAX_BODY = 25 * 1024 * 1024;
const MAX_HISTORY = 20;
const RATE_LIMIT = 40;
const RATE_WINDOW_MS = 60_000;

const STATIC_FILES = {
  '/': { file: 'index.html', type: 'text/html; charset=utf-8' },
  '/index.html': { file: 'index.html', type: 'text/html; charset=utf-8' },
  '/app.js': { file: 'app.js', type: 'text/javascript; charset=utf-8' },
  '/styles.css': { file: 'styles.css', type: 'text/css; charset=utf-8' },
  '/favicon.svg': { file: 'favicon.svg', type: 'image/svg+xml' },
};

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
  return req.headers['x-access-code'] === ACCESS_CODE;
}

function clientIp(req) {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.length > 0) {
    return forwarded.split(',')[0].trim();
  }
  return req.socket.remoteAddress || 'unknown';
}

async function handleChat(req, res) {
  if (!API_KEY) return sendJson(res, 503, { error: '服务器未配置 ALTARE_API_KEY' });

  let payload;
  try {
    payload = JSON.parse((await readBody(req, 512 * 1024)).toString('utf8'));
  } catch {
    return sendJson(res, 400, { error: '请求格式不是合法的 JSON' });
  }

  const raw = Array.isArray(payload?.messages) ? payload.messages : null;
  if (!raw || raw.length === 0) return sendJson(res, 400, { error: 'messages 不能为空' });

  const history = raw
    .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
    .slice(-MAX_HISTORY)
    .map((m) => ({ role: m.role, content: m.content.slice(0, 4000) }));

  if (!history.some((m) => m.role === 'user')) {
    return sendJson(res, 400, { error: '至少需要一条用户消息' });
  }

  let upstream;
  try {
    upstream = await fetch(`${BASE_URL}/chat/completions`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${API_KEY}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model: LLM_MODEL,
        messages: [{ role: 'system', content: SYSTEM_PROMPT }, ...history],
        stream: true,
        max_tokens: MAX_TOKENS,
      }),
    });
  } catch (err) {
    return sendJson(res, 502, { error: `无法连接模型服务：${err.message}` });
  }

  if (!upstream.ok || !upstream.body) {
    const detail = await upstream.text().catch(() => '');
    let message = detail.slice(0, 500);
    try {
      const parsed = JSON.parse(detail);
      message = parsed?.error?.message || parsed?.message || message;
    } catch {
      /* keep raw text */
    }
    const passthrough = upstream.status === 402 || upstream.status === 429 ? upstream.status : 502;
    return sendJson(res, passthrough, {
      error: message || `模型服务返回 ${upstream.status}`,
      status: upstream.status,
    });
  }

  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
  });

  const reader = upstream.body.getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      res.write(value);
    }
  } catch {
    /* client went away or upstream broke mid-stream */
  } finally {
    res.end();
  }
}

async function handleStt(req, res) {
  if (!API_KEY) return sendJson(res, 503, { error: '服务器未配置 ALTARE_API_KEY' });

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
    upstream = await fetch(`${BASE_URL}/audio/transcriptions`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${API_KEY}`,
        'content-type': contentType,
      },
      body,
    });
  } catch (err) {
    return sendJson(res, 502, { error: `无法连接转写服务：${err.message}` });
  }

  const text = await upstream.text();
  if (!upstream.ok) {
    let message = text.slice(0, 500);
    try {
      const parsed = JSON.parse(text);
      message = parsed?.error?.message || parsed?.message || message;
    } catch {
      /* keep raw text */
    }
    return sendJson(res, 502, { error: message || `转写服务返回 ${upstream.status}`, status: upstream.status });
  }

  try {
    return sendJson(res, 200, JSON.parse(text));
  } catch {
    return sendJson(res, 502, { error: '转写服务返回了无法解析的内容' });
  }
}

async function handleTts(req, res) {
  if (!API_KEY) return sendJson(res, 503, { error: '服务器未配置 ALTARE_API_KEY' });

  let payload;
  try {
    payload = JSON.parse((await readBody(req, 64 * 1024)).toString('utf8'));
  } catch {
    return sendJson(res, 400, { error: '请求格式不是合法的 JSON' });
  }

  const input = typeof payload?.text === 'string' ? payload.text.trim().slice(0, 2000) : '';
  if (!input) return sendJson(res, 400, { error: 'text 不能为空' });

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
    let message = detail.slice(0, 500);
    try {
      const parsed = JSON.parse(detail);
      message = parsed?.error?.message || parsed?.message || message;
    } catch {
      /* keep raw text */
    }
    return sendJson(res, 502, { error: message || `语音合成服务返回 ${upstream.status}`, status: upstream.status });
  }

  const audio = Buffer.from(await upstream.arrayBuffer());
  res.writeHead(200, {
    'content-type': upstream.headers.get('content-type') || 'audio/mpeg',
    'content-length': audio.length,
    'cache-control': 'no-store',
  });
  res.end(audio);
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
    return sendJson(res, 200, { status: 'ok', model: LLM_MODEL, keyConfigured: Boolean(API_KEY) });
  }

  if (req.method === 'GET' && route === '/api/config') {
    return sendJson(res, 200, {
      model: LLM_MODEL,
      sttModel: STT_MODEL,
      ttsModel: TTS_MODEL,
      ttsVoice: TTS_VOICE,
      serverAudio: Boolean(API_KEY),
      accessRequired: Boolean(ACCESS_CODE),
    });
  }

  if (req.method === 'GET' && STATIC_FILES[route]) {
    return serveStatic(res, STATIC_FILES[route]);
  }

  if (route.startsWith('/api/')) {
    if (req.method !== 'POST') return sendJson(res, 405, { error: 'method not allowed' });
    if (rateLimited(clientIp(req))) return sendJson(res, 429, { error: '请求过于频繁，请稍后再试' });
    if (!authorized(req)) return sendJson(res, 401, { error: '访问码不正确' });

    if (route === '/api/chat') return handleChat(req, res);
    if (route === '/api/stt') return handleStt(req, res);
    if (route === '/api/tts') return handleTts(req, res);
    return sendJson(res, 404, { error: 'not found' });
  }

  return sendJson(res, 404, { error: 'not found' });
});

server.listen(PORT, HOST, () => {
  console.log(`voice-agent listening on http://${HOST}:${PORT}`);
  console.log(`model=${LLM_MODEL} key=${API_KEY ? 'configured' : 'missing'} accessCode=${ACCESS_CODE ? 'on' : 'off'}`);
});

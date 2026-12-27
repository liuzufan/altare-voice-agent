// 免费开源 AI 语音合成：Kokoro-82M（Apache 2.0，本地离线，CPU 可跑）
// 常驻 Python 进程加载模型，逐行 JSON 通信；模型缺失时回退在线中文 TTS
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const WORKER = path.join(here, 'tts_worker.py');
const MODEL = path.join(here, 'models', 'kokoro-v1.0.onnx');

export const EDGE_VOICES = {
  'kokoro-xiaoxiao': { name: 'zf_xiaoxiao', label: 'Kokoro · 晓晓（温柔自然女声）' },
  'kokoro-xiaoyi': { name: 'zf_xiaoyi', label: 'Kokoro · 晓伊（活泼俏皮女声）' },
  'kokoro-xiaoni': { name: 'zf_xiaoni', label: 'Kokoro · 晓妮（轻柔女声）' },
  'kokoro-yunxi': { name: 'zm_yunxi', label: 'Kokoro · 云希（阳光男声）' },
  'kokoro-yunyang': { name: 'zm_yunyang', label: 'Kokoro · 云扬（沉稳男声）' },
};

// 兼容旧版键名
const VOICE_ALIASES = {
  'neural-xiaoxiao': 'zf_xiaoxiao',
  'neural-xiaoyi': 'zf_xiaoyi',
  'neural-yunxi': 'zm_yunxi',
  'neural-yunyang': 'zm_yunyang',
  auto: 'zf_xiaoxiao',
  female: 'zf_xiaoxiao',
  male: 'zm_yunxi',
};

const PYTHON_CANDIDATES = [
  process.env.ROBOT_PYTHON,
  'python',
  'python3',
  'C:/Users/asus-pc/.workbuddy-ai/binaries/python/versions/3.13.12/python.exe',
].filter(Boolean);

let worker = null;
let workerFailed = false;
let pending = new Map();
let nextId = 1;
let outBuf = '';

function resolveVoice(key) {
  if (EDGE_VOICES[key]) return EDGE_VOICES[key].name;
  if (VOICE_ALIASES[key]) return VOICE_ALIASES[key];
  return 'zf_xiaoxiao';
}

function startWorker() {
  if (worker || workerFailed) return worker;
  if (!fs.existsSync(MODEL)) {
    workerFailed = true;
    return null;
  }
  for (const py of PYTHON_CANDIDATES) {
    try {
      const proc = spawn(py, [WORKER], { stdio: ['pipe', 'pipe', 'pipe'] });
      worker = proc;
      outBuf = '';
      proc.stdout.setEncoding('utf8');
      proc.stdout.on('data', (chunk) => {
        outBuf += chunk;
        let idx;
        while ((idx = outBuf.indexOf('\n')) >= 0) {
          const line = outBuf.slice(0, idx).trim();
          outBuf = outBuf.slice(idx + 1);
          if (!line) continue;
          let msg;
          try { msg = JSON.parse(line); } catch { continue; }
          const entry = pending.get(msg.id);
          if (entry) {
            pending.delete(msg.id);
            clearTimeout(entry.timer);
            entry.resolve(msg);
          }
        }
      });
      proc.stderr.on('data', () => { /* suppress python logs */ });
      proc.on('exit', () => {
        worker = null;
        workerFailed = true;
        for (const [, entry] of pending) {
          clearTimeout(entry.timer);
          entry.reject(new Error('kokoro worker exited'));
        }
        pending = new Map();
      });
      return proc;
    } catch {
      /* try next python */
    }
  }
  workerFailed = true;
  return null;
}

function kokoroSpeak(text, opts) {
  return new Promise((resolve, reject) => {
    const proc = startWorker();
    if (!proc || !proc.stdin.writable) return reject(new Error('kokoro worker unavailable'));
    const id = nextId++;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error('kokoro synthesis timeout'));
    }, 20000);
    pending.set(id, { resolve, reject, timer });
    proc.stdin.write(
      JSON.stringify({
        id,
        text,
        voice: resolveVoice(opts.voice),
        speed: Math.max(0.6, Math.min(1.8, Number(opts.rate) || 1.15)),
      }) + '\n',
    );
  });
}

async function fallbackTts(text, opts) {
  const spd = Math.min(9, Math.max(1, Math.round(5 * (Number(opts.rate) || 1))));
  const url = `https://fanyi.baidu.com/gettts?lan=zh&text=${encodeURIComponent(text)}&spd=${spd}&source=web`;
  const res = await fetch(url, {
    headers: { 'user-agent': 'Mozilla/5.0' },
    signal: AbortSignal.timeout(12000),
  });
  if (!res.ok) throw new Error(`在线回退 TTS ${res.status}`);
  const buffer = Buffer.from(await res.arrayBuffer());
  if (buffer.length < 500) throw new Error('回退 TTS 返回空音频');
  return { buffer, format: 'mp3', contentType: 'audio/mpeg', engine: 'fallback-online', voice: 'zh' };
}

export async function synthesize(text, opts = {}) {
  const short = String(text || '').slice(0, 220).trim();
  if (!short) throw new Error('没有可朗读的内容');
  try {
    const res = await kokoroSpeak(short, opts);
    if (!res.ok) throw new Error(res.error || 'kokoro failed');
    return {
      buffer: Buffer.from(res.wav, 'base64'),
      format: 'wav',
      contentType: 'audio/wav',
      engine: 'kokoro-82m',
      voice: res.voice,
    };
  } catch {
    return await fallbackTts(short, opts);
  }
}

export function ttsStatus() {
  return {
    engine: 'kokoro-82m (Apache 2.0, local)',
    modelReady: fs.existsSync(MODEL),
    workerRunning: Boolean(worker && !worker.killed),
    voices: Object.entries(EDGE_VOICES).map(([key, v]) => ({ key, label: v.label, name: v.name })),
  };
}

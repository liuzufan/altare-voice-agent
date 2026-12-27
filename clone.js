// F5-TTS 离线声音克隆：常驻推理进程（模型只加载一次）+ 网页录音上传与样本回放
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const MODELS = path.join(here, 'models', 'f5-tts');
const WORKER = path.join(here, 'clone_worker.py');
const OUT_DIR = path.join(here, 'data', 'clone');
const CKPT = path.join(MODELS, 'F5TTS_Base', 'model_1200000.safetensors');
const VOCAB = path.join(MODELS, 'F5TTS_Base', 'vocab.txt');
const VOCOS_DIR = path.join(MODELS, 'vocos');
const VOCOS_BIN = path.join(VOCOS_DIR, 'pytorch_model.bin');

const PYTHON = process.env.ROBOT_PYTHON || process.env.PYTHON || 'python';

let worker = null;
let workerReady = false;
let startingPromise = null;
let busy = false;
let pending = new Map();
let nextId = 1;
let outBuf = '';
let lastJob = null;

function sizeOf(p) {
  try { return fs.statSync(p).size; } catch { return 0; }
}

function startWorker() {
  if (worker && workerReady) return Promise.resolve(worker);
  if (startingPromise) return startingPromise;
  startingPromise = new Promise((resolve, reject) => {
    let settled = false;
    const proc = spawn(PYTHON, [WORKER], {
      cwd: here,
      env: { ...process.env, PYTHONIOENCODING: 'utf-8', HF_HUB_OFFLINE: '1' },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    worker = proc;
    workerReady = false;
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
        if (msg.ready) {
          workerReady = true;
          if (!settled) { settled = true; startingPromise = null; resolve(proc); }
          continue;
        }
        const entry = pending.get(msg.id);
        if (entry) {
          pending.delete(msg.id);
          clearTimeout(entry.timer);
          entry.resolve(msg);
        }
      }
    });
    proc.stderr.on('data', (d) => {
      const text = String(d).trim();
      if (text && !text.includes('RuntimeWarning') && !text.includes('warn(')) {
        console.error('[clone_worker]', text.slice(0, 240));
      }
    });
    proc.on('error', (err) => {
      if (!settled) { settled = true; startingPromise = null; reject(err); }
    });
    proc.on('exit', (code) => {
      worker = null; workerReady = false; startingPromise = null;
      for (const [, entry] of pending) {
        clearTimeout(entry.timer);
        entry.reject(new Error(`克隆进程退出（${code}）`));
      }
      pending = new Map();
    });
    setTimeout(() => {
      if (!settled) {
        settled = true; startingPromise = null;
        try { proc.kill(); } catch {}
        reject(new Error('克隆模型加载超时'));
      }
    }, 180000);
  });
  return startingPromise;
}

export function cloneStatus() {
  const ckptSize = sizeOf(CKPT);
  const vocosSize = sizeOf(VOCOS_BIN);
  const modelReady = ckptSize === 1348645281 && sizeOf(VOCAB) === 13800;
  const vocoderReady = vocosSize === 54365991 && fs.existsSync(path.join(VOCOS_DIR, 'config.yaml'));
  let samples = [];
  try {
    samples = fs.readdirSync(OUT_DIR)
      .filter((f) => /^clone_[\w-]+\.wav$/.test(f))
      .map((f) => ({ name: f, url: `/api/clone/audio/${f}`, mtime: fs.statSync(path.join(OUT_DIR, f)).mtimeMs }))
      .sort((a, b) => b.mtime - a.mtime)
      .slice(0, 12);
  } catch { /* ignore */ }
  return {
    ready: modelReady && vocoderReady,
    modelReady,
    vocoderReady,
    workerRunning: Boolean(worker && workerReady),
    running: busy || startingPromise !== null,
    modelPercent: Math.min(100, Math.round((ckptSize / 1348645281) * 100)),
    vocoderPercent: Math.min(100, Math.round((vocosSize / 54365991) * 100)),
    lastJob,
    samples,
  };
}

function wavDurationSeconds(buf) {
  if (buf.length < 44 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') return 0;
  let offset = 12;
  let byteRate = 0;
  while (offset + 8 <= buf.length) {
    const id = buf.toString('ascii', offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    if (id === 'fmt ' && offset + 24 <= buf.length) {
      const channels = buf.readUInt16LE(offset + 10);
      const sampleRate = buf.readUInt32LE(offset + 12);
      const bits = buf.readUInt16LE(offset + 22);
      byteRate = sampleRate * channels * (bits / 8);
    } else if (id === 'data') {
      return byteRate > 0 ? size / byteRate : 0;
    }
    offset += 8 + size + (size % 2);
  }
  return 0;
}

export async function handleClone(req, res, { readBody, sendJson }) {
  let payload;
  try {
    payload = JSON.parse((await readBody(req, 32 * 1024 * 1024)).toString('utf8'));
  } catch {
    return sendJson(res, 400, { error: '请求格式不是合法的 JSON' });
  }

  if (!cloneStatus().ready) return sendJson(res, 503, { error: '克隆模型文件尚未齐备' });
  if (busy) return sendJson(res, 409, { error: '已有一段克隆正在生成，等它完成后再试吧' });

  const refBase64 = typeof payload?.refWavBase64 === 'string' ? payload.refWavBase64 : '';
  const refText = String(payload?.refText || '').trim().slice(0, 600);
  const text = String(payload?.text || '').trim().slice(0, 180);
  const speed = Math.min(1.4, Math.max(0.7, Number(payload?.speed) || 1.0));

  if (!refBase64) return sendJson(res, 400, { error: '请先上传或录一段你的参考声音' });
  if (!refText) return sendJson(res, 400, { error: '请填写参考录音的原文，或点「一键填入推荐朗读稿」' });
  if (!text) return sendJson(res, 400, { error: '请输入想让克隆声音念的话' });

  const refBuf = Buffer.from(refBase64, 'base64');
  if (refBuf.length < 2000) return sendJson(res, 400, { error: '录音文件太小了' });
  const dur = wavDurationSeconds(refBuf);
  if (dur > 0 && dur < 3) return sendJson(res, 400, { error: `参考录音只有 ${dur.toFixed(1)} 秒，建议 10–30 秒清晰人声` });
  if (dur > 60) return sendJson(res, 400, { error: '参考录音建议控制在 60 秒以内' });

  busy = true;
  const startedAt = Date.now();
  try {
    const proc = await startWorker();
    await fsp.mkdir(OUT_DIR, { recursive: true });
    const stamp = `${Date.now()}`;
    const refPath = path.join(OUT_DIR, `ref_${stamp}.wav`);
    const outPath = path.join(OUT_DIR, `clone_${stamp}.wav`);
    await fsp.writeFile(refPath, refBuf);

    const result = await new Promise((resolve, reject) => {
      const id = nextId++;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error('本次推理超时，请把句子缩短一点再试'));
      }, 720000);
      pending.set(id, { resolve, reject, timer });
      proc.stdin.write(JSON.stringify({
        id, ref: refPath, ref_text: refText, text, speed, nfe_step: 16, out: outPath,
      }) + '\n');
    });

    if (!result.ok) throw new Error(result.error || '克隆失败');
    const seconds = Math.round((Date.now() - startedAt) / 1000);
    lastJob = { ok: true, seconds, duration: result.duration, at: Date.now() };
    return sendJson(res, 200, {
      ok: true,
      url: `/api/clone/audio/${path.basename(outPath)}`,
      text,
      seconds,
      duration: result.duration,
    });
  } catch (err) {
    lastJob = { ok: false, error: String(err.message || err).slice(0, 240), at: Date.now() };
    return sendJson(res, 502, { error: `克隆失败：${lastJob.error}` });
  } finally {
    busy = false;
  }
}

export async function handleCloneAudio(req, res, name) {
  if (!/^clone_[\w-]+\.wav$/.test(name)) {
    res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify({ error: '非法文件名' }));
  }
  try {
    const data = await fsp.readFile(path.join(OUT_DIR, name));
    res.writeHead(200, { 'content-type': 'audio/wav', 'content-length': data.length, 'cache-control': 'no-store' });
    return res.end(data);
  } catch {
    res.writeHead(404, { 'content-type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify({ error: '音频不存在' }));
  }
}

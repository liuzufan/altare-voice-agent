// 历史对话持久化：本地 JSON 文件 + 原子写入，避免多请求并发写坏文件
import { readFile, writeFile, mkdir, rename } from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.join(__dirname, 'data');
const FILE = path.join(DATA_DIR, 'history.json');
const MAX_CONVS = 60;
const MAX_MSGS = 160;
const MAX_MSG_CHARS = 4000;

let store = null;
let saveChain = Promise.resolve();

async function load() {
  if (store) return store;
  try {
    const raw = await readFile(FILE, 'utf8');
    const parsed = JSON.parse(raw);
    store = Array.isArray(parsed?.conversations) ? parsed.conversations : [];
  } catch {
    store = [];
  }
  return store;
}

function persist() {
  const snapshot = JSON.stringify({ version: 1, conversations: store }, null, 2);
  saveChain = saveChain.then(async () => {
    await mkdir(DATA_DIR, { recursive: true });
    const tmp = `${FILE}.${process.pid}.tmp`;
    await writeFile(tmp, snapshot, 'utf8');
    await rename(tmp, FILE);
  }).catch((err) => {
    console.error('history save failed:', err.message);
  });
  return saveChain;
}

function sanitizeMessage(m) {
  if (!m || (m.role !== 'user' && m.role !== 'assistant')) return null;
  const content = String(m.content ?? '').slice(0, MAX_MSG_CHARS);
  if (!content.trim()) return null;
  return { role: m.role, content, ts: Number(m.ts) || Date.now() };
}

function makeTitle(messages, fallback = '新的对话') {
  const first = messages.find((m) => m.role === 'user');
  if (!first) return fallback;
  const clean = first.content.replace(/\s+/g, ' ').trim();
  return clean.slice(0, 36) + (clean.length > 36 ? '…' : '');
}

export async function listConversations() {
  const all = await load();
  return all
    .map((c) => ({
      id: c.id,
      title: c.title,
      createdAt: c.createdAt,
      updatedAt: c.updatedAt,
      messageCount: c.messages.length,
      preview: (c.messages.find((m) => m.role === 'assistant')?.content || c.messages[0]?.content || '').slice(0, 90),
    }))
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function getConversation(id) {
  const all = await load();
  return all.find((c) => c.id === id) || null;
}

export async function upsertConversation(payload = {}) {
  const all = await load();
  const now = Date.now();
  const messages = (Array.isArray(payload.messages) ? payload.messages : [])
    .map(sanitizeMessage)
    .filter(Boolean)
    .slice(-MAX_MSGS);

  const id = typeof payload.id === 'string' && payload.id.trim() ? payload.id.trim().slice(0, 64) : crypto.randomUUID();
  const existingIndex = all.findIndex((c) => c.id === id);
  const existing = existingIndex >= 0 ? all[existingIndex] : null;

  const record = {
    id,
    title: typeof payload.title === 'string' && payload.title.trim() ? payload.title.trim().slice(0, 80) : makeTitle(messages, existing?.title || '新的对话'),
    createdAt: existing?.createdAt || now,
    updatedAt: now,
    messages,
  };

  if (existingIndex >= 0) all.splice(existingIndex, 1);
  all.unshift(record);
  all.sort((a, b) => b.updatedAt - a.updatedAt);
  if (all.length > MAX_CONVS) all.length = MAX_CONVS;
  store = all;
  await persist();
  return record;
}

export async function deleteConversation(id) {
  const all = await load();
  const next = all.filter((c) => c.id !== id);
  if (next.length === all.length) return false;
  store = next;
  await persist();
  return true;
}

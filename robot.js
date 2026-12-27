// ESP32 小机器人专用接口：一次请求完成 识别 → 对话 → 动作指令 → 语音合成
// 依赖 server.js 注入的 transcribe / collectReply / readBody / sendJson
import crypto from 'node:crypto';
import { synthesize } from './tts.js';

const AUDIO_TTL_MS = 5 * 60 * 1000;
const audioCache = new Map();

export const ACTION_RULES = [
  { name: 'nod', label: '点头', led: 'soft-pink', re: /点头|答应|好的|嗯嗯|摸摸头|辛苦啦/ },
  { name: 'shake', label: '摇头', led: 'soft-blue', re: /摇头|不是|不对|不要|没有/ },
  { name: 'wave', label: '挥手', led: 'warm-gold', re: /挥手|招手|打招呼|你好|嗨|哈喽|hello|hi\b/i },
  { name: 'happy', label: '开心', led: 'rainbow', re: /开心|高兴|笑一个|哈哈|夸我|棒|喜欢你|爱你|抱抱/ },
  { name: 'dance', label: '跳舞', led: 'rainbow', re: /跳舞|跳个舞|转圈|蹦|摇摆|动起来/ },
  { name: 'forward', label: '前进', led: 'green', re: /前进|往前|向前|走一步|出发/ },
  { name: 'back', label: '后退', led: 'blue', re: /后退|退后|往后|倒退/ },
  { name: 'left', label: '左转', led: 'cyan', re: /左转|往左|向左/ },
  { name: 'right', label: '右转', led: 'cyan', re: /右转|往右|向右/ },
  { name: 'stop', label: '停下', led: 'red', re: /停下|停止|别动|站住|刹车/ },
  { name: 'blink', label: '眨眼卖萌', led: 'soft-pink', re: /眨眼|卖萌|眨巴/ },
  { name: 'led', label: '换灯效', led: 'custom', re: /(开灯|关灯|换(个)?颜色|红灯|蓝灯|绿灯|紫灯|灯效)/ },
];

function parseRobotAction(userText, replyText) {
  const combined = `${userText || ''} ${replyText || ''}`;
  for (const rule of ACTION_RULES) {
    if (rule.re.test(combined)) return { name: rule.name, label: rule.label, led: rule.led };
  }
  return { name: 'idle', label: '待机陪聊', led: 'breath' };
}

function pruneCache() {
  const now = Date.now();
  for (const [id, item] of audioCache) {
    if (now - item.createdAt > AUDIO_TTL_MS) audioCache.delete(id);
  }
  if (audioCache.size > 60) {
    const oldest = [...audioCache.keys()].slice(0, audioCache.size - 60);
    oldest.forEach((k) => audioCache.delete(k));
  }
}

export function createRobotApi({ transcribe, collectReply, readBody, sendJson }) {
  async function handleTurn(req, res) {
    const contentType = req.headers['content-type'] || '';
    let body;
    try {
      body = await readBody(req, 25 * 1024 * 1024);
    } catch (err) {
      return sendJson(res, 400, { error: err.status === 413 ? '录音过大' : '请求读取失败' });
    }

    let payload = {};
    let audioBuffer = null;
    if (contentType.includes('application/json')) {
      try { payload = JSON.parse(body.toString('utf8')); } catch { return sendJson(res, 400, { error: 'JSON 格式错误' }); }
    } else if (contentType.startsWith('multipart/form-data')) {
      audioBuffer = body;
    } else {
      return sendJson(res, 400, { error: '需要 multipart/form-data 录音或 application/json' });
    }

    let userText = typeof payload.text === 'string' ? payload.text.trim() : '';
    if (!userText) {
      if (!audioBuffer) return sendJson(res, 400, { error: '缺少 text 或录音文件' });
      try {
        const transcript = await transcribe(contentType, audioBuffer);
        userText = String(transcript?.text || '').trim();
      } catch (err) {
        return sendJson(res, 502, { error: err.message || '语音识别失败' });
      }
    }
    if (!userText) return sendJson(res, 400, { error: '没有识别到有效的语音内容' });

    const history = Array.isArray(payload.history)
      ? payload.history.filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string').slice(-20)
      : [];
    history.push({ role: 'user', content: userText });

    let result;
    try {
      result = await collectReply(history, payload.settings || {});
    } catch (err) {
      return sendJson(res, 502, { error: err.message || '模型请求失败' });
    }

    let audio;
    try {
      const settings = payload.settings || {};
      audio = await synthesize(result.reply, {
        voice: settings.voicePref || 'kokoro-xiaoxiao',
        rate: settings.rate ?? 1.15,
        pitch: settings.pitch ?? 1.1,
      });
    } catch (err) {
      return sendJson(res, 502, { error: `语音合成失败：${err.message}` });
    }

    pruneCache();
    const audioId = crypto.randomBytes(8).toString('hex');
    audioCache.set(audioId, { ...audio, createdAt: Date.now() });
    const action = parseRobotAction(userText, result.reply);

    return sendJson(res, 200, {
      ok: true,
      text: userText,
      reply: result.reply,
      action,
      audioId,
      audioUrl: `/api/robot/audio/${audioId}`,
      audioFormat: audio.format,
      ttsEngine: audio.engine,
      route: result.route,
      deep: result.deep,
    });
  }

  function handleAudio(req, res, id) {
    const item = audioCache.get(id);
    if (!item) return sendJson(res, 404, { error: '音频不存在或已过期' });
    res.writeHead(200, {
      'content-type': item.contentType,
      'content-length': item.buffer.length,
      'cache-control': 'no-store',
      'x-accel-buffering': 'no',
    });
    res.end(item.buffer);
    return undefined;
  }

  return { handleTurn, handleAudio, status: () => ({ cachedAudio: audioCache.size }) };
}

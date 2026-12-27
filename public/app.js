const $ = (id) => document.getElementById(id);

const els = {
  orb: $('orb'),
  status: $('status'),
  log: $('log'),
  mode: $('mode'),
  lang: $('lang'),
  clear: $('clear'),
  accessRow: $('accessRow'),
  accessCode: $('accessCode'),
  saveCode: $('saveCode'),
  textForm: $('textForm'),
  textInput: $('textInput'),
  sendBtn: $('sendBtn'),
  hint: $('hint'),
  badge: $('modelBadge'),
  toast: $('toast'),
  deepThink: $('deepThink'),
  persona: $('persona'),
  genderToggle: $('genderToggle'),
  advancedSettings: $('advancedSettings'),
  voiceSelect: $('voiceSelect'),
  rateRange: $('rateRange'),
  pitchRange: $('pitchRange'),
  rateValue: $('rateValue'),
  pitchValue: $('pitchValue'),
  setPersona: $('setPersona'),
  setVoicePref: $('setVoicePref'),
  setReplyLength: $('setReplyLength'),
  setTone: $('setTone'),
  setTemperature: $('setTemperature'),
  tempValue: $('tempValue'),
  setMaxTokens: $('setMaxTokens'),
  setDeepMode: $('setDeepMode'),
  setReasoning: $('setReasoning'),
  setGrace: $('setGrace'),
  graceValue: $('graceValue'),
  setTimeoutRange: $('setTimeoutRange'),
  timeoutValue: $('timeoutValue'),
  setSttMode: $('setSttMode'),
  setLang: $('setLang'),
  setSpeakMode: $('setSpeakMode'),
  setInterrupt: $('setInterrupt'),
  setHistory: $('setHistory'),
  historyValue: $('historyValue'),
  setVolume: $('setVolume'),
  volumeValue: $('volumeValue'),
  setInfoLevel: $('setInfoLevel'),
  setGreeting: $('setGreeting'),
  applySettings: $('applySettings'),
  resetSettings: $('resetSettings'),
  tryVoice: $('tryVoice'),
};

const SpeechRecognitionImpl = window.SpeechRecognition || window.webkitSpeechRecognition;

// 20 项指标推荐默认（来自用户问卷）
const DEFAULTS = {
  persona: 'charm',
  rate: 1.15,
  pitch: 1.1,
  voicePref: 'kokoro-xiaoxiao',
  replyLength: 'adaptive',
  tone: 'sweet',
  temperature: 0.7,
  maxTokens: 1200,
  deepMode: 'auto',
  reasoningDisplay: 'collapsible',
  raceGraceMs: 800,
  routeTimeoutMs: 20000,
  sttMode: 'browser',
  lang: 'zh-CN',
  speakMode: 'stream',
  interrupt: true,
  historyLimit: 12,
  volume: 0.8,
  infoLevel: 'standard',
  greeting: 'sweet',
  voiceURI: '',
};

const DEEP_KEYWORDS =
  /(为什么|怎么(办|做|规划|安排|设计|选|学|提升|判断|比较)|如何(规划|安排|设计|选择|判断|比较|提高|解决)|区别|对比|利弊|优缺点|策略|方案|计划|推理|分析|算一下|计算|几(天|周|个月)|预算|适合我|帮我(决定|分析|规划|比较)|是不是|会不会|该不该|原因|逻辑|python|代码|excel|面试|职场|感情|关系|纠结|建议)/i;

function autoDeepDetect(text) {
  const s = String(text || '').trim();
  if (!s) return false;
  return s.length >= 45 || DEEP_KEYWORDS.test(s);
}

function isDeepActive(text) {
  const mode = state.settings.deepMode;
  if (mode === 'off') return false;
  if (mode === 'on') return true;
  return autoDeepDetect(text);
}

const state = {
  config: null,
  settings: { ...DEFAULTS },
  mode: 'browser',
  lang: 'zh-CN',
  phase: 'idle',
  generating: false,
  speakAborted: false,
  deepThink: false,
  persona: 'charm',
  voiceURI: '',
  rate: 1.15,
  pitch: 1.1,
  messages: [],
  recognition: null,
  recorder: null,
  stream: null,
  chunks: [],
  accessCode: sessionStorage.getItem('accessCode') || '',
  toastTimer: 0,
  greetingShown: false,
};

function toast(message) {
  els.toast.textContent = message;
  els.toast.hidden = false;
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => {
    els.toast.hidden = true;
  }, 3600);
}

function scrollLog() {
  els.log.scrollTop = els.log.scrollHeight;
}

function addBubble(role, text, pending = false) {
  const el = document.createElement('div');
  el.className = `bubble ${role}${pending ? ' pending' : ''}`;
  el.textContent = text;
  els.log.appendChild(el);
  scrollLog();
  return el;
}

function setPhase(phase) {
  state.phase = phase;
  els.orb.classList.toggle('listening', phase === 'listening');
  els.orb.classList.toggle('speaking', phase === 'speaking');
  els.orb.disabled = phase === 'thinking';
  els.orb.setAttribute('aria-label', phase === 'listening' ? '停止聆听' : '开始说话');

  if (state.settings.infoLevel === 'none') {
    els.status.textContent = '';
    return;
  }
  if (phase === 'idle') els.status.textContent = '点击麦克风开始说话';
  if (phase === 'listening') els.status.textContent = state.mode === 'browser' ? '正在聆听…' : '正在录音…再点一次结束';
  if (phase === 'thinking') els.status.textContent = state.deepThink ? '深度思考中…（先推理再回答，稍等几秒）' : '正在思考…';
  if (phase === 'speaking') {
    els.status.textContent = state.settings.interrupt
      ? '正在朗读…（点击麦克风可打断）'
      : '正在朗读…（当前设置不允许打断）';
  }
}

async function api(path, options = {}) {
  const headers = new Headers(options.headers || {});
  if (state.accessCode) headers.set('x-access-code', state.accessCode);
  const res = await fetch(path, { ...options, headers });
  if (res.status === 401) {
    els.accessRow.hidden = false;
    throw new Error('访问码不正确，请检查后重试');
  }
  return res;
}

async function readError(res) {
  try {
    const data = await res.json();
    return data.error || `请求失败（${res.status}）`;
  } catch {
    return `请求失败（${res.status}）`;
  }
}

function hasCjk(text) {
  return /[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(text);
}

function pickVoice(lang) {
  const voices = window.speechSynthesis.getVoices();
  const target = lang.toLowerCase();
  const prefix = target.split('-')[0];
  const sameLang = voices.filter((v) => v.lang.replace('_', '-').toLowerCase().startsWith(prefix));
  const pool = sameLang.length > 0 ? sameLang : voices;
  const pref = state.settings.voicePref;
  const patterns = {
    female: /female|woman|xiaoxiao|huihui|tingting|yaoyao|mei|luna|zira|samantha|victoria|karen|moira|tessa|女/i,
    male: /male|man|yunxi|yunyang|kangkang|david|mark|daniel|alex|guy|男/i,
    hd: /natural|online|enhanced|neural|premium|hd/i,
  };
  if (patterns[pref]) {
    const hit = pool.find((v) => patterns[pref].test(v.name));
    if (hit) return hit;
  }
  const natural = /natural|online|neural|xiaoxiao|xiaoyi|yunxi|yunyang/i;
  return (
    pool.find((v) => v.lang.replace('_', '-').toLowerCase() === target && natural.test(v.name)) ||
    pool.find((v) => natural.test(v.name)) ||
    pool.find((v) => v.lang.replace('_', '-').toLowerCase() === target) ||
    pool[0] ||
    null
  );
}

/* ---------------- 逐句流式朗读（参考小智：首句生成完即开始播报） ---------------- */
const speech = {
  queue: [],
  playing: false,
  audio: null,
  audioUrl: null,
  reset() {
    this.queue = [];
    this.playing = false;
    if (this.audio) {
      try {
        this.audio.pause();
      } catch {
        /* ignore */
      }
      this.audio = null;
    }
    if (this.audioUrl) {
      URL.revokeObjectURL(this.audioUrl);
      this.audioUrl = null;
    }
    if ('speechSynthesis' in window) window.speechSynthesis.cancel();
  },
  push(text) {
    const clean = (text || '').trim();
    if (!clean || state.speakAborted) return;
    this.queue.push(clean);
    this.pump();
  },
  pump() {
    if (this.playing) return;
    const text = this.queue.shift();
    if (!text) {
      if (!state.generating && state.phase === 'speaking') setPhase('idle');
      return;
    }
    if (state.phase !== 'speaking') setPhase('speaking');
    this.playing = true;
    const neural = /^(kokoro-|neural-)/.test(String(state.settings.voicePref || ''));
    const useServerTts = neural || (state.mode === 'server' && state.config?.serverTts && !hasCjk(text));
    if (useServerTts) this.playServer(text);
    else this.playBrowser(text);
  },
  finishOne() {
    this.playing = false;
    if (this.queue.length > 0) {
      this.pump();
      return;
    }
    if (!state.generating && state.phase === 'speaking') setPhase('idle');
  },
  playBrowser(text) {
    if (!('speechSynthesis' in window)) {
      this.finishOne();
      return;
    }
    const utter = new SpeechSynthesisUtterance(text);
    utter.lang = state.lang;
    utter.rate = state.rate;
    utter.pitch = state.pitch;
    utter.volume = state.settings.volume;
    const chosen = state.voiceURI ? window.speechSynthesis.getVoices().find((v) => v.voiceURI === state.voiceURI) : null;
    const voice = chosen || pickVoice(state.lang);
    if (voice) utter.voice = voice;
    utter.onend = () => this.finishOne();
    utter.onerror = () => this.finishOne();
    window.speechSynthesis.speak(utter);
  },
  async playServer(text) {
    try {
      const neural = /^(kokoro-|neural-)/.test(String(state.settings.voicePref || ''));
      const body = { text, rate: state.settings.rate, pitch: state.settings.pitch };
      if (neural) body.voice = state.settings.voicePref;
      const res = await api('/api/tts', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!res.ok) throw new Error('tts failed');
      const blob = await res.blob();
      if (state.speakAborted) {
        this.finishOne();
        return;
      }
      const url = URL.createObjectURL(blob);
      const audio = new Audio(url);
      audio.volume = state.settings.volume;
      this.audio = audio;
      this.audioUrl = url;
      const done = () => {
        if (this.audio === audio) this.audio = null;
        if (this.audioUrl === url) {
          URL.revokeObjectURL(url);
          this.audioUrl = null;
        }
        this.finishOne();
      };
      audio.onended = done;
      audio.onerror = done;
      await audio.play();
    } catch {
      this.playBrowser(text);
    }
  },
};

// 按句切分：句末标点（。！？!?；;\n 以及后跟空格/结尾的英文句点）即切一句
function splitSentences(text) {
  const sentences = [];
  let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    let isEnd = '。！？!?；;\n'.includes(ch);
    if (ch === '.') {
      const next = text[i + 1];
      if (next === undefined || next === ' ' || next === '\n') isEnd = true;
    }
    if (!isEnd) continue;
    let j = i + 1;
    while (j < text.length && '。！？!?；;”’"\''.includes(text[j])) j += 1;
    const sentence = text.slice(start, j).trim();
    if (sentence) sentences.push(sentence);
    start = j;
    i = j - 1;
  }
  return { sentences, rest: text.slice(start) };
}

function startBrowserRecognition() {
  if (!SpeechRecognitionImpl) {
    toast('当前浏览器不支持语音识别，请使用 Chrome / Edge，或切换到云端语音模式');
    return;
  }
  const rec = new SpeechRecognitionImpl();
  rec.lang = state.lang;
  rec.interimResults = true;
  rec.continuous = false;
  rec.maxAlternatives = 1;
  let finalText = '';
  let failed = false;

  rec.onstart = () => setPhase('listening');
  rec.onresult = (event) => {
    let interim = '';
    for (let i = event.resultIndex; i < event.results.length; i += 1) {
      const transcript = event.results[i][0].transcript;
      if (event.results[i].isFinal) finalText += transcript;
      else interim += transcript;
    }
    const shown = `${finalText}${interim}`.trim();
    if (shown) els.status.textContent = `“${shown}”`;
  };
  rec.onerror = (event) => {
    const messages = {
      'not-allowed': '麦克风权限被拒绝，请在浏览器地址栏允许麦克风后重试',
      'service-not-allowed': '浏览器阻止了语音识别服务，请检查权限或切换云端语音模式',
      'no-speech': '没有听到声音，请再试一次',
      'audio-capture': '没有检测到麦克风设备',
      network: '语音识别网络异常：Chrome 的浏览器识别需要能访问 Google 服务，可改用云端语音模式',
    };
    if (event.error !== 'aborted') {
      failed = true;
      toast(messages[event.error] || `语音识别出错：${event.error}`);
    }
  };
  rec.onend = () => {
    state.recognition = null;
    if (state.phase === 'listening') setPhase('idle');
    const text = finalText.trim();
    if (text && !failed) handleUserText(text);
  };

  state.recognition = rec;
  try {
    rec.start();
  } catch {
    state.recognition = null;
    toast('无法启动语音识别，请稍后重试');
  }
}

function stopBrowserRecognition() {
  if (state.recognition) {
    try {
      state.recognition.stop();
    } catch {
      /* ignore */
    }
  }
}

async function startServerRecording() {
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
    toast('当前浏览器不支持录音，请使用较新的 Chrome / Edge / Safari');
    return;
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true },
    });
    const candidates = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];
    const mimeType = candidates.find((type) => MediaRecorder.isTypeSupported(type)) || '';
    const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
    state.stream = stream;
    state.recorder = recorder;
    state.chunks = [];

    recorder.ondataavailable = (event) => {
      if (event.data && event.data.size > 0) state.chunks.push(event.data);
    };
    recorder.onstop = () => {
      stream.getTracks().forEach((track) => track.stop());
      state.stream = null;
      state.recorder = null;
      const blob = new Blob(state.chunks, { type: recorder.mimeType || 'audio/webm' });
      state.chunks = [];
      if (blob.size < 1000) {
        setPhase('idle');
        toast('录音太短了，请再试一次');
        return;
      }
      sendAudio(blob);
    };

    recorder.start();
    setPhase('listening');
  } catch (err) {
    setPhase('idle');
    const denied = err && (err.name === 'NotAllowedError' || err.name === 'SecurityError');
    toast(denied ? '麦克风权限被拒绝，请在浏览器中允许麦克风' : '无法访问麦克风，请检查设备');
  }
}

function stopServerRecording() {
  if (state.recorder && state.recorder.state !== 'inactive') {
    try {
      state.recorder.stop();
    } catch {
      /* ignore */
    }
  }
}

async function sendAudio(blob) {
  setPhase('thinking');
  els.status.textContent = '正在识别语音…';
  try {
    const extByType = { 'audio/webm': 'webm', 'audio/mp4': 'mp4', 'audio/ogg': 'ogg' };
    const baseType = (blob.type || 'audio/webm').split(';')[0];
    const form = new FormData();
    form.append('file', blob, `speech.${extByType[baseType] || 'webm'}`);
    form.append('model', state.config.sttModel);
    form.append('response_format', 'json');
    if (state.lang.toLowerCase().startsWith('zh')) form.append('language', 'zh');

    const res = await api('/api/stt', { method: 'POST', body: form });
    if (!res.ok) throw new Error(await readError(res));
    const data = await res.json();
    const text = (data.text || '').trim();
    if (!text) {
      setPhase('idle');
      toast('没听清，请再说一次');
      return;
    }
    handleUserText(text);
  } catch (err) {
    setPhase('idle');
    toast(err.message || '语音识别失败');
  }
}

function handleUserText(raw) {
  const text = raw.trim();
  if (!text || state.generating) return;
  state.speakAborted = false;
  speech.reset();
  state.messages.push({ role: 'user', content: text });
  addBubble('user', text);
  askLlm();
}

function addRouteMeta(bubble, race, routeName) {
  if (!race || !race.winner) return;
  const level = state.settings.infoLevel;
  if (level === 'none' || level === 'minimal') return;
  const parts = [];
  if (race.winner.ttftMs != null) parts.push(`首字 ${(race.winner.ttftMs / 1000).toFixed(2)}s`);
  if (race.reason === 'quality_within_window' && race.gapMs != null) {
    parts.push(`比快模型慢 ${race.gapMs}ms（≤ ${race.graceMs}ms，质量优先）`);
  } else if (race.reason === 'fast_gap_exceeded') {
    parts.push(`高质量模型超过 ${race.graceMs}ms 未出首字，速度优先`);
  } else if (race.reason === 'quality_first') {
    parts.push('最快且质量最高');
  } else if (race.reason === 'quality_unavailable') {
    parts.push('高质量模型不可用，已降级');
  } else if (race.reason === 'fast_only') {
    parts.push('仅此线路可用');
  } else if (race.reason === 'fallback') {
    parts.push('竞速线路全部失败，走顺序兜底');
  }
  const others = (race.candidates || []).filter((c) => c.status !== 'winner' && c.ttftMs != null);
  if (others.length > 0 && level === 'debug') {
    parts.push(`其他：${others.map((c) => `${c.model} ${(c.ttftMs / 1000).toFixed(2)}s`).join('、')}`);
  }
  const meta = document.createElement('div');
  meta.className = 'meta';
  meta.textContent = `${routeName} · ${parts.join(' · ')}`;
  bubble.insertAdjacentElement('afterend', meta);
  scrollLog();
}

async function askLlm() {
  setPhase('thinking');
  state.generating = true;
  state.speakAborted = false;
  speech.reset();
  const bubble = addBubble('assistant', '', true);
  let full = '';
  let ttsBuffer = '';
  let raceMeta = null;
  let thinkEl = null;
  let thinkBody = null;
  let thinkStartAt = 0;

  const reasoningDisplay = state.settings.reasoningDisplay;
  const ensureThink = () => {
    if (reasoningDisplay === 'hidden') return;
    if (thinkEl) return;
    thinkStartAt = Date.now();
    thinkEl = document.createElement('details');
    thinkEl.className = 'think';
    thinkEl.open = reasoningDisplay === 'collapsible' || reasoningDisplay === 'expanded';
    const summary = document.createElement('summary');
    summary.textContent = '深度思考中…';
    thinkBody = document.createElement('div');
    thinkBody.className = 'think-body';
    thinkEl.appendChild(summary);
    thinkEl.appendChild(thinkBody);
    els.log.insertBefore(thinkEl, bubble);
  };
  const setReasoning = (text) => {
    if (!text || reasoningDisplay === 'hidden' || reasoningDisplay === 'duration') return;
    ensureThink();
    thinkBody.textContent = text;
    scrollLog();
  };
  const appendReasoning = (text) => {
    if (!text || reasoningDisplay === 'hidden' || reasoningDisplay === 'duration') return;
    ensureThink();
    thinkBody.textContent += text;
    scrollLog();
  };
  const finishThink = () => {
    if (!thinkEl) return;
    const seconds = ((Date.now() - thinkStartAt) / 1000).toFixed(1);
    thinkEl.open = reasoningDisplay === 'expanded';
    thinkEl.querySelector('summary').textContent =
      reasoningDisplay === 'expanded'
        ? `深度思考过程 · ${seconds}s`
        : `深度思考过程 · ${seconds}s（点击展开）`;
  };

  try {
    const s = state.settings;
    const history = state.messages.slice(-s.historyLimit);
    const deepThink = s.deepMode === 'off' ? false : s.deepMode === 'on' ? true : 'auto';
    state.deepThink = isDeepActive(history.filter((m) => m.role === 'user').at(-1)?.content || '');
    const res = await api('/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        messages: history,
        deepThink,
        persona: s.persona,
        tone: s.tone,
        replyLength: s.replyLength,
        temperature: s.temperature,
        maxTokens: s.maxTokens,
        raceGraceMs: s.raceGraceMs,
        routeTimeoutMs: s.routeTimeoutMs,
        historyLimit: s.historyLimit,
      }),
    });
    if (!res.ok) throw new Error(await readError(res));
    if (!res.body) throw new Error('浏览器不支持流式响应');

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';
      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (!payload || payload === '[DONE]') continue;
        try {
          const chunk = JSON.parse(payload);
          if (chunk.voice_route) {
            raceMeta = chunk.voice_race || null;
            els.badge.textContent = `当前线路：${chunk.voice_route}`;
            if (raceMeta?.reason === 'fast_gap_exceeded') {
              toast(`高质量模型超过 ${raceMeta.graceMs}ms 未出首字，已采用更快的 ${chunk.voice_route}`);
            } else if (chunk.voice_fallback) {
              toast(`已自动切换到 ${chunk.voice_route}`);
            }
            continue;
          }
          if (typeof chunk.voice_reasoning_full === 'string') {
            setReasoning(chunk.voice_reasoning_full);
            continue;
          }
          if (typeof chunk.voice_reasoning === 'string') {
            appendReasoning(chunk.voice_reasoning);
            continue;
          }
          const deltaObj = chunk.choices?.[0]?.delta || {};
          const rawReasoning = deltaObj.reasoning_content || deltaObj.reasoning || '';
          if (rawReasoning) appendReasoning(rawReasoning);
          const delta = deltaObj.content || chunk.choices?.[0]?.message?.content || '';
          if (delta) {
            if (thinkEl && thinkEl.open) finishThink();
            full += delta;
            bubble.textContent = full;
            scrollLog();
            const speakMode = state.settings.speakMode;
            if (speakMode === 'stream') {
              ttsBuffer += delta;
              const { sentences, rest } = splitSentences(ttsBuffer);
              if (sentences.length > 0) {
                sentences.forEach((s) => speech.push(s));
                ttsBuffer = rest;
              }
            }
          }
        } catch {
          /* ignore keep-alive or partial frames */
        }
      }
    }

    bubble.classList.remove('pending');
    finishThink();
    if (!full.trim()) {
      bubble.textContent = '（模型没有返回内容）';
      state.generating = false;
      setPhase('idle');
      return;
    }
    state.messages.push({ role: 'assistant', content: full });
    if (raceMeta) addRouteMeta(bubble, raceMeta, els.badge.textContent.replace(/^当前线路：/, '') || '');
    const speakMode = state.settings.speakMode;
    if (speakMode === 'stream') {
      const tail = ttsBuffer.trim();
      if (tail) speech.push(tail);
    } else if (
      speakMode === 'full' ||
      (speakMode === 'full-deep' && state.deepThink)
    ) {
      speech.push(full);
    }
    state.generating = false;
    if (!speech.playing && speech.queue.length === 0 && state.phase === 'speaking') setPhase('idle');
  } catch (err) {
    finishThink();
    bubble.remove();
    addBubble('error', err.message || '请求失败，请稍后重试');
    toast(err.message || '请求失败，请稍后重试');
    state.generating = false;
    setPhase('idle');
  }
}

function toggleOrb() {
  if (state.phase === 'thinking') return;
  if (state.phase === 'listening') {
    if (state.mode === 'browser') stopBrowserRecognition();
    else stopServerRecording();
    return;
  }
  if (state.phase === 'speaking') {
    if (!state.settings.interrupt) {
      toast('当前设置为「不允许打断朗读」，可在高级设置中开启');
      return;
    }
    state.speakAborted = true;
    speech.reset();
    setPhase('idle');
    return;
  }
  speech.reset();
  if (state.mode === 'browser') startBrowserRecognition();
  else startServerRecording();
}

function updateHint() {
  const base =
    state.mode === 'browser'
      ? '语音识别与朗读在浏览器内完成，推荐 Chrome / Edge；对话并发请求多条线路竞速，质量优先、慢超阈值自动用更快模型。'
      : '识别使用云端 Whisper，中文回复自动改用浏览器朗读；对话并发请求多条线路竞速，质量优先、慢超阈值自动用更快模型。';
  const deepNote =
    state.settings.deepMode === 'off'
      ? ' 深度思考已关闭。'
      : state.settings.deepMode === 'on'
        ? ' 深度思考始终开启：先推理再回答，会慢几秒。'
        : ' 深度思考自动识别复杂问题，简单问题走极速。';
  els.hint.textContent = `${base}${deepNote}`;
}

function populateVoices() {
  if (!('speechSynthesis' in window)) return;
  const voices = window.speechSynthesis.getVoices();
  const langPrefix = state.lang.split('-')[0].toLowerCase();
  const sorted = [...voices].sort((a, b) => {
    const aMatch = a.lang.toLowerCase().startsWith(langPrefix) ? 0 : 1;
    const bMatch = b.lang.toLowerCase().startsWith(langPrefix) ? 0 : 1;
    return aMatch - bMatch || a.name.localeCompare(b.name);
  });
  const current = state.voiceURI;
  els.voiceSelect.innerHTML = '';
  const auto = document.createElement('option');
  auto.value = '';
  auto.textContent = '自动（按偏好与语言匹配）';
  els.voiceSelect.appendChild(auto);
  sorted.forEach((v) => {
    const opt = document.createElement('option');
    opt.value = v.voiceURI;
    opt.textContent = `${v.name} (${v.lang})`;
    els.voiceSelect.appendChild(opt);
  });
  els.voiceSelect.value = sorted.some((v) => v.voiceURI === current) ? current : '';
}

function renderGreeting() {
  els.log.querySelectorAll('[data-greeting="1"]').forEach((el) => el.remove());
  const lines = {
    sweet: '嗨～我是小艾，想聊点什么呀？点麦克风就好～',
    brief: '在，请说。',
    warm: '你好呀，我在呢，慢慢说～',
    none: '',
  };
  const text = lines[state.settings.greeting] || '';
  if (!text) return;
  const el = addBubble('assistant', text);
  el.dataset.greeting = '1';
}

function applySettingsUi() {
  const s = state.settings;
  state.mode = s.sttMode;
  state.lang = s.lang;
  state.persona = s.persona;
  state.rate = s.rate;
  state.pitch = s.pitch;
  state.voiceURI = s.voiceURI || '';
  state.deepThink = s.deepMode === 'on';

  // 顶部快捷控件
  els.mode.value = s.sttMode;
  els.lang.value = s.lang;
  if (els.persona.querySelector(`option[value="${s.persona}"]`)) els.persona.value = s.persona;
  els.deepThink.checked = state.deepThink;

  // 高级面板 20 项
  if (els.setPersona.querySelector(`option[value="${s.persona}"]`)) els.setPersona.value = s.persona;
  els.rateRange.value = String(s.rate);
  els.pitchRange.value = String(s.pitch);
  els.rateValue.textContent = Number(s.rate).toFixed(2);
  els.pitchValue.textContent = Number(s.pitch).toFixed(2);
  els.setVoicePref.value = s.voicePref;
  els.voiceSelect.value = state.voiceURI;
  els.setReplyLength.value = s.replyLength;
  els.setTone.value = s.tone;
  els.setTemperature.value = String(s.temperature);
  els.tempValue.textContent = Number(s.temperature).toFixed(2);
  els.setMaxTokens.value = String(s.maxTokens);
  els.setDeepMode.value = s.deepMode;
  els.setReasoning.value = s.reasoningDisplay;
  els.setGrace.value = String(s.raceGraceMs);
  els.graceValue.textContent = String(s.raceGraceMs);
  els.setTimeoutRange.value = String(Math.round(s.routeTimeoutMs / 1000));
  els.timeoutValue.textContent = String(Math.round(s.routeTimeoutMs / 1000));
  els.setSttMode.value = s.sttMode;
  els.setLang.value = s.lang;
  els.setSpeakMode.value = s.speakMode;
  els.setInterrupt.checked = Boolean(s.interrupt);
  els.setHistory.value = String(s.historyLimit);
  els.historyValue.textContent = String(s.historyLimit);
  els.setVolume.value = String(s.volume);
  els.volumeValue.textContent = Number(s.volume).toFixed(2);
  els.setInfoLevel.value = s.infoLevel;
  els.setGreeting.value = s.greeting;

  const male = s.voicePref === 'kokoro-yunxi' || s.voicePref === 'kokoro-yunyang' || s.voicePref === 'male';
  els.genderToggle.textContent = male ? '男声' : '女声';
  els.genderToggle.title = male ? '当前男声，点我切女声' : '当前女声，点我切男声';

  els.badge.hidden = s.infoLevel === 'none';
  if (s.infoLevel === 'none') els.hint.hidden = true;
  updateHint();
  setPhase(state.phase);
}

function saveSettings(message) {
  localStorage.setItem('voiceSettings', JSON.stringify(state.settings));
  applySettingsUi();
  if (message) toast(message);
}

function readAdvancedSettings(silent = false) {
  const s = state.settings;
  s.persona = els.setPersona.value;
  s.rate = Number(els.rateRange.value);
  s.pitch = Number(els.pitchRange.value);
  s.voicePref = els.setVoicePref.value;
  s.replyLength = els.setReplyLength.value;
  s.tone = els.setTone.value;
  s.temperature = Number(els.setTemperature.value);
  s.maxTokens = Number(els.setMaxTokens.value);
  s.deepMode = els.setDeepMode.value;
  s.reasoningDisplay = els.setReasoning.value;
  s.raceGraceMs = Number(els.setGrace.value);
  s.routeTimeoutMs = Number(els.setTimeoutRange.value) * 1000;
  s.sttMode = els.setSttMode.value;
  s.lang = els.setLang.value;
  s.speakMode = els.setSpeakMode.value;
  s.interrupt = els.setInterrupt.checked;
  s.historyLimit = Number(els.setHistory.value);
  s.volume = Number(els.setVolume.value);
  s.infoLevel = els.setInfoLevel.value;
  const prevGreeting = s.greeting;
  s.greeting = els.setGreeting.value;
  if (prevGreeting !== s.greeting) renderGreeting();
  saveSettings(silent ? '' : '设置已保存并立即生效');
}

async function init() {
  try {
    const res = await fetch('/api/config');
    state.config = await res.json();
  } catch {
    state.config = { routes: [], race: { lanes: [], fallbacks: [], graceMs: 800 }, serverStt: false, serverTts: false, accessRequired: false, sttModel: '', ttsModel: '', ttsVoice: '' };
    toast('无法读取服务配置');
  }

  const serverDefaults = state.config.defaults || {};
  const saved = (() => {
    try {
      return JSON.parse(localStorage.getItem('voiceSettings') || '{}') || {};
    } catch {
      return {};
    }
  })();
  state.settings = { ...DEFAULTS, ...serverDefaults, ...saved };
  if (!state.settings.voiceURI) state.settings.voiceURI = localStorage.getItem('voiceURI') || '';

  const routes = Array.isArray(state.config.routes) ? state.config.routes : [];
  const race = state.config.race || { lanes: [], fallbacks: [], graceMs: 800 };
  if (race.lanes && race.lanes.length >= 2) {
    els.badge.textContent = `并发竞速 ${race.lanes.length} 路 · 兜底 ${(race.fallbacks || []).length} 路`;
    els.badge.title = [
      ...race.lanes.map((r, i) => `竞速${i + 1}（档次 T${r.tier}）：${r.name} · ${r.model}`),
      ...(race.fallbacks || []).map((r, i) => `兜底${i + 1}（档次 T${r.tier}）：${r.name} · ${r.model}`),
      `质量等待窗口 Δ = ${race.graceMs}ms`,
    ].join('\n');
  } else if (routes.length > 0) {
    els.badge.textContent = routes.length > 1 ? `主力 ${routes[0].name} · 备用 ${routes.length - 1} 条` : `线路 ${routes[0].name}`;
    els.badge.title = routes.map((r, i) => `${i === 0 ? '主力' : `备用${i}`}：${r.name}（${r.model} @ ${r.host}）`).join('\n');
  } else {
    els.badge.textContent = '未配置模型线路';
  }

  const deepCfg = state.config.deep || { available: false, routes: [], maxTokens: 1200 };
  if (!deepCfg.available) {
    state.settings.deepMode = 'off';
    els.deepThink.disabled = true;
    els.setDeepMode.disabled = true;
    els.deepThink.parentElement.title = '当前线路未配置 deepBody，无法开启深度思考';
  } else {
    els.deepThink.parentElement.title = `深度思考线路：${(deepCfg.routes || []).map((r) => r.model).join('、')}（最多 ${deepCfg.maxTokens} token）`;
  }

  const personas = Array.isArray(state.config.personas) && state.config.personas.length
    ? state.config.personas
    : [{ key: 'charm', name: '有魅力的贴心小艾' }];
  [els.persona, els.setPersona].forEach((select) => {
    select.innerHTML = '';
    personas.forEach((p) => {
      const opt = document.createElement('option');
      opt.value = p.key;
      opt.textContent = p.name;
      opt.title = p.prompt || '';
      select.appendChild(opt);
    });
  });

  if (!state.config.serverStt) {
    [els.mode, els.setSttMode].forEach((select) => {
      const option = select.querySelector('option[value="server"]');
      if (option) {
        option.disabled = true;
        option.textContent = '云端语音识别（未配置）';
      }
    });
  }

  if (state.config.accessRequired) {
    els.accessRow.hidden = false;
    els.accessCode.value = state.accessCode;
  }

  if ('speechSynthesis' in window) {
    populateVoices();
    window.speechSynthesis.onvoiceschanged = () => populateVoices();
  }
  applySettingsUi();
  renderGreeting();

  els.orb.addEventListener('click', toggleOrb);

  els.clear.addEventListener('click', () => {
    state.speakAborted = true;
    speech.reset();
    state.messages = [];
    els.log.innerHTML = '';
    renderGreeting();
    toast('已清空对话');
  });

  els.saveCode.addEventListener('click', () => {
    state.accessCode = els.accessCode.value.trim();
    sessionStorage.setItem('accessCode', state.accessCode);
    toast(state.accessCode ? '访问码已保存' : '已清除访问码');
  });

  // 顶部快捷控件同步到 20 项设置
  els.mode.addEventListener('change', () => {
    state.settings.sttMode = els.mode.value;
    saveSettings();
  });
  els.lang.addEventListener('change', () => {
    state.settings.lang = els.lang.value;
    if (state.phase === 'listening') {
      if (state.mode === 'browser') stopBrowserRecognition();
      else stopServerRecording();
    }
    populateVoices();
    saveSettings();
  });
  els.persona.addEventListener('change', () => {
    state.settings.persona = els.persona.value;
    saveSettings(`性格已切换为「${els.persona.selectedOptions[0]?.textContent || state.settings.persona}」`);
  });
  els.deepThink.addEventListener('change', () => {
    state.settings.deepMode = els.deepThink.checked ? 'on' : 'auto';
    saveSettings(els.deepThink.checked ? '已始终开启深度思考' : '已切回自动识别复杂问题');
  });

  // 高级面板：所有控件即时生效
  const advControls = [
    els.setPersona, els.rateRange, els.pitchRange, els.setVoicePref, els.setReplyLength,
    els.setTone, els.setTemperature, els.setMaxTokens, els.setDeepMode, els.setReasoning,
    els.setGrace, els.setTimeoutRange, els.setSttMode, els.setLang, els.setSpeakMode,
    els.setInterrupt, els.setHistory, els.setVolume, els.setInfoLevel, els.setGreeting,
  ];
  advControls.forEach((el) => {
    el.addEventListener('change', () => readAdvancedSettings(false));
    if (el.type === 'range') el.addEventListener('input', () => readAdvancedSettings(true));
  });
  els.voiceSelect.addEventListener('change', () => {
    state.settings.voiceURI = els.voiceSelect.value;
    if (state.settings.voiceURI) state.settings.voicePref = 'browser';
    saveSettings(state.settings.voiceURI ? '已指定系统音色' : '已恢复自动匹配音色');
  });
  els.genderToggle.addEventListener('click', () => {
    const male = state.settings.voicePref === 'kokoro-yunxi' || state.settings.voicePref === 'kokoro-yunyang' || state.settings.voicePref === 'male';
    state.settings.voicePref = male ? 'kokoro-xiaoxiao' : 'kokoro-yunxi';
    saveSettings(male ? '已切换为 Kokoro 女声 · 晓晓' : '已切换为 Kokoro 男声 · 云希');
    state.speakAborted = false;
    speech.reset();
    speech.push(male ? '换回晓晓啦，这样听起来更温柔一些～' : '我是云希，男声频道上线啦～');
  });
  els.tryVoice.addEventListener('click', () => {
    state.speakAborted = false;
    speech.reset();
    speech.push('嗨～我是小艾，这个声音听起来自然一点吗？');
  });
  els.applySettings.addEventListener('click', () => readAdvancedSettings(false));
  els.resetSettings.addEventListener('click', () => {
    state.settings = { ...DEFAULTS };
    localStorage.removeItem('voiceSettings');
    localStorage.removeItem('voiceRate');
    localStorage.removeItem('voicePitch');
    localStorage.removeItem('voiceURI');
    localStorage.removeItem('persona');
    localStorage.removeItem('deepThink');
    renderGreeting();
    saveSettings('已恢复 20 项推荐默认');
  });

  els.textForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const text = els.textInput.value.trim();
    if (!text) return;
    els.textInput.value = '';
    handleUserText(text);
  });

  setPhase('idle');
}

window.addEventListener('beforeunload', () => {
  if ('speechSynthesis' in window) window.speechSynthesis.cancel();
});

init();

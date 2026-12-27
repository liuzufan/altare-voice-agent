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
};

const SpeechRecognitionImpl = window.SpeechRecognition || window.webkitSpeechRecognition;

const state = {
  config: null,
  mode: 'browser',
  lang: 'zh-CN',
  phase: 'idle',
  messages: [],
  recognition: null,
  recorder: null,
  stream: null,
  chunks: [],
  audio: null,
  audioUrl: null,
  accessCode: sessionStorage.getItem('accessCode') || '',
  toastTimer: 0,
};

function toast(message) {
  els.toast.textContent = message;
  els.toast.hidden = false;
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => {
    els.toast.hidden = true;
  }, 3400);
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

  if (phase === 'idle') els.status.textContent = '点击麦克风开始说话';
  if (phase === 'listening') els.status.textContent = state.mode === 'browser' ? '正在聆听…' : '正在录音…再点一次结束';
  if (phase === 'thinking') els.status.textContent = '正在思考…';
  if (phase === 'speaking') els.status.textContent = '正在朗读…（点击麦克风可打断）';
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

function stopSpeaking() {
  if ('speechSynthesis' in window) window.speechSynthesis.cancel();
  if (state.audio) {
    try {
      state.audio.pause();
    } catch {
      /* ignore */
    }
    state.audio = null;
  }
  if (state.audioUrl) {
    URL.revokeObjectURL(state.audioUrl);
    state.audioUrl = null;
  }
  if (state.phase === 'speaking') setPhase('idle');
}

function hasCjk(text) {
  return /[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(text);
}

function pickVoice(lang) {
  const voices = window.speechSynthesis.getVoices();
  const target = lang.toLowerCase();
  return (
    voices.find((v) => v.lang.replace('_', '-').toLowerCase() === target) ||
    voices.find((v) => v.lang.replace('_', '-').toLowerCase().startsWith(target.split('-')[0])) ||
    null
  );
}

function browserSpeak(text) {
  if (!('speechSynthesis' in window)) {
    setPhase('idle');
    return;
  }
  const utter = new SpeechSynthesisUtterance(text);
  utter.lang = state.lang;
  utter.rate = 1;
  utter.pitch = 1;
  const voice = pickVoice(state.lang);
  if (voice) utter.voice = voice;
  utter.onend = () => {
    if (state.phase === 'speaking') setPhase('idle');
  };
  utter.onerror = () => {
    if (state.phase === 'speaking') setPhase('idle');
  };
  window.speechSynthesis.speak(utter);
}

async function serverSpeak(text) {
  try {
    const res = await api('/api/tts', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text }),
    });
    if (!res.ok) throw new Error(await readError(res));
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    state.audioUrl = url;
    const audio = new Audio(url);
    state.audio = audio;
    audio.onended = () => {
      if (state.phase === 'speaking') setPhase('idle');
    };
    audio.onerror = () => {
      if (state.phase === 'speaking') setPhase('idle');
    };
    await audio.play();
  } catch {
    browserSpeak(text);
  }
}

function speak(text) {
  if (!text) {
    setPhase('idle');
    return;
  }
  stopSpeaking();
  setPhase('speaking');
  const useServerTts = state.mode === 'server' && state.config?.serverTts && !hasCjk(text);
  if (useServerTts) serverSpeak(text);
  else browserSpeak(text);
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
  if (!text || state.phase === 'thinking') return;
  stopSpeaking();
  state.messages.push({ role: 'user', content: text });
  addBubble('user', text);
  askLlm();
}

async function askLlm() {
  setPhase('thinking');
  const bubble = addBubble('assistant', '', true);
  let full = '';

  try {
    const history = state.messages.slice(-12);
    const res = await api('/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ messages: history }),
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
            els.badge.textContent = `当前线路：${chunk.voice_route}`;
            if (chunk.voice_fallback) toast(`主力线路不可用，已自动切换到 ${chunk.voice_route}`);
            continue;
          }
          const delta = chunk.choices?.[0]?.delta?.content || chunk.choices?.[0]?.message?.content || '';
          if (delta) {
            full += delta;
            bubble.textContent = full;
            scrollLog();
          }
        } catch {
          /* ignore keep-alive or partial frames */
        }
      }
    }

    bubble.classList.remove('pending');
    if (!full.trim()) {
      bubble.textContent = '（模型没有返回内容）';
      setPhase('idle');
      return;
    }
    state.messages.push({ role: 'assistant', content: full });
    speak(full);
  } catch (err) {
    bubble.remove();
    addBubble('error', err.message || '请求失败，请稍后重试');
    toast(err.message || '请求失败，请稍后重试');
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
    stopSpeaking();
    return;
  }
  stopSpeaking();
  if (state.mode === 'browser') startBrowserRecognition();
  else startServerRecording();
}

function updateHint() {
  els.hint.textContent =
    state.mode === 'browser'
      ? '语音识别与朗读在浏览器内完成，推荐 Chrome / Edge；对话线路按「主力 → 备用」自动切换。'
      : '识别使用云端 Whisper，中文回复自动改用浏览器朗读；对话线路按「主力 → 备用」自动切换。';
}

async function init() {
  els.lang.value = navigator.language.toLowerCase().startsWith('zh') ? 'zh-CN' : 'en-US';
  state.lang = els.lang.value;

  try {
    const res = await fetch('/api/config');
    state.config = await res.json();
  } catch {
    state.config = { routes: [], serverStt: false, serverTts: false, accessRequired: false, sttModel: '', ttsModel: '', ttsVoice: '' };
    toast('无法读取服务配置');
  }

  const routes = Array.isArray(state.config.routes) ? state.config.routes : [];
  if (routes.length > 0) {
    els.badge.textContent = routes.length > 1 ? `主力 ${routes[0].name} · 备用 ${routes.length - 1} 条` : `线路 ${routes[0].name}`;
    els.badge.title = routes.map((r, i) => `${i === 0 ? '主力' : `备用${i}`}：${r.name}（${r.model} @ ${r.host}）`).join('\n');
  } else {
    els.badge.textContent = '未配置模型线路';
  }

  if (!state.config.serverStt) {
    const option = els.mode.querySelector('option[value="server"]');
    option.disabled = true;
    option.textContent = '云端语音识别（未配置）';
  }

  if (state.config.accessRequired) {
    els.accessRow.hidden = false;
    els.accessCode.value = state.accessCode;
  }

  if (!SpeechRecognitionImpl && !state.config.serverStt) {
    els.hint.textContent = '当前浏览器不支持语音识别且未启用云端识别，请使用 Chrome / Edge 打开。';
  } else {
    updateHint();
  }

  if ('speechSynthesis' in window) {
    window.speechSynthesis.getVoices();
    window.speechSynthesis.onvoiceschanged = () => window.speechSynthesis.getVoices();
  }

  els.orb.addEventListener('click', toggleOrb);

  els.clear.addEventListener('click', () => {
    stopSpeaking();
    state.messages = [];
    els.log.innerHTML = '';
    toast('已清空对话');
  });

  els.saveCode.addEventListener('click', () => {
    state.accessCode = els.accessCode.value.trim();
    sessionStorage.setItem('accessCode', state.accessCode);
    toast(state.accessCode ? '访问码已保存' : '已清除访问码');
  });

  els.mode.addEventListener('change', () => {
    if (state.phase === 'listening') {
      if (state.mode === 'browser') stopBrowserRecognition();
      else stopServerRecording();
    }
    state.mode = els.mode.value;
    updateHint();
  });

  els.lang.addEventListener('change', () => {
    state.lang = els.lang.value;
    if (state.phase === 'listening') {
      if (state.mode === 'browser') stopBrowserRecognition();
      else stopServerRecording();
    }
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

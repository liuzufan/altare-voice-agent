const $ = (id) => document.getElementById(id);

const DEFAULTS = {
  persona: 'stellar',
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
  webSearch: true,
  voiceURI: '',
};

const RECOMMENDED_SCRIPT =
  '大家好，我是 Stellar 的声音合伙人。今天窗外的光很漂亮，我想把这份心情慢慢读给你听。生活总有忙乱的时候，累了就停下来喝口水，深呼吸一下。我喜欢温柔地和人聊天，也喜欢偶尔开一个小小的玩笑，希望你听到这段话的时候，能觉得轻松一点。';

const $els = {};
const IDS = [
  'starfield', 'cursorDot', 'cursorRing', 'stage', 'hero', 'heroTitle', 'orbStage', 'spectrumCanvas',
  'routeBadge', 'miniOrb', 'historyBtn', 'searchBtn', 'genderToggle', 'settingsBtn', 'orb', 'micBars', 'status',
  'log', 'deepChip', 'searchChip', 'newChatBtn', 'textForm', 'textInput', 'dockFoot',
  'drawer', 'drawerBackdrop', 'drawerClose', 'drawerTitle', 'drawerTabs',
  'setPersona', 'setTone', 'setReplyLength', 'setGreeting', 'setVoicePref', 'rateRange', 'pitchRange', 'setVolume', 'voiceSelect',
  'rateValue', 'pitchValue', 'volumeValue', 'tryVoice', 'genderTogglePanel', 'setDeepMode', 'setReasoning', 'setGrace', 'setTimeoutRange',
  'setTemperature', 'setMaxTokens', 'graceValue', 'timeoutValue', 'tempValue', 'maxTokensValue', 'routeList',
  'setSttMode', 'setLang', 'setSpeakMode', 'setInterrupt', 'setHistory', 'historyValue', 'setWebSearch', 'setInfoLevel', 'accessCode', 'saveCode', 'resetSettings',
  'historyNew', 'historyRefresh', 'historyList',
  'cloneStatusBox', 'recToggleBtn', 'recToggleLabel', 'recTime', 'cloneFile', 'playRefBtn', 'refInfo',
  'cloneRefText', 'fillScriptBtn', 'cloneScriptPreview', 'cloneGenText', 'cloneSpeed', 'cloneSpeedValue', 'runCloneBtn', 'cloneResult', 'cloneSamples',
  'robotBase', 'robotTurn', 'robotAccess', 'actionChips', 'configSnippet', 'copySnippet', 'robotTestText', 'robotTestBtn', 'robotResult',
  'searchBackdrop', 'searchModal', 'searchForm', 'searchInput', 'searchClose', 'searchResults', 'toast',
];
IDS.forEach((id) => { $els[id] = $(id); });
const els = $els;

const SpeechRecognitionImpl = window.SpeechRecognition || window.webkitSpeechRecognition;
const DEEP_KEYWORDS =
  /(为什么|怎么(办|做|规划|安排|设计|选|学|提升|判断|比较)|如何(规划|安排|设计|选择|判断|比较|提高|解决)|区别|对比|利弊|优缺点|策略|方案|计划|推理|分析|算一下|计算|几(天|周|个月)|预算|适合我|帮我(决定|分析|规划|比较)|是不是|会不会|该不该|原因|逻辑|python|代码|excel|面试|职场|感情|关系|纠结|建议)/i;

function autoDeepDetect(text) {
  const s = String(text || '').trim();
  return Boolean(s) && (s.length >= 45 || DEEP_KEYWORDS.test(s));
}

const state = {
  config: null,
  settings: { ...DEFAULTS },
  phase: 'idle',
  generating: false,
  speakAborted: false,
  deepThink: false,
  messages: [],
  conversationId: null,
  recognition: null,
  recorder: null,
  stream: null,
  chunks: [],
  accessCode: sessionStorage.getItem('accessCode') || '',
  toastTimer: 0,
  saveTimer: 0,
};

/* =====================================================================
 * 1. Web Audio 引擎：TTS 与麦克风双源实时分析，驱动星核频谱与背景星场
 * ===================================================================== */
const audioFX = {
  ctx: null,
  analyser: null,
  gain: null,
  srcNode: null,
  player: null,
  currentUrl: null,
  playToken: 0,
  micCtx: null,
  micAnalyser: null,
  micSource: null,
  micStream: null,
  freqBuf: new Uint8Array(128),
  timeBuf: new Uint8Array(256),
  levels: { bass: 0, mid: 0, high: 0, rms: 0, active: false },

  ensure() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      this.ctx = new AC();
      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 256;
      this.analyser.smoothingTimeConstant = 0.8;
      this.gain = this.ctx.createGain();
      this.gain.gain.value = state.settings.volume;
      this.analyser.connect(this.gain);
      this.gain.connect(this.ctx.destination);
      this.player = new Audio();
      this.srcNode = this.ctx.createMediaElementSource(this.player);
      this.srcNode.connect(this.analyser);
      this.freqBuf = new Uint8Array(this.analyser.frequencyBinCount);
      this.timeBuf = new Uint8Array(this.analyser.fftSize);
    }
    if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
    return this.ctx;
  },

  playBlob(blob) {
    const token = ++this.playToken;
    this.stopPlayer(false);
    const ctx = this.ensure();
    if (!ctx || !this.player) return Promise.resolve(false);
    const url = URL.createObjectURL(blob);
    this.currentUrl = url;
    this.gain.gain.value = state.settings.volume;
    this.player.src = url;
    return new Promise((resolve) => {
      const cleanup = () => {
        if (this.currentUrl === url) {
          URL.revokeObjectURL(url);
          this.currentUrl = null;
        }
      };
      this.player.onended = () => { cleanup(); resolve(token === this.playToken); };
      this.player.onerror = () => { cleanup(); resolve(false); };
      this.player.play().then(() => {
        if (token !== this.playToken) resolve(false);
      }).catch(() => { cleanup(); resolve(false); });
    });
  },

  stopPlayer(invalidate = true) {
    if (invalidate) this.playToken += 1;
    if (this.player) {
      try { this.player.pause(); } catch {}
    }
    if (this.currentUrl) {
      URL.revokeObjectURL(this.currentUrl);
      this.currentUrl = null;
    }
  },

  async startMicMeter(stream) {
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!this.micCtx) this.micCtx = new AC();
      if (this.micCtx.state === 'suspended') await this.micCtx.resume();
      this.stopMicMeter(false);
      this.micStream = stream;
      this.micAnalyser = this.micCtx.createAnalyser();
      this.micAnalyser.fftSize = 256;
      this.micAnalyser.smoothingTimeConstant = 0.72;
      this.micSource = this.micCtx.createMediaStreamSource(stream);
      this.micSource.connect(this.micAnalyser);
      this.micFreq = new Uint8Array(this.micAnalyser.frequencyBinCount);
      this.micTime = new Uint8Array(this.micAnalyser.fftSize);
    } catch { /* 没权限时退回模拟呼吸 */ }
  },

  stopMicMeter(stopTracks = true) {
    if (this.micSource) { try { this.micSource.disconnect(); } catch {} this.micSource = null; }
    this.micAnalyser = null;
    if (stopTracks && this.micStream) {
      this.micStream.getTracks().forEach((t) => t.stop());
      this.micStream = null;
    }
  },

  sample(nowMs) {
    let freq = this.freqBuf;
    let time = this.timeBuf;
    let active = false;

    if (state.phase === 'listening') {
      if (this.micAnalyser) {
        this.micAnalyser.getByteFrequencyData(this.micFreq);
        this.micAnalyser.getByteTimeDomainData(this.micTime);
        freq = this.micFreq; time = this.micTime; active = true;
      }
    } else if (state.phase === 'speaking' && this.analyser) {
      this.analyser.getByteFrequencyData(this.freqBuf);
      this.analyser.getByteTimeDomainData(this.timeBuf);
      active = true;
    }

    let bass = 0, mid = 0, high = 0, rms = 0;
    if (active) {
      for (let i = 0; i < 8; i++) bass += freq[i];
      for (let i = 8; i < 36; i++) mid += freq[i];
      for (let i = 36; i < 90; i++) high += freq[i];
      bass /= 8 * 255; mid /= 28 * 255; high /= 54 * 255;
      for (let i = 0; i < time.length; i++) { const v = (time[i] - 128) / 128; rms += v * v; }
      rms = Math.sqrt(rms / time.length);
    } else if (state.phase === 'speaking') {
      // 系统语音兜底：用柔和波动模拟声纹
      const t = nowMs / 180;
      bass = 0.25 + 0.2 * Math.abs(Math.sin(t));
      mid = 0.3 + 0.25 * Math.abs(Math.sin(t * 1.4));
      high = 0.15 + 0.15 * Math.abs(Math.cos(t * 1.9));
      rms = 0.2;
    }

    this.levels.bass += (bass - this.levels.bass) * 0.3;
    this.levels.mid += (mid - this.levels.mid) * 0.3;
    this.levels.high += (high - this.levels.high) * 0.3;
    this.levels.rms += (rms - this.levels.rms) * 0.35;
    this.levels.active = active || state.phase === 'speaking';
    this._freq = freq;
    this._time = time;
    return this.levels;
  },
};

/* =====================================================================
 * 2. 星场 + 鼠标跟随 + 星轨连线 + 彗星尾迹 + 点击星波
 * ===================================================================== */
const starFX = {
  canvas: els.starfield,
  ctx: els.starfield.getContext('2d'),
  stars: [],
  neighbors: [],
  sparks: [],
  ripples: [],
  trail: [],
  mouse: { x: -999, y: -999, tx: -999, ty: -999, nx: 0, ny: 0, vx: 0 },
  parallax: { x: 0, y: 0 },
  w: 0, h: 0,

  init() {
    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      this.w = window.innerWidth; this.h = window.innerHeight;
      this.canvas.width = this.w * dpr;
      this.canvas.height = this.h * dpr;
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      this.buildStars();
    };
    resize();
    window.addEventListener('resize', resize);

    window.addEventListener('pointermove', (e) => {
      this.mouse.x = e.clientX; this.mouse.y = e.clientY;
      this.mouse.nx = (e.clientX / this.w - 0.5) * 2;
      this.mouse.ny = (e.clientY / this.h - 0.5) * 2;
      this.trail.push({ x: e.clientX, y: e.clientY, life: 1 });
      if (this.trail.length > 24) this.trail.shift();
      if (Math.random() < 0.55) {
        this.sparks.push({
          x: e.clientX + (Math.random() - 0.5) * 8,
          y: e.clientY + (Math.random() - 0.5) * 8,
          vx: (Math.random() - 0.5) * 0.7,
          vy: (Math.random() - 0.5) * 0.7 - 0.2,
          life: 1,
          size: 1 + Math.random() * 1.6,
          hue: Math.random() < 0.6 ? '236,199,157' : '229,156,181',
        });
        if (this.sparks.length > 180) this.sparks.shift();
      }
    }, { passive: true });

    window.addEventListener('pointerdown', (e) => {
      if (e.target.closest('.drawer, .search-modal')) return;
      this.ripples.push({ x: e.clientX, y: e.clientY, r: 6, life: 1 });
      for (let i = 0; i < 26; i++) {
        const a = (Math.PI * 2 * i) / 26 + Math.random() * 0.2;
        const sp = 1.5 + Math.random() * 3.5;
        this.sparks.push({
          x: e.clientX, y: e.clientY,
          vx: Math.cos(a) * sp, vy: Math.sin(a) * sp,
          life: 1, size: 1.4 + Math.random() * 2, hue: i % 2 ? '236,199,157' : '229,156,181',
        });
      }
    });
  },

  buildStars() {
    const count = Math.min(240, Math.max(100, Math.round((this.w * this.h) / 8500)));
    this.stars = Array.from({ length: count }, () => {
      const z = 0.25 + Math.random() * 0.95;
      return {
        x: Math.random() * this.w,
        y: Math.random() * this.h,
        z,
        r: (0.6 + Math.random() * 1.4) * z,
        tw: 0.6 + Math.random() * 1.8,
        ph: Math.random() * Math.PI * 2,
        ox: 0, oy: 0, // 点击冲击位移
      };
    });
    this.neighbors = this.stars.map((s, i) => {
      const list = [];
      for (let j = 0; j < this.stars.length; j++) {
        if (i === j) continue;
        const dx = this.stars[j].x - s.x;
        const dy = this.stars[j].y - s.y;
        const d = Math.hypot(dx, dy);
        if (d < 110) list.push([j, d]);
      }
      list.sort((a, b) => a[1] - b[1]);
      return list.slice(0, 3).map(([j]) => j).filter((j) => j > i);
    });
  },

  step(nowMs, energy) {
    const ctx = this.ctx;
    ctx.clearRect(0, 0, this.w, this.h);
    this.parallax.x += (this.mouse.nx - this.parallax.x) * 0.04;
    this.parallax.y += (this.mouse.ny - this.parallax.y) * 0.04;

    // 星云视差
    document.querySelector('.nebula.n1').style.transform = `translate3d(${this.parallax.x * 34}px, ${this.parallax.y * 26}px, 0)`;
    document.querySelector('.nebula.n2').style.transform = `translate3d(${this.parallax.x * -42}px, ${this.parallax.y * -30}px, 0)`;
    document.querySelector('.nebula.n3').style.transform = `translate3d(${this.parallax.x * 20}px, ${this.parallax.y * -18}px, 0)`;

    const t = nowMs * 0.001;
    const pos = new Array(this.stars.length);
    const bassBoost = energy.bass * 1.6;

    this.stars.forEach((s, i) => {
      let dx = s.x - this.parallax.x * s.z * 30;
      let dy = s.y - this.parallax.y * s.z * 30;
      // 鼠标轻微引力/斥力扰动
      const mdx = dx - this.mouse.x, mdy = dy - this.mouse.y;
      const md = Math.hypot(mdx, mdy);
      let pushX = 0, pushY = 0;
      if (md < 140 && md > 0.1) {
        const f = (1 - md / 140) * 18;
        pushX = (mdx / md) * f; pushY = (mdy / md) * f;
      }
      // 冲击波径向推散
      this.ripples.forEach((rp) => {
        const rx = dx - rp.x, ry = dy - rp.y;
        const rd = Math.hypot(rx, ry) || 1;
        const band = Math.abs(rd - rp.r);
        if (band < 50 && rp.life > 0) {
          const k = (1 - band / 50) * rp.life * 14;
          pushX += (rx / rd) * k; pushY += (ry / rd) * k;
        }
      });
      dx += pushX + Math.sin(t * 0.2 + s.ph) * 3 * bassBoost;
      dy += pushY + Math.cos(t * 0.2 + s.ph) * 3 * bassBoost;
      pos[i] = [dx, dy];
    });

    // 星轨连线
    ctx.lineWidth = 0.7;
    for (let i = 0; i < this.stars.length; i++) {
      const a = pos[i];
      for (const j of this.neighbors[i]) {
        const b = pos[j];
        const dist = Math.hypot(a[0] - b[0], a[1] - b[1]);
        if (dist > 135) continue;
        const baseAlpha = (1 - dist / 135) * (0.07 + energy.bass * 0.12);
        ctx.strokeStyle = `rgba(236, 199, 157, ${baseAlpha.toFixed(3)})`;
        ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke();
      }
    }

    // 鼠标星轨：光标附近的星连起来
    const mx = this.mouse.x, my = this.mouse.y;
    if (mx > 0) {
      const near = [];
      pos.forEach((p, i) => {
        const d = Math.hypot(p[0] - mx, p[1] - my);
        if (d < 175) near.push([i, d]);
      });
      near.sort((a, b) => a[1] - b[1]);
      for (let k = 0; k < Math.min(near.length, 14); k++) {
        const [i, d] = near[k];
        const alpha = (1 - d / 175) * 0.34;
        ctx.strokeStyle = `rgba(236, 199, 157, ${alpha.toFixed(3)})`;
        ctx.lineWidth = 0.8;
        ctx.beginPath(); ctx.moveTo(mx, my); ctx.lineTo(pos[i][0], pos[i][1]); ctx.stroke();
        if (k > 0) {
          const [pi] = near[k - 1];
          ctx.strokeStyle = `rgba(229, 156, 181, ${(alpha * 0.45).toFixed(3)})`;
          ctx.lineWidth = 0.6;
          ctx.beginPath(); ctx.moveTo(pos[i][0], pos[i][1]); ctx.lineTo(pos[pi][0], pos[pi][1]); ctx.stroke();
        }
      }
    }

    // 星星本体
    this.stars.forEach((s, i) => {
      const tw = 0.55 + 0.45 * Math.sin(t * s.tw + s.ph);
      const alpha = Math.min(1, tw * (0.45 + s.z * 0.35) + energy.high * 0.25);
      ctx.fillStyle = `rgba(255, 244, 228, ${alpha.toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(pos[i][0], pos[i][1], s.r * (1 + energy.bass * 0.5), 0, Math.PI * 2);
      ctx.fill();
    });

    // 点击星波
    for (let i = this.ripples.length - 1; i >= 0; i--) {
      const rp = this.ripples[i];
      rp.r += 4.2; rp.life -= 0.022;
      if (rp.life <= 0) { this.ripples.splice(i, 1); continue; }
      ctx.strokeStyle = `rgba(236, 199, 157, ${(rp.life * 0.42).toFixed(3)})`;
      ctx.lineWidth = 1.4;
      ctx.beginPath(); ctx.arc(rp.x, rp.y, rp.r, 0, Math.PI * 2); ctx.stroke();
    }

    // 星尘粒子
    for (let i = this.sparks.length - 1; i >= 0; i--) {
      const p = this.sparks[i];
      p.x += p.vx; p.y += p.vy; p.vx *= 0.97; p.vy *= 0.97; p.life -= 0.024;
      if (p.life <= 0) { this.sparks.splice(i, 1); continue; }
      ctx.fillStyle = `rgba(${p.hue}, ${(p.life * 0.85).toFixed(3)})`;
      ctx.beginPath(); ctx.arc(p.x, p.y, p.size * p.life, 0, Math.PI * 2); ctx.fill();
    }

    // 彗星尾迹丝带
    if (this.trail.length > 2) {
      this.trail.forEach((p) => { p.life *= 0.86; });
      while (this.trail.length && this.trail[0].life < 0.05) this.trail.shift();
      if (this.trail.length > 2) {
        ctx.save();
        ctx.lineCap = 'round'; ctx.lineJoin = 'round';
        for (let i = 1; i < this.trail.length; i++) {
          const a = this.trail[i - 1], b = this.trail[i];
          ctx.strokeStyle = `rgba(236, 199, 157, ${(b.life * 0.35).toFixed(3)})`;
          ctx.lineWidth = b.life * 2.4;
          ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
        }
        ctx.restore();
      }
    }
  },
};

/* =====================================================================
 * 3. 星核频谱画布：径向频谱条 + 声波圆环 + 旋转星轨
 * ===================================================================== */
const spectrumFX = {
  canvas: els.spectrumCanvas,
  ctx: els.spectrumCanvas.getContext('2d'),
  bars: new Array(84).fill(0),
  phase: 0,

  draw(nowMs, levels) {
    const ctx = this.ctx;
    const W = this.canvas.width, H = this.canvas.height;
    const cx = W / 2, cy = H / 2;
    ctx.clearRect(0, 0, W, H);
    const t = nowMs * 0.001;
    this.phase += 0.004 + levels.rms * 0.03 + (state.phase === 'thinking' ? 0.02 : 0);

    const speaking = state.phase === 'speaking';
    const listening = state.phase === 'listening';
    const active = speaking || listening;

    // 内层柔光（随声音能量呼吸）
    const glowR = 78 + levels.bass * 38 + Math.sin(t * 1.6) * 4;
    const grad = ctx.createRadialGradient(cx, cy, 10, cx, cy, glowR + 40);
    grad.addColorStop(0, `rgba(236, 199, 157, ${0.14 + levels.bass * 0.25})`);
    grad.addColorStop(0.55, `rgba(229, 156, 181, ${0.07 + levels.mid * 0.12})`);
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = grad;
    ctx.beginPath(); ctx.arc(cx, cy, glowR + 40, 0, Math.PI * 2); ctx.fill();

    // 外层旋转虚线星轨
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(this.phase * 0.35);
    ctx.setLineDash([2, 9]);
    ctx.strokeStyle = 'rgba(236, 199, 157, 0.24)';
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.arc(0, 0, 122, 0, Math.PI * 2); ctx.stroke();
    ctx.restore();

    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(-this.phase * 0.55);
    ctx.setLineDash([22, 38]);
    ctx.strokeStyle = 'rgba(229, 156, 181, 0.22)';
    ctx.lineWidth = 1.2;
    ctx.beginPath(); ctx.arc(0, 0, 132, 0, Math.PI * 2); ctx.stroke();
    ctx.restore();

    // 径向频谱柱（镜像对称，更有星环美感）
    const N = this.bars.length;
    const baseR = 92;
    const freq = audioFX._freq;
    for (let i = 0; i < N; i++) {
      const sym = i < N / 2 ? i : N - 1 - i; // 左右对称
      const bin = Math.min((freq?.length || 128) - 1, Math.floor((sym / (N / 2)) * 58));
      let target = active && freq ? (freq[bin] || 0) / 255 : 0;
      if (!active) {
        target = 0.08 + 0.06 * Math.sin(t * 1.8 + i * 0.32) + (state.phase === 'thinking' ? 0.1 + 0.08 * Math.sin(t * 5 + i * 0.5) : 0);
      }
      this.bars[i] += (target - this.bars[i]) * (active ? 0.35 : 0.1);
      const len = 3 + this.bars[i] * 52;
      const angle = (i / N) * Math.PI * 2 - Math.PI / 2 + this.phase * 0.08;
      const x1 = cx + Math.cos(angle) * baseR;
      const y1 = cy + Math.sin(angle) * baseR;
      const x2 = cx + Math.cos(angle) * (baseR + len);
      const y2 = cy + Math.sin(angle) * (baseR + len);
      const alpha = 0.32 + this.bars[i] * 0.65;
      ctx.strokeStyle = i % 3 === 0 ? `rgba(229, 156, 181, ${alpha})` : `rgba(236, 199, 157, ${alpha})`;
      ctx.lineWidth = 2.1;
      ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
    }

    // 声波圆环（时域波形）
    const time = audioFX._time;
    if (time && (active || state.phase === 'speaking')) {
      ctx.strokeStyle = 'rgba(255, 240, 220, 0.65)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      const steps = 160;
      for (let i = 0; i <= steps; i++) {
        const idx = Math.floor((i / steps) * (time.length - 1));
        const v = (time[idx] - 128) / 128;
        const angle = (i / steps) * Math.PI * 2 - Math.PI / 2;
        const r = 88 + v * 34;
        const x = cx + Math.cos(angle) * r, y = cy + Math.sin(angle) * r;
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.closePath();
      ctx.stroke();
    }
  },
};

/* =====================================================================
 * 4. 光标光晕环 + 磁吸控件 + 卡片聚光
 * ===================================================================== */
function initCursorAndMagnetics() {
  const dot = els.cursorDot, ring = els.cursorRing;
  let x = -100, y = -100, rx = -100, ry = -100;
  window.addEventListener('pointermove', (e) => {
    x = e.clientX; y = e.clientY;
    dot.style.transform = `translate(${x - 3}px, ${y - 3}px)`;
  }, { passive: true });
  window.addEventListener('pointerover', (e) => {
    const hit = e.target.closest('button, a, input, select, textarea, label, summary');
    ring.classList.toggle('hover', Boolean(hit));
  });

  function loop() {
    rx += (x - rx) * 0.16; ry += (y - ry) * 0.16;
    ring.style.transform = `translate(${rx - ring.offsetWidth / 2}px, ${ry - ring.offsetHeight / 2}px)`;
    requestAnimationFrame(loop);
  }
  loop();

  document.querySelectorAll('.magnetic').forEach((el) => {
    el.addEventListener('pointermove', (e) => {
      const r = el.getBoundingClientRect();
      const dx = e.clientX - (r.left + r.width / 2);
      const dy = e.clientY - (r.top + r.height / 2);
      el.style.transform = `translate(${dx * 0.22}px, ${dy * 0.22}px)`;
    });
    el.addEventListener('pointerleave', () => { el.style.transform = ''; });
  });

  // 主舞台轻跟随视差
  window.addEventListener('pointermove', () => {
    const { nx, ny } = starFX.mouse;
    els.hero.style.transform = `translate3d(${nx * 9}px, ${ny * 6}px, 0)`;
    els.orbStage.style.transform = `translate3d(${nx * 14}px, ${ny * 10}px, 0)`;
  }, { passive: true });

  document.addEventListener('pointermove', (e) => {
    const bubble = e.target.closest('.msg-bubble');
    if (!bubble) return;
    const r = bubble.getBoundingClientRect();
    bubble.style.setProperty('--mx', `${e.clientX - r.left}px`);
    bubble.style.setProperty('--my', `${e.clientY - r.top}px`);
  });
}

function masterLoop(nowMs) {
  const levels = audioFX.sample(nowMs);
  starFX.step(nowMs, levels);
  spectrumFX.draw(nowMs, levels);

  if (state.phase === 'listening' && els.micBars.classList.contains('on')) {
    const bars = els.micBars.children;
    for (let i = 0; i < bars.length; i++) {
      const v = audioFX._freq ? (audioFX._freq[3 + i * 6] || 0) / 255 : 0.2;
      bars[i].style.height = `${5 + v * 19}px`;
    }
  }
  requestAnimationFrame(masterLoop);
}

/* =====================================================================
 * 5. 基础工具、状态与提示
 * ===================================================================== */
function toast(message) {
  els.toast.textContent = message;
  els.toast.hidden = false;
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => { els.toast.hidden = true; }, 3400);
}

function scrollLog() {
  $('conversation').scrollTop = 1e7;
}

async function api(path, options = {}) {
  const headers = new Headers(options.headers || {});
  if (state.accessCode) headers.set('x-access-code', state.accessCode);
  const res = await fetch(path, { ...options, headers });
  if (res.status === 401) {
    openDrawer('settings');
    toast('访问码不正确，请在设置中重新填写');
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
  return /[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(String(text || ''));
}

function greetingText() {
  const lines = {
    sweet: '嗨～我是 Stellar，今天想跟我分享什么？',
    warm: '你好呀，我在呢。慢慢说，我听着～',
    brief: '在，请说。',
    none: '',
  };
  return lines[state.settings.greeting] || '';
}

function setPhase(phase) {
  state.phase = phase;
  [els.orb, els.miniOrb].forEach((el) => {
    el.classList.toggle('listening', phase === 'listening');
    el.classList.toggle('speaking', phase === 'speaking');
    el.classList.toggle('thinking', phase === 'thinking');
  });
  els.orb.disabled = phase === 'thinking';
  els.orb.setAttribute('aria-label', phase === 'listening' ? '停止聆听' : '开始说话');
  els.micBars.classList.toggle('on', phase === 'listening');

  const level = state.settings.infoLevel;
  if (level === 'none') {
    els.status.textContent = ''; els.dockFoot.textContent = '';
    return;
  }
  if (phase === 'idle') els.status.textContent = greetingText();
  if (phase === 'listening') els.status.textContent = state.settings.sttMode === 'browser' ? '正在聆听你的声音…' : '正在录音…再点一次结束';
  if (phase === 'thinking') els.status.textContent = state.deepThink ? 'Stellar 正在深度思考…' : 'Stellar 正在想怎么回你…';
  if (phase === 'speaking') els.status.textContent = state.settings.interrupt ? 'Stellar 正在说…点星光可打断' : 'Stellar 正在说…';
  updateDockFoot();
}

function updateDockFoot() {
  if (state.settings.infoLevel === 'none') { els.dockFoot.textContent = ''; return; }
  const s = state.settings;
  const bits = [
    s.deepMode === 'on' ? '深度思考 · 常开' : s.deepMode === 'auto' ? '深度思考 · 自动' : '深度思考 · 关',
    s.webSearch ? '联网查证 · 开' : '联网查证 · 关',
  ];
  els.dockFoot.textContent = bits.join('   ·   ');
}

/* =====================================================================
 * 6. 语音朗读队列（接入 Web Audio 以便驱动频谱光环）
 * ===================================================================== */
const speech = {
  queue: [], playing: false, gen: 0,
  reset() {
    this.gen += 1;
    this.queue = []; this.playing = false;
    audioFX.stopPlayer(true);
    if ('speechSynthesis' in window) window.speechSynthesis.cancel();
  },
  push(text) {
    const clean = (text || '').trim();
    if (!clean || state.speakAborted || state.settings.speakMode === 'off') return;
    this.queue.push(clean);
    this.pump();
  },
  pump() {
    if (this.playing) return;
    const text = this.queue.shift();
    const g = this.gen;
    if (!text) {
      if (!state.generating && state.phase === 'speaking') setPhase('idle');
      return;
    }
    if (state.phase !== 'speaking') setPhase('speaking');
    this.playing = true;
    const neural = /^(kokoro-|neural-)/.test(String(state.settings.voicePref || ''));
    const useServerTts = neural || (state.settings.sttMode === 'server' && state.config?.serverTts && !hasCjk(text));
    if (useServerTts) this.playServer(text, g);
    else this.playBrowser(text, g);
  },
  finishOne(g) {
    if (g !== undefined && g !== this.gen) return;
    this.playing = false;
    if (this.queue.length > 0) { this.pump(); return; }
    if (!state.generating && state.phase === 'speaking') setPhase('idle');
  },
  playBrowser(text, g) {
    if (g !== this.gen || !('speechSynthesis' in window)) { this.finishOne(g); return; }
    const utter = new SpeechSynthesisUtterance(text);
    utter.lang = state.settings.lang;
    utter.rate = state.settings.rate;
    utter.pitch = state.settings.pitch;
    utter.volume = state.settings.volume;
    const chosen = state.settings.voiceURI
      ? window.speechSynthesis.getVoices().find((v) => v.voiceURI === state.settings.voiceURI) : null;
    if (chosen) utter.voice = chosen;
    utter.onend = () => this.finishOne(g);
    utter.onerror = () => this.finishOne(g);
    window.speechSynthesis.speak(utter);
  },
  async playServer(text, g) {
    try {
      const neural = /^(kokoro-|neural-)/.test(String(state.settings.voicePref || ''));
      const body = { text, rate: state.settings.rate, pitch: state.settings.pitch };
      if (neural) body.voice = state.settings.voicePref;
      const res = await api('/api/tts', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      });
      if (!res.ok) throw new Error('tts failed');
      const blob = await res.blob();
      if (g !== this.gen || state.speakAborted) return;
      const played = await audioFX.playBlob(blob);
      if (g !== this.gen) return;
      if (!played && !state.speakAborted) this.playBrowser(text, g);
      else this.finishOne(g);
    } catch {
      if (g === this.gen) this.playBrowser(text, g);
    }
  },
};

function splitSentences(text) {
  const sentences = [];
  let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    let isEnd = '。！？!?；;\n'.includes(ch);
    if (ch === '.' && (text[i + 1] === undefined || text[i + 1] === ' ' || text[i + 1] === '\n')) isEnd = true;
    if (!isEnd) continue;
    let j = i + 1;
    while (j < text.length && '。！？!?；;”’"\''.includes(text[j])) j += 1;
    const sentence = text.slice(start, j).trim();
    if (sentence) sentences.push(sentence);
    start = j; i = j - 1;
  }
  return { sentences, rest: text.slice(start) };
}

/* =====================================================================
 * 7. 语音识别
 * ===================================================================== */
async function attachMicMeterSafe() {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    if (state.phase !== 'listening') { stream.getTracks().forEach((t) => t.stop()); return; }
    await audioFX.startMicMeter(stream);
  } catch { /* 忽略：仅有无声频 */ }
}

function startBrowserRecognition() {
  if (!SpeechRecognitionImpl) {
    toast('当前浏览器不支持语音识别，请使用 Chrome / Edge，或到设置里切换服务端识别');
    return;
  }
  const rec = new SpeechRecognitionImpl();
  rec.lang = state.settings.lang;
  rec.interimResults = true;
  rec.continuous = false;
  let finalText = '';
  let failed = false;
  rec.onstart = () => { setPhase('listening'); attachMicMeterSafe(); };
  rec.onresult = (event) => {
    let interim = '';
    for (let i = event.resultIndex; i < event.results.length; i += 1) {
      const t = event.results[i][0].transcript;
      if (event.results[i].isFinal) finalText += t;
      else interim += t;
    }
    const shown = `${finalText}${interim}`.trim();
    if (shown) els.status.textContent = `“${shown}”`;
  };
  rec.onerror = (event) => {
    const messages = {
      'not-allowed': '麦克风权限被拒绝，请在地址栏允许后重试',
      'service-not-allowed': '浏览器阻止了识别服务，可在设置中切换服务端识别',
      'no-speech': '没有听到声音，请再试一次',
      'audio-capture': '没有检测到麦克风设备',
      network: '浏览器识别网络异常，可在设置中切换服务端识别',
    };
    if (event.error !== 'aborted') { failed = true; toast(messages[event.error] || `识别出错：${event.error}`); }
  };
  rec.onend = () => {
    audioFX.stopMicMeter(true);
    state.recognition = null;
    if (state.phase === 'listening') setPhase('idle');
    const text = finalText.trim();
    if (text && !failed) handleUserText(text);
  };
  state.recognition = rec;
  try { rec.start(); } catch { state.recognition = null; toast('无法启动语音识别，请稍后重试'); }
}

function stopBrowserRecognition() {
  if (state.recognition) { try { state.recognition.stop(); } catch {} }
  audioFX.stopMicMeter(true);
}

async function startServerRecording() {
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
    toast('当前浏览器不支持录音，请使用较新的 Chrome / Edge / Safari');
    return;
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    await audioFX.startMicMeter(stream);
    const candidates = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];
    const mimeType = candidates.find((type) => MediaRecorder.isTypeSupported(type)) || '';
    const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
    state.stream = stream; state.recorder = recorder; state.chunks = [];
    recorder.ondataavailable = (e) => { if (e.data?.size > 0) state.chunks.push(e.data); };
    recorder.onstop = () => {
      stream.getTracks().forEach((t) => t.stop());
      audioFX.stopMicMeter(true);
      state.stream = null; state.recorder = null;
      const blob = new Blob(state.chunks, { type: recorder.mimeType || 'audio/webm' });
      state.chunks = [];
      if (blob.size < 1000) { setPhase('idle'); toast('录音太短了，请再试一次'); return; }
      sendAudio(blob);
    };
    recorder.start();
    setPhase('listening');
  } catch (err) {
    audioFX.stopMicMeter(true);
    setPhase('idle');
    toast(err?.name === 'NotAllowedError' ? '麦克风权限被拒绝，请在浏览器中允许' : '无法访问麦克风，请检查设备');
  }
}

function stopServerRecording() {
  if (state.recorder && state.recorder.state !== 'inactive') { try { state.recorder.stop(); } catch {} }
  audioFX.stopMicMeter(true);
}

async function sendAudio(blob) {
  setPhase('thinking');
  els.status.textContent = '正在识别你说的话…';
  try {
    const extByType = { 'audio/webm': 'webm', 'audio/mp4': 'mp4', 'audio/ogg': 'ogg' };
    const baseType = (blob.type || 'audio/webm').split(';')[0];
    const form = new FormData();
    form.append('file', blob, `speech.${extByType[baseType] || 'webm'}`);
    form.append('model', state.config?.sttModel || 'whisper-large-v3-turbo');
    form.append('response_format', 'json');
    if (state.settings.lang.toLowerCase().startsWith('zh')) form.append('language', 'zh');
    const res = await api('/api/stt', { method: 'POST', body: form });
    if (!res.ok) throw new Error(await readError(res));
    const data = await res.json();
    const text = (data.text || '').trim();
    if (!text) { setPhase('idle'); toast('没听清，请再说一次'); return; }
    handleUserText(text);
  } catch (err) {
    setPhase('idle');
    toast(err.message || '语音识别失败');
  }
}

function toggleOrb() {
  if (state.phase === 'thinking') return;
  if (state.phase === 'listening') {
    if (state.settings.sttMode === 'browser') stopBrowserRecognition();
    else stopServerRecording();
    return;
  }
  if (state.phase === 'speaking') {
    if (!state.settings.interrupt) { toast('当前设置为不允许打断朗读，可在设置中开启'); return; }
    state.speakAborted = true; speech.reset(); setPhase('idle'); return;
  }
  speech.reset();
  if (state.settings.sttMode === 'browser') startBrowserRecognition();
  else startServerRecording();
}

/* =====================================================================
 * 8. 消息与对话流
 * ===================================================================== */
function enterChatView() { els.stage.dataset.view = 'chat'; }

function addMessage(role, text = '', pending = false) {
  enterChatView();
  const msg = document.createElement('div');
  msg.className = `msg ${role}${pending ? ' pending' : ''}`;
  if (role === 'assistant') {
    const mark = document.createElement('div');
    mark.className = 'msg-mark'; mark.textContent = 'S';
    msg.appendChild(mark);
  }
  const bubble = document.createElement('div');
  bubble.className = 'msg-bubble';
  bubble.textContent = text;
  msg.appendChild(bubble);
  els.log.appendChild(msg);
  scrollLog();
  return { msg, bubble };
}

function addReasoningCard() {
  const details = document.createElement('details');
  details.className = 'reasoning live';
  const display = state.settings.reasoningDisplay;
  details.open = display === 'collapsible' || display === 'expanded';
  const summary = document.createElement('summary');
  summary.textContent = 'Stellar 的深度思考中…';
  const body = document.createElement('div');
  body.className = 'reasoning-body';
  details.append(summary, body);
  els.log.appendChild(details);
  scrollLog();
  return { details, summary, body };
}

function addSourceChips(results) {
  if (!results?.length) return;
  const wrap = document.createElement('div');
  wrap.className = 'sources';
  results.forEach((r) => {
    const a = document.createElement('a');
    a.className = 'source-chip';
    a.href = r.link || '#';
    a.target = '_blank'; a.rel = 'noopener noreferrer';
    a.textContent = `↗ ${r.title || '参考来源'}`;
    a.title = `${r.title || ''}\n${r.snippet || ''}`;
    wrap.appendChild(a);
  });
  els.log.appendChild(wrap);
  scrollLog();
}

function addMetaLine(text) {
  const meta = document.createElement('div');
  meta.className = 'meta-line'; meta.textContent = text;
  els.log.appendChild(meta);
  scrollLog();
}

function formatRaceMeta(race, routeName) {
  if (!race?.winner || state.settings.infoLevel === 'none' || state.settings.infoLevel === 'minimal') return '';
  const parts = [];
  if (race.winner.ttftMs != null) parts.push(`首字 ${(race.winner.ttftMs / 1000).toFixed(2)}s`);
  const reasons = {
    quality_within_window: race.gapMs != null ? `质量优先（慢 ${race.gapMs}ms ≤ ${race.graceMs}ms）` : '质量优先',
    fast_gap_exceeded: `超 ${race.graceMs}ms 未出首字，速度优先`,
    quality_first: '最快且质量最高',
    quality_unavailable: '高质量线路降级',
    fast_only: '仅此线路可用',
    fallback: '顺序兜底',
  };
  if (reasons[race.reason]) parts.push(reasons[race.reason]);
  if (state.settings.infoLevel === 'debug') {
    const others = (race.candidates || []).filter((c) => c.status !== 'winner' && c.ttftMs != null);
    if (others.length) parts.push(`其他：${others.map((c) => `${c.model} ${(c.ttftMs / 1000).toFixed(2)}s`).join('、')}`);
  }
  return `${routeName} · ${parts.join(' · ')}`;
}

function handleUserText(raw) {
  const text = raw.trim();
  if (!text || state.generating) return;
  state.speakAborted = false;
  speech.reset();
  state.messages.push({ role: 'user', content: text });
  addMessage('user', text);
  askLlm();
}

async function askLlm() {
  setPhase('thinking');
  state.generating = true;
  state.speakAborted = false;
  speech.reset();
  const { bubble } = addMessage('assistant', '', true);

  let full = '';
  let ttsBuffer = '';
  let raceMeta = null;
  let routeName = '';
  let think = null;
  let sourcesShown = false;
  const display = state.settings.reasoningDisplay;

  const ensureThink = () => {
    if (display === 'hidden' || display === 'duration' || think) return;
    think = addReasoningCard();
  };
  const setReasoning = (text) => {
    if (!text || display === 'hidden' || display === 'duration') return;
    ensureThink(); think.body.textContent = text; scrollLog();
  };
  const appendReasoning = (text) => {
    if (!text || display === 'hidden' || display === 'duration') return;
    ensureThink(); think.body.textContent += text; scrollLog();
  };
  const finishThink = () => {
    if (!think) return;
    think.details.classList.remove('live');
    think.details.open = display === 'expanded';
    think.summary.textContent = `Stellar 的思考过程${display === 'expanded' ? '' : '（点击展开）'}`;
  };

  try {
    const s = state.settings;
    const history = state.messages.slice(-s.historyLimit);
    const deepThink = s.deepMode === 'off' ? false : s.deepMode === 'on' ? true : 'auto';
    const lastUser = [...history].reverse().find((m) => m.role === 'user')?.content || '';
    state.deepThink = s.deepMode === 'off' ? false : s.deepMode === 'on' ? true : autoDeepDetect(lastUser);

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
        webSearch: s.webSearch,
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
        let chunk;
        try { chunk = JSON.parse(payload); } catch { continue; }
        if (chunk.voice_route) {
          routeName = chunk.voice_route;
          raceMeta = chunk.voice_race || null;
          els.routeBadge.textContent = `Stellar 在线 · ${routeName}`;
          if (raceMeta?.reason === 'fast_gap_exceeded') toast(`已为你切换到更快的线路 ${routeName}`);
          else if (chunk.voice_fallback) toast(`已自动切换到 ${routeName}`);
          continue;
        }
        if (Array.isArray(chunk.voice_search)) {
          if (!sourcesShown) { addSourceChips(chunk.voice_search); sourcesShown = true; }
          continue;
        }
        if (typeof chunk.voice_reasoning_full === 'string') { setReasoning(chunk.voice_reasoning_full); continue; }
        if (typeof chunk.voice_reasoning === 'string') { appendReasoning(chunk.voice_reasoning); continue; }
        const deltaObj = chunk.choices?.[0]?.delta || {};
        const rawReasoning = deltaObj.reasoning_content || deltaObj.reasoning || '';
        if (rawReasoning) appendReasoning(rawReasoning);
        const delta = deltaObj.content || chunk.choices?.[0]?.message?.content || '';
        if (delta) {
          if (think?.details.classList.contains('live')) finishThink();
          full += delta;
          bubble.textContent = full;
          scrollLog();
          if (s.speakMode === 'stream') {
            ttsBuffer += delta;
            const { sentences, rest } = splitSentences(ttsBuffer);
            if (sentences.length) { sentences.forEach((x) => speech.push(x)); ttsBuffer = rest; }
          }
        }
      }
    }

    bubble.classList.remove('pending');
    finishThink();
    if (!full.trim()) {
      bubble.textContent = '刚刚走神了一小下，再说一次好吗？';
      state.generating = false;
      setPhase('idle');
      return;
    }
    state.messages.push({ role: 'assistant', content: full });
    const meta = formatRaceMeta(raceMeta, routeName);
    if (meta) addMetaLine(meta);
    if (s.speakMode === 'stream') {
      const tail = ttsBuffer.trim();
      if (tail) speech.push(tail);
    } else if (s.speakMode === 'full' || (s.speakMode === 'full-deep' && state.deepThink)) {
      speech.push(full);
    }
    state.generating = false;
    if (!speech.playing && speech.queue.length === 0 && state.phase === 'speaking') setPhase('idle');
    scheduleSaveHistory();
  } catch (err) {
    finishThink();
    bubble.closest('.msg')?.remove();
    addMessage('error', err.message || '请求失败，请稍后重试');
    toast(err.message || '请求失败，请稍后重试');
    state.generating = false;
    setPhase('idle');
  }
}

/* =====================================================================
 * 9. 历史对话
 * ===================================================================== */
function scheduleSaveHistory() {
  clearTimeout(state.saveTimer);
  state.saveTimer = setTimeout(saveHistoryNow, 350);
}

async function saveHistoryNow() {
  if (state.messages.length < 2) return;
  try {
    const payload = { messages: state.messages.slice(-120) };
    if (state.conversationId) payload.id = state.conversationId;
    const res = await api('/api/history', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload),
    });
    if (res.ok) {
      const data = await res.json();
      state.conversationId = data.conversation?.id || state.conversationId;
    }
  } catch { /* 不阻塞对话 */ }
}

function clearConversation({ silent = false } = {}) {
  state.speakAborted = true; speech.reset();
  state.messages = []; state.conversationId = null;
  els.log.innerHTML = '';
  els.stage.dataset.view = 'home';
  setPhase('idle');
  if (!silent) toast('已开启一段新的星轨对话');
}

async function loadHistoryList() {
  els.historyList.innerHTML = '<div class="empty-hint">正在读取…</div>';
  try {
    const res = await api('/api/history');
    if (!res.ok) throw new Error();
    const data = await res.json();
    const items = data.conversations || [];
    if (!items.length) {
      els.historyList.innerHTML = '<div class="empty-hint">还没有保存的对话，聊几句就会留在这里。</div>';
      return;
    }
    els.historyList.innerHTML = '';
    items.forEach((c) => {
      const row = document.createElement('div');
      row.className = 'history-item';
      const info = document.createElement('div');
      info.className = 'history-info';
      const title = document.createElement('div');
      title.className = 'history-title'; title.textContent = c.title || '无题对话';
      const preview = document.createElement('div');
      preview.className = 'history-preview'; preview.textContent = c.preview || '';
      info.append(title, preview);
      const meta = document.createElement('div');
      meta.className = 'history-meta';
      meta.textContent = new Date(c.updatedAt).toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' }) + ` · ${c.messageCount}条`;
      const del = document.createElement('button');
      del.className = 'history-del'; del.textContent = '✕'; del.title = '删除';
      del.addEventListener('click', async (e) => {
        e.stopPropagation();
        if (!confirm('删除这段对话？')) return;
        const r = await api(`/api/history/${encodeURIComponent(c.id)}`, { method: 'DELETE' });
        if (r.ok) loadHistoryList();
      });
      row.append(info, meta, del);
      row.addEventListener('click', () => openConversation(c.id));
      els.historyList.appendChild(row);
    });
  } catch {
    els.historyList.innerHTML = '<div class="empty-hint">历史读取失败，请稍后再试。</div>';
  }
}

async function openConversation(id) {
  try {
    const res = await api(`/api/history/${encodeURIComponent(id)}`);
    if (!res.ok) throw new Error();
    const { conversation } = await res.json();
    state.speakAborted = true; speech.reset();
    state.conversationId = conversation.id;
    state.messages = (conversation.messages || []).map(({ role, content }) => ({ role, content }));
    els.log.innerHTML = '';
    enterChatView();
    state.messages.forEach((m) => addMessage(m.role, m.content));
    setPhase('idle');
    closeDrawer();
    toast('已载入历史对话');
  } catch {
    toast('无法载入这段对话');
  }
}

/* =====================================================================
 * 10. 抽屉、联网检索浮层
 * ===================================================================== */
function openDrawer(tab = 'settings') {
  els.drawer.classList.add('open');
  els.drawerBackdrop.classList.add('open');
  els.drawer.setAttribute('aria-hidden', 'false');
  switchTab(tab);
}
function closeDrawer() {
  els.drawer.classList.remove('open');
  els.drawerBackdrop.classList.remove('open');
  els.drawer.setAttribute('aria-hidden', 'true');
}
function switchTab(tab) {
  const names = { settings: '设置', history: '历史对话', clone: '声音克隆', robot: '实体机器人' };
  els.drawerTitle.textContent = names[tab] || '设置';
  els.drawerTabs.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  document.querySelectorAll('.tab-panel').forEach((p) => p.classList.toggle('active', p.dataset.panel === tab));
  if (tab === 'history') loadHistoryList();
  if (tab === 'robot') loadRobotInfo();
  if (tab === 'clone') loadCloneStatus();
}

function openSearch() {
  els.searchModal.classList.add('open');
  els.searchBackdrop.classList.add('open');
  els.searchModal.setAttribute('aria-hidden', 'false');
  setTimeout(() => els.searchInput.focus(), 120);
}
function closeSearch() {
  els.searchModal.classList.remove('open');
  els.searchBackdrop.classList.remove('open');
  els.searchModal.setAttribute('aria-hidden', 'true');
}

function renderSearchResults(query, results) {
  els.searchResults.innerHTML = '';
  if (!results.length) {
    els.searchResults.innerHTML = '<div class="empty-hint">暂时没有检索到结果，换个说法试试。</div>';
    return;
  }
  const ask = document.createElement('button');
  ask.className = 'search-ask';
  ask.textContent = `◈ 让 Stellar 结合检索结果聊聊「${query}」`;
  ask.addEventListener('click', () => {
    closeSearch();
    state.settings.webSearch = true;
    saveSettings();
    handleUserText(query);
  });
  els.searchResults.appendChild(ask);
  results.forEach((r) => {
    const a = document.createElement('a');
    a.className = 'search-item'; a.href = r.link; a.target = '_blank'; a.rel = 'noopener noreferrer';
    const title = document.createElement('div'); title.className = 'search-item-title'; title.textContent = r.title;
    const snip = document.createElement('div'); snip.className = 'search-item-snip'; snip.textContent = r.snippet || '';
    let host = '';
    try { host = new URL(r.link).host; } catch {}
    const h = document.createElement('div'); h.className = 'search-item-host'; h.textContent = host;
    a.append(title, snip, h);
    els.searchResults.appendChild(a);
  });
}

async function runManualSearch(query) {
  if (!query.trim()) return;
  els.searchResults.innerHTML = '<div class="empty-hint">正在检索…</div>';
  try {
    const res = await api('/api/search', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: query.trim(), limit: 6 }),
    });
    if (!res.ok) throw new Error();
    const data = await res.json();
    renderSearchResults(data.query, data.results || []);
  } catch {
    els.searchResults.innerHTML = '<div class="empty-hint">检索暂时不可用，请稍后再试。</div>';
  }
}

/* =====================================================================
 * 11. 声音克隆录音室：MediaRecorder / 文件上传 → WAV → F5-TTS
 * ===================================================================== */
const cloneUI = {
  refWavBlob: null,
  refWavBase64: '',
  refDuration: 0,
  recorder: null,
  chunks: [],
  timer: null,
  startedAt: 0,
};

function arrayBufferToBase64(buf) {
  const bytes = new Uint8Array(buf);
  const chunk = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

async function decodeToMonoWav(arrayBuffer) {
  const AC = window.AudioContext || window.webkitAudioContext;
  const ctx = new AC();
  const decoded = await ctx.decodeAudioData(arrayBuffer.slice(0));
  await ctx.close().catch(() => {});
  const sr = decoded.sampleRate;
  const len = decoded.length;
  const mono = new Float32Array(len);
  for (let ch = 0; ch < decoded.numberOfChannels; ch++) {
    const data = decoded.getChannelData(ch);
    for (let i = 0; i < len; i++) mono[i] += data[i] / decoded.numberOfChannels;
  }
  // 写标准 16-bit PCM WAV
  const buf = new ArrayBuffer(44 + len * 2);
  const view = new DataView(buf);
  const writeStr = (off, s) => { for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i)); };
  writeStr(0, 'RIFF'); view.setUint32(4, 36 + len * 2, true); writeStr(8, 'WAVE');
  writeStr(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, sr, true); view.setUint32(28, sr * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  writeStr(36, 'data'); view.setUint32(40, len * 2, true);
  let off = 44;
  for (let i = 0; i < len; i++) {
    const v = Math.max(-1, Math.min(1, mono[i]));
    view.setInt16(off, v < 0 ? v * 0x8000 : v * 0x7fff, true);
    off += 2;
  }
  return { blob: new Blob([buf], { type: 'audio/wav' }), duration: len / sr };
}

async function acceptReferenceAudio(arrayBuffer) {
  try {
    els.refInfo.textContent = '正在处理录音…';
    const { blob, duration } = await decodeToMonoWav(arrayBuffer);
    cloneUI.refWavBlob = blob;
    cloneUI.refDuration = duration;
    cloneUI.refWavBase64 = arrayBufferToBase64(await blob.arrayBuffer());
    els.playRefBtn.disabled = false;
    els.refInfo.textContent = `已就绪 · 时长 ${duration.toFixed(1)} 秒 · 标准 WAV${duration < 8 ? '（稍短，建议 10 秒以上效果更好）' : ''}`;
    if (!els.cloneRefText.value.trim()) els.cloneRefText.value = RECOMMENDED_SCRIPT;
  } catch {
    els.refInfo.textContent = '这段音频无法解码，请换 WAV / MP3 文件，或直接用页面上的麦克风录音。';
  }
}

function toggleCloneRecording() {
  if (cloneUI.recorder && cloneUI.recorder.state !== 'inactive') {
    cloneUI.recorder.stop();
    return;
  }
  if (!navigator.mediaDevices?.getUserMedia) { toast('当前浏览器不支持录音，请用上传音频文件'); return; }
  navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } }).then((stream) => {
    const rec = new MediaRecorder(stream);
    cloneUI.recorder = rec;
    cloneUI.chunks = [];
    cloneUI.startedAt = Date.now();
    rec.ondataavailable = (e) => { if (e.data?.size) cloneUI.chunks.push(e.data); };
    rec.onstop = async () => {
      stream.getTracks().forEach((t) => t.stop());
      clearInterval(cloneUI.timer);
      els.recToggleBtn.classList.remove('recording');
      els.recToggleLabel.textContent = '重新录音';
      const blob = new Blob(cloneUI.chunks, { type: rec.mimeType || 'audio/webm' });
      await acceptReferenceAudio(await blob.arrayBuffer());
    };
    rec.start();
    els.recToggleBtn.classList.add('recording');
    els.recToggleLabel.textContent = '录音中…点击停止';
    cloneUI.timer = setInterval(() => {
      els.recTime.textContent = `${((Date.now() - cloneUI.startedAt) / 1000).toFixed(1)}s`;
    }, 100);
  }).catch(() => toast('麦克风权限被拒绝，请在浏览器地址栏允许'));
}

async function loadCloneStatus() {
  try {
    const res = await api('/api/clone/status');
    const s = await res.json();
    if (s.ready) {
      els.cloneStatusBox.className = 'clone-status ready';
      els.cloneStatusBox.textContent = s.running ? '● 克隆模型已就绪 · 正在生成中…' : '● 克隆引擎已就绪 · F5-TTS 本地离线音色学习';
    } else {
      els.cloneStatusBox.className = 'clone-status';
      els.cloneStatusBox.textContent = `模型准备中 · 主模型 ${s.modelPercent}% · 声码器 ${s.vocoderPercent}%`;
    }
    els.cloneSamples.innerHTML = '';
    if (!s.samples?.length) {
      els.cloneSamples.innerHTML = '<div class="empty-hint" style="padding:12px 0">还没有克隆样本</div>';
    } else {
      s.samples.forEach((item, idx) => {
        const box = document.createElement('div');
        box.className = 'sample-item';
        const label = document.createElement('div');
        label.textContent = idx === 0 && !s.running ? `最新样本 · ${new Date(item.mtime).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}` : `样本 · ${new Date(item.mtime).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}`;
        const audio = document.createElement('audio');
        audio.controls = true; audio.preload = 'none';
        audio.src = item.url + (state.accessCode ? `?code=${encodeURIComponent(state.accessCode)}` : '');
        box.append(label, audio);
        els.cloneSamples.appendChild(box);
      });
    }
  } catch {
    els.cloneStatusBox.textContent = '暂时无法读取克隆引擎状态';
  }
}

async function runClone() {
  if (!cloneUI.refWavBase64) { toast('请先录音或上传一段参考声音'); return; }
  const refText = els.cloneRefText.value.trim();
  const text = els.cloneGenText.value.trim();
  if (!refText) { toast('请填写参考录音的原文，或点「一键填入推荐朗读稿」'); return; }
  if (!text) { toast('请输入想让克隆声音念的句子'); return; }

  els.runCloneBtn.disabled = true;
  els.cloneResult.textContent = '正在学习你的音色并合成，首次约 1–3 分钟，请稍等片刻（可以先去聊天）…';
  try {
    const res = await api('/api/clone', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        refWavBase64: cloneUI.refWavBase64,
        refText, text,
        speed: Number(els.cloneSpeed.value),
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || '克隆失败');
    els.cloneResult.innerHTML = '';
    const info = document.createElement('div');
    info.textContent = `已生成（用时 ${data.seconds || ''} 秒）：「${data.text}」`;
    const audio = document.createElement('audio');
    audio.controls = true; audio.autoplay = true;
    audio.src = data.url + (state.accessCode ? `?code=${encodeURIComponent(state.accessCode)}` : '');
    els.cloneResult.append(info, audio);
    audio.play().catch(() => {});
    loadCloneStatus();
  } catch (err) {
    els.cloneResult.textContent = err.message || '克隆失败，请重试';
  } finally {
    els.runCloneBtn.disabled = false;
  }
}

/* =====================================================================
 * 12. ESP32 实体相伴
 * ===================================================================== */
async function loadRobotInfo() {
  try {
    const res = await fetch('/api/robot/info');
    const info = await res.json();
    const base = info.serverBase || location.origin;
    els.robotBase.textContent = base;
    els.robotTurn.textContent = `POST ${info.turnUrl}`;
    els.robotAccess.textContent = `访问保护：${info.accessCodeRequired ? '已启用（config.h 需填访问码）' : '未启用'}`;
    els.configSnippet.textContent = `#define SERVER_URL "${base}"`;
    els.actionChips.innerHTML = '';
    (info.actions || []).forEach((a) => {
      const span = document.createElement('span');
      span.className = 'action-chip';
      span.textContent = `${a.label} · ${a.name}`;
      els.actionChips.appendChild(span);
    });
  } catch {
    els.robotResult.textContent = '暂时无法读取设备配对信息。';
  }
}

function playRobotAudio(audioUrl, accessCode) {
  const sep = audioUrl.includes('?') ? '&' : '?';
  const src = accessCode ? `${audioUrl}${sep}code=${encodeURIComponent(accessCode)}` : audioUrl;
  const audio = new Audio(src);
  audio.volume = state.settings.volume;
  audio.play().catch(() => {});
}

/* =====================================================================
 * 13. 设置读写
 * ===================================================================== */
function populateVoices() {
  const voices = window.speechSynthesis?.getVoices?.() || [];
  const prefix = state.settings.lang.split('-')[0].toLowerCase();
  const sorted = [...voices].sort((a, b) =>
    (a.lang.toLowerCase().startsWith(prefix) ? 0 : 1) - (b.lang.toLowerCase().startsWith(prefix) ? 0 : 1) || a.name.localeCompare(b.name));
  const current = state.settings.voiceURI;
  els.voiceSelect.innerHTML = '<option value="">自动匹配</option>';
  sorted.forEach((v) => {
    const opt = document.createElement('option');
    opt.value = v.voiceURI; opt.textContent = `${v.name} (${v.lang})`;
    els.voiceSelect.appendChild(opt);
  });
  els.voiceSelect.value = sorted.some((v) => v.voiceURI === current) ? current : '';
}

function applySettingsUi() {
  const s = state.settings;
  const setVal = (el, v) => { if (el && [...el.options].some((o) => o.value === String(v))) el.value = String(v); };
  setVal(els.setPersona, s.persona);
  setVal(els.setTone, s.tone);
  setVal(els.setReplyLength, s.replyLength);
  setVal(els.setGreeting, s.greeting);
  setVal(els.setVoicePref, s.voicePref);
  setVal(els.setDeepMode, s.deepMode);
  setVal(els.setReasoning, s.reasoningDisplay);
  setVal(els.setSttMode, s.sttMode);
  setVal(els.setLang, s.lang);
  setVal(els.setSpeakMode, s.speakMode);
  setVal(els.setInfoLevel, s.infoLevel);

  els.rateRange.value = String(s.rate); els.rateValue.textContent = Number(s.rate).toFixed(2);
  els.pitchRange.value = String(s.pitch); els.pitchValue.textContent = Number(s.pitch).toFixed(2);
  els.setVolume.value = String(s.volume); els.volumeValue.textContent = Number(s.volume).toFixed(2);
  els.setGrace.value = String(s.raceGraceMs); els.graceValue.textContent = `${s.raceGraceMs}ms`;
  els.setTimeoutRange.value = String(Math.round(s.routeTimeoutMs / 1000)); els.timeoutValue.textContent = `${Math.round(s.routeTimeoutMs / 1000)}s`;
  els.setTemperature.value = String(s.temperature); els.tempValue.textContent = Number(s.temperature).toFixed(2);
  els.setMaxTokens.value = String(s.maxTokens); els.maxTokensValue.textContent = String(s.maxTokens);
  els.setHistory.value = String(s.historyLimit); els.historyValue.textContent = String(s.historyLimit);
  els.setInterrupt.checked = Boolean(s.interrupt);
  els.setWebSearch.checked = Boolean(s.webSearch);
  els.voiceSelect.value = s.voiceURI || '';
  els.accessCode.value = state.accessCode;
  if (audioFX.gain) audioFX.gain.gain.value = s.volume;

  const male = /yunxi|yunyang|male/.test(s.voicePref);
  els.genderToggle.textContent = male ? '男声' : '女声';
  els.deepChip.classList.toggle('active', s.deepMode === 'on');
  els.searchChip.classList.toggle('active', Boolean(s.webSearch));
  els.routeBadge.hidden = s.infoLevel === 'none';
  updateDockFoot();
  setPhase(state.phase);
}

function saveSettings(message) {
  localStorage.setItem('voiceSettings', JSON.stringify(state.settings));
  applySettingsUi();
  if (message) toast(message);
}

function readSettingsControls(silent = false) {
  const s = state.settings;
  s.persona = els.setPersona.value;
  s.tone = els.setTone.value;
  s.replyLength = els.setReplyLength.value;
  s.greeting = els.setGreeting.value;
  s.voicePref = els.setVoicePref.value;
  s.rate = Number(els.rateRange.value);
  s.pitch = Number(els.pitchRange.value);
  s.volume = Number(els.setVolume.value);
  s.deepMode = els.setDeepMode.value;
  s.reasoningDisplay = els.setReasoning.value;
  s.raceGraceMs = Number(els.setGrace.value);
  s.routeTimeoutMs = Number(els.setTimeoutRange.value) * 1000;
  s.temperature = Number(els.setTemperature.value);
  s.maxTokens = Number(els.setMaxTokens.value);
  s.sttMode = els.setSttMode.value;
  s.lang = els.setLang.value;
  s.speakMode = els.setSpeakMode.value;
  s.interrupt = els.setInterrupt.checked;
  s.historyLimit = Number(els.setHistory.value);
  s.webSearch = els.setWebSearch.checked;
  s.infoLevel = els.setInfoLevel.value;
  saveSettings(silent ? '' : '设置已保存并立即生效');
}

function toggleGender() {
  const s = state.settings;
  const male = /yunxi|yunyang|male/.test(s.voicePref);
  s.voicePref = male ? 'kokoro-xiaoxiao' : 'kokoro-yunxi';
  saveSettings(male ? '已切换为女声 · 晓晓' : '已切换为男声 · 云希');
  state.speakAborted = false;
  speech.reset();
  speech.push(male ? '我是 Stellar，换回温柔的女声陪你啦。今天过得怎么样？' : '我是 Stellar，男声频道上线。有什么想聊的，尽管说。');
}

/* =====================================================================
 * 14. 初始化
 * ===================================================================== */
async function init() {
  starFX.init();
  initCursorAndMagnetics();
  requestAnimationFrame(masterLoop);

  try {
    const res = await fetch('/api/config');
    state.config = await res.json();
  } catch {
    state.config = { routes: [], race: { lanes: [], fallbacks: [], graceMs: 800 }, defaults: {} };
    toast('无法读取服务配置');
  }

  const saved = (() => { try { return JSON.parse(localStorage.getItem('voiceSettings') || '{}') || {}; } catch { return {}; } })();
  if (saved.persona === 'charm') saved.persona = 'stellar';
  state.settings = { ...DEFAULTS, ...(state.config.defaults || {}), ...saved };
  if (state.settings.persona === 'charm') state.settings.persona = 'stellar';

  els.setVoicePref.innerHTML = '';
  (state.config.ttsVoices || []).forEach((v) => {
    const opt = document.createElement('option');
    opt.value = v.key; opt.textContent = v.label;
    els.setVoicePref.appendChild(opt);
  });
  if (state.settings.voicePref !== 'browser' && !(state.config.ttsVoices || []).some((v) => v.key === state.settings.voicePref)) {
    state.settings.voicePref = 'kokoro-xiaoxiao';
  }

  els.setPersona.innerHTML = '';
  (state.config.personas || [{ key: 'stellar', name: 'Stellar · 温柔幽默' }]).forEach((p) => {
    const opt = document.createElement('option');
    opt.value = p.key; opt.textContent = p.name; opt.title = p.prompt || '';
    els.setPersona.appendChild(opt);
  });

  const race = state.config.race || {};
  const routes = state.config.routes || [];
  els.routeBadge.textContent = race.lanes?.length >= 2
    ? `并发竞速 ${race.lanes.length} 路 · 质量窗口 ${race.graceMs}ms`
    : routes.length ? `线路 · ${routes[0].name}` : '尚未连接模型线路';
  els.routeBadge.title = [
    ...(race.lanes || []).map((r, i) => `竞速 ${i + 1}（T${r.tier}）：${r.name} · ${r.model}`),
    ...(race.fallbacks || []).map((r, i) => `兜底 ${i + 1}（T${r.tier}）：${r.name} · ${r.model}`),
  ].join('\n');
  els.routeList.innerHTML = [
    ...(race.lanes || []).map((r) => `竞速 T${r.tier} · ${r.name} (${r.model})`),
    ...(race.fallbacks || []).map((r) => `兜底 T${r.tier} · ${r.name} (${r.model})`),
  ].join('<br>');

  if (!state.config.deep?.available) {
    state.settings.deepMode = 'off';
    els.setDeepMode.querySelector('option[value="auto"]')?.remove();
    els.setDeepMode.querySelector('option[value="on"]')?.remove();
  }
  if (!state.config.serverStt) {
    const opt = els.setSttMode.querySelector('option[value="server"]');
    if (opt) { opt.disabled = true; opt.textContent = '服务端语音识别（未配置）'; }
    if (state.settings.sttMode === 'server') state.settings.sttMode = 'browser';
  }

  if ('speechSynthesis' in window) {
    populateVoices();
    window.speechSynthesis.onvoiceschanged = populateVoices;
  }

  // 克隆默认文案展示
  els.cloneScriptPreview.textContent = `推荐朗读稿（约 20 秒）：「${RECOMMENDED_SCRIPT}」`;
  els.cloneSpeedValue.textContent = '1.00';

  applySettingsUi();
  setPhase('idle');

  // 主交互
  els.orb.addEventListener('click', toggleOrb);
  els.miniOrb.addEventListener('click', toggleOrb);
  els.textForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const text = els.textInput.value.trim();
    if (!text) return;
    els.textInput.value = '';
    if (text.startsWith('/search ')) {
      openSearch();
      els.searchInput.value = text.slice(8).trim();
      runManualSearch(els.searchInput.value);
      return;
    }
    handleUserText(text);
  });
  els.newChatBtn.addEventListener('click', () => clearConversation());
  els.deepChip.addEventListener('click', () => {
    if (!state.config.deep?.available) { toast('当前线路未启用深度思考'); return; }
    const next = state.settings.deepMode === 'on' ? 'auto' : 'on';
    state.settings.deepMode = next;
    saveSettings(next === 'on' ? '深度思考：始终开启' : '深度思考：自动识别复杂问题');
  });
  els.searchChip.addEventListener('click', () => {
    state.settings.webSearch = !state.settings.webSearch;
    saveSettings(state.settings.webSearch ? '联网查证已开启' : '联网查证已关闭');
  });
  els.genderToggle.addEventListener('click', toggleGender);
  els.genderTogglePanel.addEventListener('click', toggleGender);

  // 抽屉
  els.historyBtn.addEventListener('click', () => openDrawer('history'));
  els.settingsBtn.addEventListener('click', () => openDrawer('settings'));
  els.drawerClose.addEventListener('click', closeDrawer);
  els.drawerBackdrop.addEventListener('click', closeDrawer);
  els.drawerTabs.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-tab]');
    if (btn) switchTab(btn.dataset.tab);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { closeDrawer(); closeSearch(); }
  });
  els.historyNew.addEventListener('click', () => { clearConversation(); closeDrawer(); });
  els.historyRefresh.addEventListener('click', loadHistoryList);

  // 检索浮层
  els.searchBtn.addEventListener('click', openSearch);
  els.searchClose.addEventListener('click', closeSearch);
  els.searchBackdrop.addEventListener('click', closeSearch);
  els.searchForm.addEventListener('submit', (e) => { e.preventDefault(); runManualSearch(els.searchInput.value); });

  // 设置控件
  const controls = [
    els.setPersona, els.setTone, els.setReplyLength, els.setGreeting, els.setVoicePref,
    els.rateRange, els.pitchRange, els.setVolume, els.setDeepMode, els.setReasoning,
    els.setGrace, els.setTimeoutRange, els.setTemperature, els.setMaxTokens,
    els.setSttMode, els.setLang, els.setSpeakMode, els.setInterrupt,
    els.setHistory, els.setWebSearch, els.setInfoLevel,
  ];
  controls.forEach((el) => {
    el.addEventListener('change', () => readSettingsControls(false));
    if (el.type === 'range') el.addEventListener('input', () => readSettingsControls(true));
  });
  els.voiceSelect.addEventListener('change', () => {
    state.settings.voiceURI = els.voiceSelect.value;
    if (state.settings.voiceURI) state.settings.voicePref = 'browser';
    saveSettings(state.settings.voiceURI ? '已指定系统音色' : '已恢复自动匹配音色');
  });
  els.tryVoice.addEventListener('click', () => {
    state.speakAborted = false; speech.reset();
    speech.push('嗨，我是 Stellar。今天也辛苦你啦——想聊点开心的，还是吐吐槽都行。');
  });
  els.saveCode.addEventListener('click', () => {
    state.accessCode = els.accessCode.value.trim();
    sessionStorage.setItem('accessCode', state.accessCode);
    toast(state.accessCode ? '访问码已保存' : '已清除访问码');
  });
  els.resetSettings.addEventListener('click', () => {
    state.settings = { ...DEFAULTS, ...(state.config.defaults || {}) };
    localStorage.removeItem('voiceSettings');
    saveSettings('已恢复 Stellar 默认参数');
  });

  // 声音克隆
  els.recToggleBtn.addEventListener('click', toggleCloneRecording);
  els.fillScriptBtn.addEventListener('click', () => {
    els.cloneRefText.value = RECOMMENDED_SCRIPT;
    toast('已填入推荐朗读稿，录音照着读这段即可');
  });
  els.cloneFile.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (file) await acceptReferenceAudio(await file.arrayBuffer());
    e.target.value = '';
  });
  els.playRefBtn.addEventListener('click', () => {
    if (!cloneUI.refWavBlob) return;
    const url = URL.createObjectURL(cloneUI.refWavBlob);
    const a = new Audio(url);
    a.onended = () => URL.revokeObjectURL(url);
    a.play().catch(() => {});
  });
  els.cloneSpeed.addEventListener('input', () => { els.cloneSpeedValue.textContent = Number(els.cloneSpeed.value).toFixed(2); });
  els.runCloneBtn.addEventListener('click', runClone);

  // 实体机器人
  els.copySnippet.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(els.configSnippet.textContent.replace(/^#define SERVER_URL /, ''));
      toast('已复制服务器地址');
    } catch { toast('复制失败，请手动选中复制'); }
  });
  els.robotTestBtn.addEventListener('click', async () => {
    const text = els.robotTestText.value.trim() || '你好，挥个手～';
    els.robotResult.textContent = '正在生成机器人回合…';
    try {
      const res = await api('/api/robot/turn', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text, settings: { ...state.settings, webSearch: true } }),
      });
      if (!res.ok) throw new Error(await readError(res));
      const data = await res.json();
      els.robotResult.innerHTML = '';
      const line1 = document.createElement('div');
      line1.textContent = `动作 · ${data.action?.label || 'idle'}（${data.action?.name || 'idle'}），灯效 ${data.action?.led || 'breath'}`;
      const line2 = document.createElement('div');
      line2.style.marginTop = '6px';
      line2.textContent = `回复 · ${data.reply}`;
      els.robotResult.append(line1, line2);
      if (data.audioUrl) playRobotAudio(data.audioUrl, state.accessCode);
    } catch (err) {
      els.robotResult.textContent = `预演失败：${err.message}`;
    }
  });

  const hashTab = location.hash.replace('#', '');
  if (['settings', 'history', 'clone', 'robot'].includes(hashTab)) openDrawer(hashTab);
}

window.addEventListener('beforeunload', () => {
  if ('speechSynthesis' in window) window.speechSynthesis.cancel();
});

init();

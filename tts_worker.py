"""Kokoro-82M 开源中文语音合成常驻进程（Apache 2.0，本地离线，CPU 可跑）。
通过 stdin 逐行读取 JSON {"text":..., "voice":..., "speed":...}，
向 stdout 逐行输出 JSON {"ok":true,"wav":"<base64>","engine":"kokoro-82m",...}。
"""
import base64
import io
import json
import os
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
MODELS = os.path.join(HERE, "models")

# Windows 上 espeakng_loader 自带数据路径需要显式指定
try:
    import espeakng_loader
    pkg = os.path.dirname(espeakng_loader.__file__)
    os.environ.setdefault("ESPEAK_DATA_PATH", os.path.join(pkg, "espeak-ng-data"))
except Exception:
    pass

import numpy as np
import soundfile as sf
from kokoro_onnx import Kokoro
from misaki.zh import ZHG2P

MODEL_PATH = os.path.join(MODELS, "kokoro-v1.0.onnx")
VOICES_NPZ = os.path.join(MODELS, "voices.npz")
if not os.path.exists(VOICES_NPZ):
    VOICES_NPZ = os.path.join(MODELS, "voice_zf_xiaoxiao.bin")

k = Kokoro(MODEL_PATH, VOICES_NPZ)
g2p = ZHG2P()

# 每个音色原始文件是 130560 个 float32 = (510, 1, 256)，对应 Kokoro style 输入
STYLE_CACHE = {}


def load_style(voice):
    if voice not in STYLE_CACHE:
        path = os.path.join(MODELS, f"voice_{voice}.bin")
        if not os.path.exists(path):
            raise FileNotFoundError(f"voice {voice} not found")
        STYLE_CACHE[voice] = np.fromfile(path, dtype=np.float32).reshape(510, 1, 256)
    return STYLE_CACHE[voice]


vocab = k.tokenizer.vocab


def phonemize(text):
    raw = g2p(text)
    return "".join(filter(lambda p: p in vocab, raw)).strip()


for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    t0 = time.time()
    req = {}
    try:
        req = json.loads(line)
        text = str(req.get("text") or "").strip()[:220]
        voice = str(req.get("voice") or "zf_xiaoxiao")
        speed = float(req.get("speed") or 1.0)
        speed = max(0.6, min(1.8, speed))
        if not text:
            raise ValueError("empty text")
        ph = phonemize(text)
        if not ph:
            raise ValueError("no phonemes")
        audio, sr = k.create(ph, voice=load_style(voice), speed=speed, lang="zh", is_phonemes=True)
        buf = io.BytesIO()
        sf.write(buf, audio, sr, format="WAV", subtype="PCM_16")
        out = {
            "id": req.get("id"),
            "ok": True,
            "wav": base64.b64encode(buf.getvalue()).decode("ascii"),
            "engine": "kokoro-82m",
            "voice": voice,
            "sampleRate": sr,
            "ms": int((time.time() - t0) * 1000),
        }
    except Exception as err:
        out = {"id": req.get("id"), "ok": False, "error": str(err)}
    sys.stdout.write(json.dumps(out, ensure_ascii=False) + "\n")
    sys.stdout.flush()

"""F5-TTS 常驻声音克隆进程：模型只加载一次，逐行 JSON 接收克隆任务。
输入: {"id":..., "ref":..., "ref_text":..., "text":..., "speed":1.0, "nfe_step":16, "out":...}
输出: {"id":..., "ok":true, "out":..., "sampleRate":24000, "ms":...}
"""
import json
import os
import sys
import time

os.environ.setdefault("HF_HUB_OFFLINE", "1")
os.environ.setdefault("TRANSFORMERS_OFFLINE", "1")

HERE = os.path.dirname(os.path.abspath(__file__))
MODELS = os.path.join(HERE, "models", "f5-tts")

import numpy as np
import soundfile as sf
import torch
import torchaudio


def _sf_load(path, *args, **kwargs):
    data, sr = sf.read(path, dtype="float32", always_2d=True)
    return torch.from_numpy(data.T.copy()), sr


def _sf_save(path, wav, sr, *args, **kwargs):
    arr = wav.detach().cpu().numpy()
    if arr.ndim == 2:
        arr = arr.T
    sf.write(path, arr, sr)


torchaudio.load = _sf_load
torchaudio.save = _sf_save

from f5_tts.api import F5TTS  # noqa: E402

torch.set_num_threads(int(os.environ.get("F5_THREADS", str(os.cpu_count() or 8))))

sys.stderr.write("[clone_worker] loading model...\n")
sys.stderr.flush()

tts = F5TTS(
    model="F5TTS_Base",
    ckpt_file=os.path.join(MODELS, "F5TTS_Base", "model_1200000.safetensors"),
    vocab_file=os.path.join(MODELS, "F5TTS_Base", "vocab.txt"),
    vocoder_local_path=os.path.join(MODELS, "vocos"),
    device="cpu",
)

sys.stdout.write(json.dumps({"ready": True}) + "\n")
sys.stdout.flush()
sys.stderr.write("[clone_worker] model ready\n")
sys.stderr.flush()


def log_progress(msg):
    # 过滤掉进度条，只保留关键日志到 stderr
    text = str(msg)
    if "it/s" in text or "s/it" in text:
        return
    sys.stderr.write(text + "\n")
    sys.stderr.flush()


for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    t0 = time.time()
    req = {}
    try:
        req = json.loads(line)
        speed = float(req.get("speed") or 1.0)
        speed = max(0.7, min(1.4, speed))
        nfe = int(req.get("nfe_step") or 16)
        nfe = max(8, min(32, nfe))
        out_path = req["out"]
        wav, sr, _ = tts.infer(
            ref_file=req["ref"],
            ref_text=req.get("ref_text", ""),
            gen_text=req["text"],
            speed=speed,
            nfe_step=nfe,
            remove_silence=True,
            show_info=log_progress,
        )
        sf.write(out_path, wav, sr)
        out = {
            "id": req.get("id"),
            "ok": True,
            "out": out_path,
            "sampleRate": sr,
            "duration": round(len(wav) / sr, 2),
            "ms": int((time.time() - t0) * 1000),
        }
    except Exception as err:
        out = {"id": req.get("id"), "ok": False, "error": str(err)[:400]}
    sys.stdout.write(json.dumps(out, ensure_ascii=False) + "\n")
    sys.stdout.flush()

"""F5-TTS 零样本声音克隆（开源 MIT，CPU 离线可跑）。
用法：
  python clone_voice.py --ref 你的录音.wav --ref-text "录音里读的原话" \
      --text "想让克隆声音念的句子" --out cloned.wav
"""
import argparse
import os
import numpy as np
import soundfile as sf
import torch
import torchaudio

# 本机 torchcodec DLL 路径异常时 torchaudio.load 会失败；用 soundfile 读写替代，避开 ffmpeg/torchcodec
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
torch.set_num_threads(int(os.environ.get("F5_THREADS", str(os.cpu_count() or 8))))

from f5_tts.api import F5TTS  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
MODELS = os.path.join(HERE, "models", "f5-tts")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--ref", required=True, help="15-30 秒干净人声参考音频")
    ap.add_argument("--ref-text", default="", help="参考音频里读的原文（提供可跳过 ASR，更快更稳）")
    ap.add_argument("--text", required=True, help="要合成的文字")
    ap.add_argument("--out", default="cloned.wav")
    ap.add_argument("--speed", type=float, default=1.0)
    ap.add_argument("--nfe", type=int, default=16, help="扩散步数，16 比 32 快一倍且音色依然自然")
    args = ap.parse_args()

    ckpt = os.path.join(MODELS, "F5TTS_Base", "model_1200000.safetensors")
    vocab = os.path.join(MODELS, "F5TTS_Base", "vocab.txt")
    vocoder = os.path.join(MODELS, "vocos")
    required = [
        ckpt,
        vocab,
        os.path.join(vocoder, "config.yaml"),
        os.path.join(vocoder, "pytorch_model.bin"),
    ]
    for p in required:
        if not os.path.exists(p):
            raise FileNotFoundError(f"缺少模型文件：{p}，请先运行 node ../tools/setup-f5tts.mjs")

    tts = F5TTS(
        model="F5TTS_Base",
        ckpt_file=ckpt,
        vocab_file=vocab,
        vocoder_local_path=vocoder,
        device="cpu",
    )
    wav, sr, _ = tts.infer(
        ref_file=args.ref,
        ref_text=args.ref_text,
        gen_text=args.text,
        speed=args.speed,
        nfe_step=args.nfe,
        remove_silence=True,
    )
    sf.write(args.out, wav, sr)
    print(f"OK: {args.out} ({sr}Hz, {len(wav) / sr:.1f}s)")


if __name__ == "__main__":
    main()

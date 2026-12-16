"""Kitten 2's English fallback G2P without torch or transformers.

kittenml's English front end (kittentts2_tiny/frontend/english.py, class Fallback) speaks a word that misaki's
lexicon and CMUdict both lack with PeterReid/graphemes_to_phonemes_en_us, a 0.75 M-parameter character-level BART
(1 encoder layer, 1 decoder layer, d_model 128, 1 head), run by transformers on torch: the only reason a Kitten 2
mini install carries torch (595 MB) and transformers. This is the same BART in numpy, read straight from the model
repository's own g2p/g2p_bart_en_us/model.safetensors, decoded greedily exactly as `generate(max_length=64,
num_beams=1, do_sample=False)` does (decoder start 1, stop at eos 2, eos forced at the last position).

    import kitten_np_g2p; kitten_np_g2p.install()      # before the model is built (tts_worker.load does it when
                                                       # torch isn't in the venv: the box's lock leaves it out)

install() swaps english.Fallback for NumpyFallback, a subclass that keeps everything else of Fallback (CMUdict,
hyphens, digits, memo, the misaki substitutions) and replaces only the BART. Checked against kittenml's own torch
Fallback on 3,010 words (2,500 CMUdict words, 500 random strings, names, code words, one longer than a chunk): the
same phonemes for every one (light-voice shootout).
"""

from __future__ import annotations

import json
import math
import os
import re
import struct

import numpy as np
import worker_platform  # noqa: F401  before kittenml: switches ONNX Runtime's telemetry off

_ERF = np.frompyfunc(math.erf, 1, 1)
_DT = {"F32": np.float32, "F16": np.float16, "I64": np.int64}


def load_safetensors(path: str) -> dict[str, np.ndarray]:
    with open(path, "rb") as f:
        n = struct.unpack("<Q", f.read(8))[0]
        header = json.loads(f.read(n))
        base = 8 + n
        out = {}
        for name, meta in header.items():
            if name == "__metadata__":
                continue
            start, end = meta["data_offsets"]
            f.seek(base + start)
            out[name] = np.frombuffer(f.read(end - start), dtype=_DT[meta["dtype"]]).reshape(meta["shape"]).astype(np.float32)
        return out


def _ln(x, w, b, eps=1e-5):
    mu = x.mean(-1, keepdims=True)
    var = ((x - mu) ** 2).mean(-1, keepdims=True)
    return (x - mu) / np.sqrt(var + eps) * w + b


def _gelu(x):
    return (0.5 * x * (1.0 + _ERF(x / math.sqrt(2.0)).astype(np.float64))).astype(np.float32)


class NumpyBart:
    """BartForConditionalGeneration's forward for this one checkpoint: 1 head, post-LN, learned positions offset by 2,
    layernorm_embedding, lm_head tied to the shared embedding plus final_logits_bias."""

    def __init__(self, model_dir: str):
        cfg = json.load(open(os.path.join(model_dir, "config.json")))
        assert cfg["encoder_layers"] == cfg["decoder_layers"] == 1, cfg
        assert cfg["encoder_attention_heads"] == cfg["decoder_attention_heads"] == 1, cfg
        assert cfg["activation_function"] == "gelu" and not cfg.get("scale_embedding"), cfg
        self.cfg = cfg
        w = load_safetensors(os.path.join(model_dir, "model.safetensors"))
        self.w = {k.removeprefix("model."): v for k, v in w.items()}
        if "shared.weight" not in self.w:
            self.w["shared.weight"] = self.w.get("encoder.embed_tokens.weight")
        self.bias = self.w.get("final_logits_bias", np.zeros((1, cfg["vocab_size"]), np.float32)).reshape(-1)

    def _lin(self, x, name):
        return x @ self.w[name + ".weight"].T + self.w[name + ".bias"]

    def _attn(self, q_in, kv_in, prefix, causal=False):
        d = q_in.shape[-1]
        q = self._lin(q_in, prefix + ".q_proj") * (d ** -0.5)
        k = self._lin(kv_in, prefix + ".k_proj")
        v = self._lin(kv_in, prefix + ".v_proj")
        s = q @ k.T
        if causal:
            s = s + np.triu(np.full(s.shape, np.finfo(np.float32).min, np.float32), 1)
        s = s - s.max(-1, keepdims=True)
        p = np.exp(s)
        p = p / p.sum(-1, keepdims=True)
        return self._lin(p @ v, prefix + ".out_proj")

    def _embed(self, ids, side):
        w = self.w
        x = w["shared.weight"][ids] + w[f"{side}.embed_positions.weight"][np.arange(len(ids)) + 2]
        return _ln(x, w[f"{side}.layernorm_embedding.weight"], w[f"{side}.layernorm_embedding.bias"])

    def encode(self, ids):
        w, p = self.w, "encoder.layers.0"
        x = self._embed(ids, "encoder")
        x = _ln(x + self._attn(x, x, p + ".self_attn"), w[p + ".self_attn_layer_norm.weight"], w[p + ".self_attn_layer_norm.bias"])
        h = self._lin(_gelu(self._lin(x, p + ".fc1")), p + ".fc2")
        return _ln(x + h, w[p + ".final_layer_norm.weight"], w[p + ".final_layer_norm.bias"])

    def decode_logits(self, ids, enc):
        w, p = self.w, "decoder.layers.0"
        x = self._embed(ids, "decoder")
        x = _ln(x + self._attn(x, x, p + ".self_attn", causal=True), w[p + ".self_attn_layer_norm.weight"], w[p + ".self_attn_layer_norm.bias"])
        x = _ln(x + self._attn(x, enc, p + ".encoder_attn"), w[p + ".encoder_attn_layer_norm.weight"], w[p + ".encoder_attn_layer_norm.bias"])
        h = self._lin(_gelu(self._lin(x, p + ".fc1")), p + ".fc2")
        x = _ln(x + h, w[p + ".final_layer_norm.weight"], w[p + ".final_layer_norm.bias"])
        return x[-1] @ w["shared.weight"].T + self.bias

    def generate(self, ids: list[int], max_length: int) -> list[int]:
        cfg = self.cfg
        enc = self.encode(np.asarray(ids))
        out = [cfg["decoder_start_token_id"]]
        while len(out) < max_length:
            logits = self.decode_logits(np.asarray(out), enc)
            if len(out) == max_length - 1:
                nxt = cfg["forced_eos_token_id"]
            else:
                nxt = int(np.argmax(logits))
            out.append(nxt)
            if nxt == cfg["eos_token_id"]:
                break
        return out


def _numpy_fallback_class():
    from kittenml.kittentts2_tiny.frontend import english

    class NumpyFallback(english.Fallback):
        def __init__(self, model_dir: str, cmu_lexicon: str):  # noqa: D401 - mirrors Fallback.__init__ minus torch
            with open(cmu_lexicon, encoding="utf-8") as f:
                self.cmu = json.load(f)
            self.bart = NumpyBart(model_dir)
            cfg = self.bart.cfg
            self.g2i = {c: i for i, c in enumerate(cfg["grapheme_chars"]) if i > 3}
            self.i2p = {i: c for i, c in enumerate(cfg["phoneme_chars"]) if i > 3}
            self.max_len = cfg["max_position_embeddings"]
            letters = re.escape("".join(self.g2i))
            self._pieces = re.compile(rf"(\d+)|([{letters}]+)|(.)", re.S)
            self._memo = {}
            self.used, self.skipped = [], []

        def _bart(self, word: str) -> str:
            if word not in self._memo:
                out, step = [], self.max_len - 2
                for i in range(0, len(word), step):
                    ids = [1] + [self.g2i[c] for c in word[i:i + step]] + [2]
                    gen = self.bart.generate(ids, self.max_len)
                    out.append("".join(self.i2p.get(int(t), "") for t in gen))
                self._memo[word] = "".join(out).replace("ɾ", "T").replace("ʔ", "t")
            return self._memo[word]

    return english, NumpyFallback


def install() -> None:
    english, cls = _numpy_fallback_class()
    english.Fallback = cls

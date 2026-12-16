"""Polyphase rational resampling in numpy alone.

The same filter and the same alignment as ``scipy.signal.resample_poly`` (Kaiser window, beta 5, ``10 * max(up, down)``
taps either side of the centre, the output's first sample on the input's first sample), so the audio is the same to
float32 rounding. scipy itself is not in the core runtime (the splash holds the window only; scipy comes with
Kokoro's stack), and every voice whose output rate Opus cannot take — Fish at 44100 Hz — is resampled in the core
runtime, so this module must import nothing the core lock lacks.
"""

from __future__ import annotations

from math import gcd

import numpy as np

#: scipy's default window for resample_poly: ('kaiser', 5.0).
_KAISER_BETA = 5.0


def _lowpass(up: int, down: int) -> tuple[np.ndarray, int]:
    """The interpolation filter (gain ``up``, so the upsampled signal keeps its level) and its half length."""
    rate = max(up, down)
    half_len = 10 * rate
    taps = 2 * half_len + 1
    cutoff = 1.0 / rate  # relative to Nyquist
    n = np.arange(taps, dtype=np.float64) - half_len
    h = cutoff * np.sinc(cutoff * n) * np.kaiser(taps, _KAISER_BETA)
    return h / h.sum() * up, half_len


def resample_poly(samples: np.ndarray, up: int, down: int) -> np.ndarray:
    """``samples`` (1-D float) resampled by ``up / down``; the result is float32."""
    x = np.asarray(samples, dtype=np.float64).reshape(-1)
    divisor = gcd(up, down)
    up, down = up // divisor, down // divisor
    if up == down:
        return x.astype(np.float32)
    n_in = x.shape[0]
    n_out = -(-n_in * up // down)
    if n_in == 0:
        return np.zeros(0, dtype=np.float32)

    h, half_len = _lowpass(up, down)
    # Centre the filter on the output samples: pad it in front so output m reads the input around m * down / up.
    pre = down - half_len % down
    first = (half_len + pre) // down
    h = np.concatenate([np.zeros(pre), h])
    h = np.concatenate([h, np.zeros(-h.shape[0] % up)])  # a whole number of taps per phase
    per_phase = h.shape[0] // up

    m = np.arange(first, first + n_out, dtype=np.int64)
    position = m * down  # the upsampled signal's index each output sample sits on
    phase, base = position % up, position // up
    padded = np.concatenate([np.zeros(per_phase - 1), x, np.zeros(max(0, int(base[-1]) + 1 - n_in))])
    back = np.arange(per_phase)
    out = np.empty(n_out, dtype=np.float64)
    for p in range(up):
        chosen = np.flatnonzero(phase == p)
        if chosen.size == 0:
            continue
        # y[m] = sum_j h[p + j * up] * x[base - j]
        out[chosen] = padded[(base[chosen] + per_phase - 1)[:, None] - back[None, :]] @ h[p::up]
    return out.astype(np.float32)

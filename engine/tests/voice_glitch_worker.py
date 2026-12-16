"""Measurement-only entry point: seed repeat renders and record the installed decoder's stop boundary."""
import json
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))


def observe(limit, count, hit):
    with open(os.environ["VOICE_GLITCH_TOKENS"], "a") as out:
        print(json.dumps(dict(limit=limit, count=count, hit=bool(hit))), file=out)


def start():
    family = os.getenv("FIRE_TTS_FAMILY")
    if family == "kitten":
        import tts_worker  # first: it switches ONNX Runtime's telemetry off
        import onnxruntime as ort
        render = tts_worker.KittenVoice.render

        def seeded(self, request):
            if request["text"] == os.environ["VOICE_GLITCH_RESET_TEXT"]:
                # ONNX random operators advance per session. Reinitialize before the untimed
                # warm-up so suppressing a previous marker cannot alter an unrelated reply.
                ort.set_seed(42)
                self.model._sessions.clear()
            return render(self, request)

        tts_worker.KittenVoice.render = seeded
        return tts_worker.serve()

    import mlx.core as mx
    if not family:
        import chatterbox_worker
        from mlx_audio.tts.models.chatterbox.t3.t3 import T3
        infer = T3.inference

        def measured(self, **kwargs):
            mx.random.seed(42)
            result = infer(self, **kwargs)
            n = result.shape[-1] - 1  # leading SOS
            cap = kwargs["max_new_tokens"]
            observe(cap, n, n == cap and int(result[0, -1]) != self.hp.stop_speech_token)
            return result

        T3.inference = measured
        return chatterbox_worker.serve()

    import tts_worker
    if family == "fish":
        from mlx_audio.tts.models.fish_drama3.drama3 import Model
        frames = Model._frames

        def measured(self, frames_in, system_rows, voice, max_frames, *args):
            count = 0
            for frame in frames(self, frames_in, system_rows, voice, max_frames, *args):
                count += 1
                yield frame
            observe(max_frames, count, count == max_frames)

        Model._frames = measured
    elif family == "voxcpm2":
        from mlx_audio.tts.models.voxcpm2.voxcpm2 import Model
        generate = Model.generate

        def measured(self, *args, **kwargs):
            gen = generate(self, *args, **kwargs)
            for result in gen:
                state = gen.gi_frame.f_locals
                count = len(state["pred_feat_seq"])
                limit = state["max_tokens"]
                observe(limit, count, count >= limit and state["stop_flag"] != 1)
                yield result

        Model.generate = measured
    return tts_worker.serve()


if __name__ == "__main__":
    raise SystemExit(start())

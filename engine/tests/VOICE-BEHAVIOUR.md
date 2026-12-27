# How Fire's voice behaves

What Fire's voice does with sound: when it decides someone began to speak, what it keeps, when the turn is over, whose voice opens it, what is sent, and how a reply is stopped. The numbers are exact. The tests beside this page check them, and they judge any code with the same interface:

| File | What it checks |
|---|---|
| `test_voice_behaviour_detector.py` | Sections 3 to 12: audio in, events out |
| `test_voice_behaviour_session.py` | Sections 13 to 17: a voice socket, frames in and frames out |
| `test_voice_behaviour_models.py` | Section 18: the shipped models, where this machine has them |
| `test_voice_behaviour_speech.py` | Sections 19 to 21: speaking, the settings file, the page's echo meter |
| `voice_behaviour_support.py` | Stand-in models and numbered audio. `PACKAGE` is the one line that names the voice package |

```sh
.venv/bin/python -m pytest -q engine/tests/test_voice_behaviour_*.py
```

The tests open no microphone and no speaker. Time is counted in chunks of 32 ms, from 1. A chunk is **loud** when the voice activity model answers 1 for it and **silent** when it answers 0.

## 1. The parts

Sound is mono, 16 kHz, float32 in -1 to 1, handled in chunks of 512 samples. Each chunk goes through:

1. **Voice activity** (Silero): how likely this is speech, smoothed over time.
2. **The speaker gate**, if Voice ID is on: is it the user's voice?
3. **The buffer**: keeps the sound of the utterance, with a little from before it began.
4. **The detector**: four states, `quiet`, `starting`, `speaking`, `stopping`. It says what happened.
5. **End of utterance** (SmartTurn), and the words heard so far: is the user finished, or only pausing?

The session (`fire_engine/voice_pipeline.py`) feeds the detector from the page's frames, has the cut pieces transcribed, sends the message, and speaks the replies.

## 2. The interface

Names, arguments and results other code uses. `X(a, *, b=1)` means `b` is given by name.

### `config`

- `resolve_intake(profile="base") -> dict`: the settings of section 3, complete, and the caller's own to change.
- `get_config() -> dict`: the settings file as read, once per process. `reset_caches()` forgets it.
- `VALID_INTAKE_PROFILES`: `("base", "one_to_one", "boardroom")`.
- Constants, read once at import: those in section 3, and for the speaker check `VOICE_ID_VERIFIER_THRESHOLD` 0.40, `_WINDOW_S` 1.5, `_FIRST_CHECK_S` 1.0, `_STRIDE_S` 0.5, `_RELEASE_S` 0.6, `_MIN_RMS` 0.005.

### `audio_buffer`

- `AudioBuffer(*, pre_roll_chunks=12)` with `add_chunk(chunk, state)`, `get_segment() -> array | None`, `promote_candidate(chunks)`, and the attributes `active_segment` (a list of chunks: the words shown while the user speaks are read from it), `pre_buffer` (a list) and `is_capturing`.
- `split_audio_into_chunks(audio, chunk_size=512) -> list`.

### `vad`

- `SpeechState`: a string enum, `QUIET` "quiet", `STARTING` "starting", `SPEAKING` "speaking", `STOPPING` "stopping".
- `SileroVAD(model_path="models/silero_vad.onnx", *, alpha=0.1)` with `process_chunk(chunk) -> float`, `smoothed_prob`, `reset()`.
- `PersonalizedVAD(speaker_embedding=None, model_dir="models/pvad", threshold=0.90)` with `process_chunk(chunk) -> bool`, `probability`, `telemetry() -> dict`, `reset()`. The embedding has shape (1, 192).
- `EndOfUtteranceDetector(model_path="models/smart_turn_v3.onnx", *, confidence=0.9, min_samples=64000, optimal_samples=128000)` with `available`, `audio_buffer`, `add_audio(chunk)`, `has_enough_audio() -> bool`, `detect() -> {"ended": bool, "confidence": float}`, `reset()`.
- `PVAD_FRAME_SAMPLES`: 160.

### `pipeline`

- `PipelineEvent`: plain strings, `SPEECH_START` "speech_start", `SPEECH_END` "speech_end", `TRANSCRIBE` "transcribe", `RESPOND` "respond".
- `SpeechState` can be imported from here too.
- `SpeechDetector(text_provider=None, *, profile="base", speaker_gate=None, voice_id_strategy="voice_id", intake=None, components=None)`:
  - `process_chunk(chunk) -> list[str]`: the events this chunk caused, in order, or an empty list.
  - `start_listening()`, `stop_listening()`, `reset_to_quiet()`, `set_speaker_gate(gate_or_None)`, `get_state() -> dict`.
  - Attributes: `vad`, `eou`, `buffer`, `state`, `current_segment`, `segment_count`, `is_listening`, `is_responding`, `user_speaking`, `speaker_gate`, `voice_id_strategy`, `profile`. The session sets `current_segment` and adds to `segment_count`; the detector never counts. Nothing sets `is_responding`.
  - `text_provider` is called with no arguments and gives the words heard so far.
  - `intake` replaces the settings of `profile`. The detector keeps its own copy.
  - `components`: objects with `service` and `id`. Known: `vad` "silero", `turn_detection` "smart_turn_v3", `segmentation` "ordered_segments". Another id for one of these is `ValueError("unknown voice component '<id>'")`; another service is ignored.

### `speaker`

- `sanitize_for_tts(text) -> str`, `render_speech(text, voice="af_heart", voice_id=None, lang_code=None, speed=None, lang=None) -> array | None`, `speech_sample_rate() -> int`, `encode_speech(samples, sample_rate) -> bytes`, `preload(model_name=None)`.
- `SPEECH_MIME`, `DEFAULT_VOICE_ID`, `VOICE_SPECS`, `VOICE_POOL`, `resolve_voice_id`, `SpeechPhraseStream`, `_SPEECH_ABBREVIATIONS`.

### Names only older tests use

`test_turn_confidence_log.py`, `test_push_to_talk_capture.py`, `test_voice_id.py` and `test_live_words.py` reach inside. Keep these names, or change those tests with the code:

- The detector: `_update_state(probability, speaker_ok=True) -> events`, `_text_provider`, `_eou_fallback_quiet_chunks` (0 is off).
- `PersonalizedVAD`: the fields `test_voice_id.py` sets when it builds one without a model.
- `detector.vad` and `detector.eou` can be replaced by an object with the same methods at any time.

### Log lines tests read

One turn end is one INFO line of the `pipeline` logger, and each time SmartTurn is asked is one DEBUG line:

```text
SmartTurn asked: conf=0.400 quiet=0.03s buffer=2.00s
Turn ended: by=smart_turn conf=0.950 max_conf=0.950 quiet_at_max=0.06s asks=2 quiet=0.06s
Turn ended: by=fallback max_conf=0.710 quiet_at_max=0.06s asks=3 quiet=0.10s
```

`quiet` is how long it has been quiet in a row, this chunk too. `max_conf` is the highest confidence since the last cut and `quiet_at_max` the quiet when it was first reached; both are `n/a` when SmartTurn was never asked. The `vad` logger says `transition=accepted`, `released` or `rejected`, and `threshold=entered` or `exited`, at INFO.

## 3. The settings

`engine/config.yaml` holds them. All three profiles, and an unknown one, give the same values today.

| Setting | Value | Constant | What it is |
|---|---|---|---|
| `capture.sample_rate`, `channels` | 16000, 1 | `SAMPLE_RATE`, `CHANNELS` | |
| `segment.chunk_size` | 512 | `CHUNK_SIZE` | 32 ms |
| `segment.pre_roll_chunks` | 12 | `SAFETY_CHUNKS_BEFORE` | Kept from before the onset, 384 ms |
| `segment.min_segment_s` | 0.3 | `MIN_SEGMENT_DURATION` | Less is not transcribed |
| `vad.alpha` | 0.1 | `VAD_ALPHA` | The new reading's share in the smoothing |
| `vad.start` | 0.3 | `VAD_START_THRESHOLD` | |
| `vad.speaking` | 0.5 | `VAD_SPEAKING_THRESHOLD` | |
| `vad.stop` | 0.3 | `VAD_STOP_THRESHOLD` | |
| `vad.quiet` | 0.05 | `VAD_QUIET_THRESHOLD` | |
| `eou.confidence` | 0.9 | `EOU_CONFIDENCE_THRESHOLD` | SmartTurn must be over it |
| `eou.min_s` | 4 | `EOU_MIN_SAMPLES` 64000 | SmartTurn needs this much sound |
| `eou.optimal_s` | 8 | `EOU_OPTIMAL_SAMPLES` 128000 | and is given at most this much |
| `eou.fallback_quiet_s` | 6 | | Quiet that ends a turn SmartTurn won't |
| `eou.semantic_max_wait_chunks` | 15 | `SEMANTIC_MAX_WAIT_CHUNKS` | Longest wait for unfinished words, 480 ms |
| `capture.echo_gate` | 0.30, 0.01, 0.05 | | For the page: section 21 |

`PVAD_EVIDENCE_WINDOW_FRAMES` is 30, `PVAD_REQUIRED_EVIDENCE_RATIO` 0.70, `PVAD_MIN_SILENCE_FRAMES` 20, and `PVAD_ACTIVATION_THRESHOLD` 0.90 unless the environment says otherwise (section 20).

## 4. Voice activity

The model is given 576 samples, the last 64 of the chunk before and then this chunk, with its own recurrent state from the chunk before. Both start as zeros. Its answer is smoothed: a tenth of the new one and nine tenths of the last smoothed one, from 0. Four loud chunks read 0.1, 0.19, 0.271, 0.3439. `process_chunk` returns the smoothed value, as a Python float, and `smoothed_prob` keeps it. `reset()` puts all three back to zero.

| Model | In | Out |
|---|---|---|
| `silero_vad.onnx` | `input` (1, 576), `state` (2, 1, 128), `sr` int64 (1) | the probability (1, 1), the state |
| `pvad/pvad.onnx` | `input_audio` (1, 160), `spkemb` (1, 192), `mel_buffer` (1, 80, 15), `gru_buffer` (2, 1, 256) | in this order: a linear value, the probability (the one used), the mel buffer, the gru buffer |
| `smart_turn_v3.onnx` | `input_features` (1, 80, 800) | the confidence (1, 1) |

Every model runs on the CPU and is loaded once per path in a process; its state is each object's own. A relative path that begins with `models/` is looked for in the folder `FIRE_MODELS` names, else in `engine/models`. With no Silero or personalised model the constructor raises `FileNotFoundError`, whose text has "model not found" in it: the test suite skips on those words.

## 5. The user's voice: the personalised model

`PersonalizedVAD` answers "is this the enrolled voice speaking now?" for each chunk.

- A chunk gives three frames of 160 samples. The last 32 samples are not used.
- The sound goes in as it is, float -1 to 1.
- Each frame's answer is smoothed: 0.8 of the new one, 0.2 of the last.
- A frame counts when the smoothed value is **at or over** the bar, 0.90.
- The voice is **admitted** at a frame that counts, once 30 frames have been heard and at least 70% of the last 30 count, 21.
- It is **released** at the 20th frame in a row that doesn't count. A shorter gap changes nothing.
- With no embedding it is given zeros.

From nothing, a voice that reads 1 is admitted in its 10th chunk, when the window is full. After silence it is the 8th. It is released in the 7th silent chunk.

`telemetry()` has exactly these keys: `active` (always true), `raw_probability`, `smoothed_probability`, `threshold`, `above_threshold`, `threshold_transition` (`initialized`, `entered`, `exited`, `reset`), `speech_frames` (in a row now), `required_speech_frames` (21), `peak_speech_frames`, `evidence_window_frames` (30), `evidence_frames_observed`, `evidence_ratio`, `required_evidence_ratio`, `silence_frames` (in a row now), `accepted`, `last_transition` (`initialized`, `accepted`, `rejected`, `released`, `reset`). `rejected` is a run that counted and ended before it was admitted. `reset()` clears everything, the window too, and the two transitions read `reset`.

## 6. The end of an utterance: SmartTurn

- It keeps the last 8 seconds it was given and answers only with at least 4. Before that: not ended, confidence 0.0.
- The model gets log-mel features from transformers' `WhisperFeatureExtractor(chunk_length=8)`, normalised, with shorter sound padded at its end to 8 seconds. `transformers` is imported only when there is a model.
- It has ended when the confidence is **over** 0.9. Exactly on the bar is not. The detector checks the same bar on the answer it gets, so another turn model is held to it too.
- With no model file, `available` is false, one warning is logged, and it never ends anything.
- If the model fails, the answer is not ended with 0.0, and one error is logged.

## 7. The buffer

- While `quiet`, the last 12 chunks are kept as the pre-roll.
- From the first chunk of an onset, the segment is the pre-roll and everything after it, pauses too, until it is taken.
- The chunks of `starting` also go into the pre-roll. Those of `speaking` and `stopping` don't.
- `get_segment()` gives the segment as one array and empties it. With none, it gives `None`.
- `promote_candidate(chunks)` makes these chunks the segment in place of what was there. An empty list changes nothing.
- It copies what it is given.
- `split_audio_into_chunks` gives whole chunks and drops the rest.

The buffer receives each chunk with the state the detector was in **before** that chunk.

## 8. An utterance

The detector takes at most one step per chunk:

| From | When the smoothed probability is | To | Events |
|---|---|---|---|
| `quiet` | at or over 0.3, and the gate agrees | `starting` | `speech_start` |
| `starting` | at or over 0.5 | `speaking` | |
| `starting` | under 0.05 | `quiet` | none: a false start has no end |
| `speaking` | under 0.3 | `stopping` | `transcribe`, the piece in `current_segment` |
| `stopping` | over 0.5 | `speaking` | none: it was a pause |
| `stopping` | under 0.05, and the turn is over | `quiet` | `speech_end`, `respond` |

The turn is over, in `stopping` and while it is quiet (under 0.05), when SmartTurn says so, or there is no SmartTurn model, or it has been quiet for 188 chunks in a row (six seconds, rounded up to whole chunks), **and** the words don't sound unfinished (section 9). SmartTurn is asked at every quiet chunk for as long as it has 4 seconds of sound. A chunk that isn't quiet starts the 188 again.

| What is heard | `speech_start` | `transcribe` | `speech_end`, `respond` |
|---|---|---|---|
| 20 silent, 40 loud, silence | 24 | 72 | 125, the first with 4 s for SmartTurn |
| 100 silent, 40 loud, silence | 104 | 152 | 169, the first quiet one |
| 20 silent, 40 loud, silence, no turn model | 24 | 72 | 89, the first quiet one |
| 20 silent, 40 loud, silence, an unsure SmartTurn | 24 | 72 | 276 |

- The first piece is chunks 13 to 72. After a pause the next piece begins where the last one ended, so each chunk is in exactly one piece.
- SmartTurn hears every chunk while listening, silence too, and starts from nothing after each turn end.
- `fallback_quiet_s` may be a number or the text of one, over 0 and up to 60. Anything else, also true, not-a-number and infinity, turns that end off.
- After a turn end `current_segment` is `None`: the piece is taken at the `transcribe`, not later.

## 9. The words so far

When sound alone says the turn is over, the words may hold it for up to 15 chunks. They sound unfinished when, with space around them taken off:

- there are none yet, or
- they don't end in `.`, `!` or `?`, and there are fewer than three, or the last one, in any case and without `,` `;` `:` after it, is one of: a, about, also, an, and, are, at, because, but, by, for, from, if, in, is, just, not, of, on, or, so, that, the, then, to, was, were, when, where, which, while, who, with.

The words are asked for again at each chunk, so the turn ends as soon as they sound finished. After 15 it ends anyway. Speaking on starts the 15 again. The wait also holds the six-second end. With no `text_provider` nothing is held.

## 10. Listening, stopping, resetting

- A new detector isn't listening. Until `start_listening()`, and after `stop_listening()`, a chunk does nothing at all: the probability doesn't move either.
- Starting and stopping empty SmartTurn's sound. Neither changes the state.
- `reset_to_quiet()` goes to `quiet` at once, gives no event, and keeps listening. It empties `current_segment`, SmartTurn's sound and the words kept for the gate, and resets the gate. It doesn't empty the buffer's segment.
- `get_state()`: `state` (a plain string), `vad_prob`, `segments`, `listening`, `responding`, `voice_id_active`, `voice_id_strategy`, and what the gate's `identity_reading()` gives, if it has one. If that raises, one error is logged and its keys are left out.

## 11. The speaker gate

A gate is any object with `process_chunk(chunk) -> bool` and `reset()`.

- It only decides whether an utterance may **open**. An open one goes on and ends as in section 8, whatever the gate says.
- It hears every chunk while listening.
- It is reset when it is installed with `set_speaker_gate`, and by `reset_to_quiet()`.
- If it raises, that chunk is let through and an error is logged: a broken gate never shuts the user out.
- The words said before the voice was recognised are kept. From the first chunk at or over 0.3 the sound is set aside, with the 11 chunks before it, up to 96 chunks. When the gate agrees, that is the start of the segment: loud from chunk 21 and recognised at 60, the segment still begins at 13. When the probability falls under 0.05 first, it is forgotten.

This is the same for both strategies, `voice_id` and `faithful_pvad`.

| Gate, after 20 silent chunks | `speech_start` |
|---|---|
| None | 24 |
| The personalised model, the user's voice | 28 |
| The speaker check (`voice_id_verifier`), similarity 0.40 or more | 53 |
| Either, another voice | never |

The speaker check needs a second of speech (32 chunks) and answers in the background, so its answer counts from the next chunk. After 0.6 seconds of silence (19 chunks) it asks again.

## 12. Oddities

This is how it behaves today, kept and tested as it is. None of it looks intended. Changing one is a change in behaviour, to be made on purpose, with its test.

- **Old sound in a quick new turn.** The pre-roll is filled only in `quiet` and `starting`. Speaking again within 12 chunks of a turn end puts chunks from before the last turn into the new piece.
- **A stop in the middle.** After `stop_listening()` in an utterance and `start_listening()` again, the old utterance ends with `speech_end` and no `respond`. Its words are not sent.
- **An utterance after a reset.** The probability outlives `reset_to_quiet()`, so a reset during speech opens a new utterance at the next chunk. After a discard, about half a second can be transcribed, with 7 chunks from before the discard in it.
- **The wait for unfinished words** is not reset by `reset_to_quiet()`: what was used of the 15 stays used.
- **A hole after the pre-roll.** If it takes more than 96 chunks to recognise the voice, the 11 chunks before the onset are followed by the last 96, and what was between is gone.
- **The personalised model** never hears the last 32 samples of a chunk.

## 13. An utterance over the socket

The page sends JSON frames with an `event`. Audio is `media`, with `audio` the base64 of little-endian float32 samples.

- A frame is split into whole chunks. The rest is dropped, not kept for the next frame.
- Every audio frame is answered with one `state` frame: `get_state()` and `incarnation`, the same for the life of the process.
- `start` listens and answers `state` and `voice_id`. `stop` stops listening and answers `state`.

For the first row of section 8, beside the `state` frames:

| Chunk | Frames |
|---|---|
| 24 | `speech_start` |
| 72 | `metrics` (the transcription's time), then `text` with `partial` |
| 125 | `speech_end`, `text` with `complete`, `utterance` with `outcome` "sent" |

- All of one utterance's frames carry one `correlationKey`, `voice-input:` and a new id.
- The words shown are the whole utterance so far: after a pause the line grows, with one space between the pieces. It is sent as one message.
- The message is sent once every piece has been transcribed, in order.
- A piece under 0.3 s (4,800 samples) is not transcribed: 9 chunks are dropped, 10 are kept.
- If no words were heard, nothing is sent and no final line is shown.
- The setup socket for Voice ID passes on only `speech_start` and `speech_end`, and the setup's own `voice_id` frames.

Voice ID's setup, in the `voice_id` frame's `setup`:

| `setup` | What happens |
|---|---|
| `record` | Only speech counts. `asked` is 15; `heard` is the whole seconds of speech so far, sent when it changes. Silence changes nothing. |
| `prove` | The recording could be used. The next sentence goes through the gate that will guard the microphone, holding the new voice. Nothing is saved yet. |
| `done` | It was let in: the voice is saved and Voice ID is on. |
| `refused` | 3 s of speech and a pause of 1 s, and it was not. Nothing is saved; an earlier voice stays as it was. |

Under 8 s of speech, too quiet, cut off by the microphone, or more than one voice: an `error`, and nothing is saved.

With Voice ID on, a `voice_id` frame says `unrecognised` when it refused someone and that is worth a line, and one without it takes the line away: at most 15 s, and at once when the user is let in. When it does is in `fire_engine/voice_id_notice.py`. It changes nothing else: no other frame, no verdict, no timing.

## 14. What becomes of the words

Before anything else they are cleaned: a word said twice or more in a row, in any case, becomes one; spaces become one; a space before `.`, `,`, `!` or `?` goes. Nothing else: "um" stays.

Not sent, with their reason in the `utterance` frame (`outcome` "unsent"):

| Words | Reason | Then |
|---|---|---|
| "stop jarvis", "jarvis stop", "esci jarvis", in any case, with or without `.!?,` at the end | Voice off | Listening stops, and the page is told with `stop`, `target` "listening" |
| One word | One word | It waits, and goes in front of the next message: "Yeah." and "Let's do the lists." become "Yeah, let's do the lists." |
| Nearly the same words as the last message, less than 2.5 s after it | Repeat | |

Nearly the same: in lower case, with only letters a to z, digits and spaces kept, `difflib`'s ratio is 0.85 or more. The same piece sent twice is always a repeat.

## 15. Push to Talk, dictation, flush, discard

`dispatch` sets the `mode`, and is answered with `dispatch_state`. Another mode is ignored.

- **`auto`**: section 13.
- **`release`**, Push to Talk: nothing is sent until `flush`, however many turns end in between. Then the whole hold is one message, up to the last chunk, even mid-word. One word is a message, and the same words twice are two.
- **`manual`**, dictation: the final words go back to the page. Nothing is sent, and there is no `utterance` frame. Its words are live too (`tentative`), from the same passes as the other modes; when a tail turns out to be no words and nothing else was heard, the partial is said with an empty `text`, so the message box takes them out.

`flush` takes what is still in the buffer, waits for its words, deals with them as at a turn end, and goes to `quiet`. It answers `state` and then `flush_complete`, with the `id` if one was given. With nothing said it only answers.

`discard` forgets the utterance, its words and its sound, goes to `quiet` and answers `state`.

## 16. Stopping a reply

Each reply is spoken under a number, one higher than the last. Stopping marks the number that speaks now, and nothing takes the mark off:

- what is being rendered is not sent when it is ready;
- what comes later in that reply is not spoken, though its text still reaches the page;
- a long clip stops between two of its chunks;
- the next reply speaks.

| Frame | The voice | The agent |
|---|---|---|
| `stop`, `target` "playback", `source` "barge" | stops | is told (a terminal agent gets Esc) |
| the same with another `source`, or none | stops | is not told |
| `interrupt` | stops | is not told |

None of them stops listening.

**A reply never starts over the user.** It is rendered at once, and its sound waits while the user speaks, while the last words are being transcribed, and during a Push-to-Talk hold. Then it plays, unless it was stopped meanwhile. If no audio frame came for a second, it doesn't wait.

A clip goes in one `media` frame if the whole frame is at most 512 KiB. Otherwise: `media_start`, `media_chunk` of 256 KiB each, numbered from 0, and `media_end`.

## 17. Faults, limits, closing

- Audio that isn't base64, or whose length isn't whole samples: `pipeline_fault`, `stage` "decode", `recoverable` true, `detail` "Some sound was lost". An empty frame is nothing. The session goes on.
- A transcription that fails: `pipeline_fault`, `stage` "stt", `detail` "Didn’t catch that". Nothing of that utterance is sent, in any mode: `utterance`, `outcome` "draft" carries the words that were heard for the chat's message box, and `reason`. In dictation the final has them, and `text` is empty.
- 32 pieces can wait while one is transcribed. Another is dropped, with the warning "Transcription queue full", and counts as a transcription that failed.
- If the socket closes in an utterance, what was heard is transcribed and kept, and not sent: `unsent_at_close` is (key, words, whether it was dictation). After that the session says nothing.
- An unknown frame is ignored.

## 18. With the shipped models

One second of silence, then the repository's sample clip ("Hello. I am ready to listen.", a synthetic voice, 2.7 s), then silence: `speech_start` at 54, `transcribe` at 106 with chunks 43 to 106, and the end at 125. The numbers hold for the model versions whose SHA-256 is in the test; it skips with others.

## 19. Speaking

`sanitize_for_tts` takes out what shouldn't be read aloud. In this order:

1. Card blocks (`silent_blocks.strip_card_blocks`).
2. Closed code blocks, whole. An open fence stays.
3. The marks of bold, italic and inline code; the words stay. Underscores and `~~` stay.
4. At the start of a line: `#` to `######`, `-` or `*`, and a number with a dot, each with the space after it.
5. Table rulers. Every `|` becomes a comma and a space, and two commas become one.
6. Arrows `→` and `←` go. An em dash, or two or more hyphens, become a comma and a space.
7. Web addresses go, up to the next space.
8. A comma at the start or the end of a line goes, with the spaces around it.
9. Two or more spaces or line ends in a row become one space. A single line end stays. Nothing is left at either end.

It leaves some rough edges, kept as they are: "one — two" becomes "one , two", "2\*3\*4" becomes "234", and "go (https://example.com)." becomes "go (". The table in `test_voice_behaviour_speech.py` has them all.

`render_speech` gives float32 samples at 24,000 a second, the model's own rate, in one array; no device is asked. The model is loaded at the first call and kept.

- The voice is `voice`, or `voice_id` if given. A `voice_id` that isn't in `VOICE_POOL` becomes the pool's first, `af_alloy`, with a warning.
- `lang` takes the voice and its language from the settings file (`tts.voices`), over both. A `lang` it doesn't have changes nothing.
- The language is the one given, else the voice's own in `VOICE_SPECS`, else "a".
- The speed is the one given, else `TTS_SPEED`.
- With no sound from the model it gives `None`, with a warning.
- `mlx_runtimes()` of the platform layer says whether the model is the MLX one or `tools.desktop_speech.Kokoro`. Both have `generate(text, voice=, speed=, lang_code=)`, which yields objects with `audio`.
- `preload()` loads the model and speaks "." once, to nobody.

`encode_speech` gives Ogg Opus. It takes 8,000, 12,000, 16,000, 24,000 and 48,000 a second as they are. Another rate is resampled to the next one up, and over 48,000 to 48,000.

## 20. The settings file

Three layers, the later over the earlier, setting by setting: the built-in ones, `intake.base`, `intake.profiles.<name>`. A missing or empty file, or an empty `intake`, leaves the built-in ones. These are section 3's except `pre_roll_chunks` 4, `fallback_quiet_s` none, `semantic_max_wait_chunks` 30, and a `TTS_SPEED` of 1.2 where the file says 1.0.

`PVAD_ACTIVATION_THRESHOLD` in the environment sets that bar. If it isn't a number, the bar is 0.90.

## 21. The page's echo meter

`correlator.js` is an AudioWorklet named `correlator`: input 0 is the microphone, input 1, if there is one, what Fire is playing. For each block it passes the microphone through unchanged and posts `{corr, micRms, refRms}`:

- `micRms` and `refRms` are the root mean squares of the two.
- `corr` is how alike they are: the sum of their products over the root of the product of their sums of squares, with 1e-9 added below so silence gives 0. Less than 0 is 0.
- With no reference, or one of another length, `corr` and `refRms` are 0.
- With no microphone it posts nothing. It always asks to be kept running.

The page takes a block as echo when `corr` is over 0.30, `refRms` over 0.01 and `micRms` under 0.05. The test runs the worklet, not that rule.

## What these tests can't judge

Listening decides these, with a real microphone, real speakers and people:

- whether a turn ends at the right moment in a real conversation: not cut off, not kept waiting;
- barge-in over Fire's own voice from real speakers, with the room's echo;
- whether Voice ID lets the user in and keeps others out, near and far, in noise;
- accents, whispering, music, a keyboard, a fan;
- how speech sounds: the voice, its pace, the joins between phrases.

# How fast Fire is on Intel and AMD

`.github/workflows/speed-check.yml` runs this on GitHub's free machines for public repositories, once for each push of the branch `speed-check`: `windows-2025` and `ubuntu-24.04`, each with 4 processors, 16 GB and no graphics card; the page names the processor. The numbers are on the run's own page and in its log. Nothing is uploaded or kept, and a run ends green whatever it finds: a fault is a line on that page.

`walk.mjs` installs the public Fire from its release file, sets it up with Light and the maker's own Codex, and measures:

| What | From | Until |
|---|---|---|
| First and second launch | the program starts | the setup page, or the last chat, can be used |
| The words | the last sound of the recorded speech | the frame that shows them |
| The answer | the same moment | its first audible sample is due |

Light first, then Better, on the same machine. Each voice gets two sentences, one of 1.4 seconds and one of 11.7 (measured from the first sound to the last): a first turn, which stands apart, and ten that count. Every turn is written down, with the middle and the worst.

- `page.mjs` puts a made-up microphone into Fire's page and listens for its words and sounds there. No sound device is needed, and Fire's own files stay as they are.
- `model.mjs` is the made-up model behind Codex. It answers "Heard you." at once and notes how long it took.
- `table.mjs` writes the numbers as text.

The long sentence, `twelve-seconds.wav`, is utterance 6295-244435-0004 of the LibriSpeech corpus (https://www.openslr.org/12), under CC BY 4.0, changed only from FLAC to 16-bit WAV. The short one is Fire's own check sentence, `engine/fire_engine/boxes/samples/check.wav`.

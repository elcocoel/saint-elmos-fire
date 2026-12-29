# How fast Fire is on Intel, AMD and ARM

`.github/workflows/speed-check.yml` runs this on GitHub's free machines for public repositories, once for each push of the branch `speed-check`: `windows-2025`, `ubuntu-24.04`, `windows-11-arm` (which runs the ordinary installer for Intel and AMD, as a person there gets it) and `ubuntu-24.04-arm`, each with 4 processors, 16 GB and no graphics card; the page names the processor. The numbers are on the run's own page and in its log. They are also kept with the run as a file, and a run ends green whatever it finds: a fault is a line on that page.

`walk.mjs` installs the public Fire from its release file, sets it up with Light and the maker's own Codex, and measures:

| What | From | Until |
|---|---|---|
| First and second launch | the program starts | the setup page, or the last chat, can be used |
| The words | the last sound of the recorded speech | the frame that shows them |
| The answer | the same moment | its first audible sample is due |

`run.json` names the Fire it installs; `candidate.sh` writes it for files that aren't public yet, and starts the run. With `repair` in `run.json`: Light as it is public, then Light on the same machine with a repair of its listener laid over it (`repair/`, and `engine/fire_engine/desktop_platform.py`), then the listener by itself (`hear.py`) with each library, alone and beside busy programs (`more/`: builds for still newer instructions, only for that). With `clips` as well: the public listener and the repaired one take turns, twice each; every clip Fire gives the listener is kept, with the seconds it took, and those of the short sentence are heard again by both libraries (`clips.py`): whose fault a missing word is. `SPEED_VOICES` with `better` measures Better too. Each voice gets two sentences, one of 1.4 seconds and one of 11.7 (measured from the first sound to the last), first with nothing beside Fire: a first turn, which stands apart, and ten that count. Then the same with one other program that keeps one processor for itself, five that count: Codex does that while Fire has it read a long history, on one thread, for seconds, again and again. Every turn is written down, with the middle and the worst.

With `voices` in `run.json` it then downloads those listeners and voices too, closes Fire, and measures each by itself with `voices.py`: Fire's own workers, asked by Fire's own code in Fire's own Python. A short and a long sentence, alone, beside one busy program and beside one on every processor; the threads that worked, the processors held, and what still runs after a phrase. Also the small models under every conversation, fewer processors, other numbers of threads (`threads.py`), hearing while a voice speaks, and on Windows a program slowed on purpose. `paths.py` looks at the running threads and names the instructions they are at and the library they are in, with Capstone (`capstone.txt`): what ran, not what a maker says.

- `page.mjs` puts a made-up microphone into Fire's page and listens for its words and sounds there. No sound device is needed, and Fire's own files stay as they are.
- `model.mjs` is the made-up model behind Codex. It answers "Heard you." at once and notes how long it took.
- `table.mjs` writes the numbers as text.

The long sentence, `twelve-seconds.wav`, is utterance 6295-244435-0004 of the LibriSpeech corpus (https://www.openslr.org/12), under CC BY 4.0, changed only from FLAC to 16-bit WAV. The short one is Fire's own check sentence, `engine/fire_engine/boxes/samples/check.wav`.

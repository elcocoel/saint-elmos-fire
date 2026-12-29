# On which computers the end of turn asking costs time

When a sentence seems over, Fire asks a small model for every 32 ms of quiet whether the person has finished. `.github/workflows/end-of-turn.yml` measures what that costs on GitHub's free machines, once for each push of the branch `end-of-turn`. It goes on from `tools/arm-trial/waits`, which found it.

- `walk.mjs` installs the public Fire, opens it and speaks three sentences to it: a short one, a long one, and `unfinished.wav`, the first 5.61 seconds of the long one, which stops in the middle of a thought ("… forts, and city, was now"). By themselves, beside one busy program, and with Fire's own programs kept to 2 and 1 of the processors. On a Mac it is a copy in a home folder of its own, with its page in Chromium, and "slower cores" is macOS' background.
- `fire_times.py` reads the clock inside Fire's own programs. It lies beside Fire, in the package folders of its Python; none of Fire's files changes.
- `direct.mjs`: on GitHub's Macs Chromium lost a third of the sound, so there it goes from the recording to the engine on the machine's clock.
- `alone.py`: one ask by itself, Fire closed.
- `read.py` prints the table and every turn.

`unfinished.wav` is cut from utterance 6295-244435-0004 of the LibriSpeech corpus (https://www.openslr.org/12), CC BY 4.0. Nothing here is part of Fire.

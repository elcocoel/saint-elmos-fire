# Where Fire's seconds of hearing go

`.github/workflows/arm-trial.yml` runs this on GitHub's free machines, once for each push of the branch `arm-trial`. Fire's log says how long hearing took. On Windows on ARM that is about eight seconds more than the listener needs by itself. The question: on what?

- `walk.mjs` installs the public Fire, opens it and speaks two sentences to it, as `tools/speed-check` does. On ARM it does so twice: as Fire ships, and with an ARM64 listener in the shipped one's place, on that machine only.
- `fire_times.py` reads the clock around the steps between the end of a sentence and its words, inside Fire's own programs. It lies beside Fire, in the package folders of its Python; none of Fire's files changes.
- `usage.py` writes down which programs hold the processors.
- `alone.py`: the end-of-turn model and the listener by themselves, Fire closed.
- `read.py` puts it together.

Nothing here is part of Fire.

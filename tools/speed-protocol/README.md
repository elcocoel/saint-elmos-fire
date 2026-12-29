# Fire's speech with other settings

What is the best number of threads, and the best way for them to wait, for each part of Fire's voice loop? Here the public
Fire is installed on a clean machine and spoken to, and the settings take turns with each other, one turn each.

- `walk.mjs`: installs, sets up and speaks to Fire; whole turns, from the last sound of a sentence until its words are shown.
- `parts.py`: each part by itself, Fire closed, and then beside the listener.
- `speed_settings.py`, `fire_times.py`: the switches and the clocks, laid beside Fire's packages. None of Fire's files changes.
- `usage.py`: which program holds the processors. `read.py`: the tables.

All sound goes through files and a made-up microphone inside the page; no sound device is opened.

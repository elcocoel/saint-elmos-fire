# One trial: Windows on ARM, translated or native

This ran on GitHub's free `windows-11-arm` machine (run 52532286149). What the workflow runs now is in `waits/`; it uses `get.sh`, `build.cmd` and `hear.py` from here. The question: is Windows' translation of the x64 listener what makes Fire slow on ARM?

- `get.sh` fetches the same sources and model Fire pins, and a Python 3.12 for x64 and one for ARM64.
- `build.cmd` builds the listener for ARM64 as llama.cpp documents it for Windows on ARM (`docs/build.md`): clang, with the flags of its own `cmake/arm64-windows-llvm.cmake`. A second build leaves i8mm out. `cross/` holds one built on another system with llvm-mingw 20261215.
- `trial.py` lets each library hear the same two sentences through the same small program (`hear.py`), on 3 threads, alone and beside one busy program: a first turn, then five that count, in two rounds.
- `chip.py` and `seen.py`: what Windows says of the chip, which ARM instructions a file holds, and which ones it is at while it hears.

Nothing here is part of Fire.

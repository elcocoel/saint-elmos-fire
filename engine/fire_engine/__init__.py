from . import library_switches

library_switches.apply()  # before anything here, or any process started from here, loads ONNX Runtime

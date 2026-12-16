"""No e2e engine makes ~/Fire in the real home: an agent with no folder of its own starts in a throwaway one
(engine/fire_engine/fire_folder.py). Every suite here starts its engine with ``**os.environ``, so setting it once covers them."""

import os
import tempfile

os.environ["FIRE_USER_FOLDER"] = tempfile.mkdtemp(prefix="fire-e2e-fire-")

"""Entry point for an agent app of which only its ACP is known (no "bridge" in its row of agents.json)."""
import asyncio
import logging
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from fire_engine.acp_home import main

if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    asyncio.run(main())

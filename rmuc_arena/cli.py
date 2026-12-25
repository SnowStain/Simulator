"""Launch the local ARTINX-Soul server from a source checkout."""
from pathlib import Path
import runpy


def main():
    script = Path(__file__).resolve().parents[1] / "scripts" / "play_local.py"
    runpy.run_path(str(script), run_name="__main__")

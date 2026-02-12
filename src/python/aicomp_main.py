from __future__ import annotations

import os
import sys

# Ensure `src/python` is importable when executed as a script from repo root.
THIS_DIR = os.path.dirname(os.path.abspath(__file__))
if THIS_DIR not in sys.path:
    sys.path.insert(0, THIS_DIR)

from aicomp_runtime.main import main  # noqa: E402


if __name__ == "__main__":
    raise SystemExit(main())



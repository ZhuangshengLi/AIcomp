from __future__ import annotations

import json
from pathlib import Path


def read_user_text(path: Path) -> str:
    if not path.exists():
        raise FileNotFoundError(f"user text file not found: {path}")
    txt = path.read_text(encoding="utf-8")
    return " ".join(line.strip() for line in txt.splitlines() if line.strip()).strip()


def write_target(path: Path, target: dict[str, float]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(target, ensure_ascii=False, indent=2), encoding="utf-8")



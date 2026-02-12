from __future__ import annotations

from pathlib import Path


def repo_root() -> Path:
    # .../src/python/aicomp_runtime/paths.py -> repo root
    return Path(__file__).resolve().parents[3]


def assets_dir() -> Path:
    return repo_root() / "assets"


def user_text_path() -> Path:
    return assets_dir() / "aicomp_user_text.txt"


def face_target_path() -> Path:
    return assets_dir() / "aicomp_face_target.json"


def face_frames_path() -> Path:
    return assets_dir() / "aicomp_face_frames.json"


def face_state_path() -> Path:
    return assets_dir() / "aicomp_face_state.json"


def log_path() -> Path:
    return assets_dir() / "aicomp_main.log"


def no_move_sentinel_path() -> Path:
    # Must not exist; face_controller prefers --move if it exists & is valid.
    return assets_dir() / "_no_move_.json"



from __future__ import annotations

import os
import subprocess
import json
import time
from pathlib import Path

from . import paths
from .logging_utils import append_log


def _is_fresh(path: Path, max_age_sec: float) -> bool:
    try:
        st = path.stat()
        return (time.time() - st.st_mtime) <= max_age_sec
    except Exception:
        return False


def _read_seq(path: Path) -> int | None:
    try:
        j = json.loads(path.read_text(encoding="utf-8"))
        if isinstance(j, dict):
            meta = j.get("_meta")
            if isinstance(meta, dict):
                seq = meta.get("seq")
                if isinstance(seq, (int, float)):
                    return int(seq)
        return None
    except Exception:
        return None


def ensure_face_controller_running(*, max_state_age_sec: float = 2.5) -> None:
    """
    Ensure face_controller.py is running.

    We use state freshness as a cheap health check; if stale we start a detached controller.
    """
    # NOTE: Electron may create a default aicomp_face_state.json (seq=0) to avoid 404s.
    # A fresh file alone does NOT mean the controller is running.
    state_path = paths.face_state_path()
    if _is_fresh(state_path, max_state_age_sec):
        seq = _read_seq(state_path)
        if seq is not None and seq >= 1:
            append_log(paths.log_path(), f"[controller] already running (state fresh, seq={seq})")
            return
        append_log(paths.log_path(), f"[controller] state fresh but seq not advanced (seq={seq}); will start controller")

    controller = Path(__file__).resolve().parent / "face_controller.py"
    if not controller.exists():
        append_log(paths.log_path(), f"[controller] missing: {controller}")
        return

    args = [
        os.path.realpath(os.sys.executable),
        str(controller),
        "--out",
        str(paths.face_state_path()),
        "--target",
        str(paths.face_target_path()),
        "--move",
        str(paths.no_move_sentinel_path()),  # must NOT exist
        "--rate",
        "60",
        "--target-rate",
        "8",
    ]
    append_log(paths.log_path(), f"[controller] spawn_detached: {' '.join(args)}")

    paths.log_path().parent.mkdir(parents=True, exist_ok=True)
    fp = paths.log_path().open("a", encoding="utf-8")
    try:
        if os.name == "nt":
            DETACHED_PROCESS = 0x00000008
            CREATE_NEW_PROCESS_GROUP = 0x00000200
            p = subprocess.Popen(
                args,
                cwd=str(paths.repo_root()),
                stdin=subprocess.DEVNULL,
                stdout=fp,
                stderr=fp,
                creationflags=DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP,
            )
        else:
            p = subprocess.Popen(
                args,
                cwd=str(paths.repo_root()),
                stdin=subprocess.DEVNULL,
                stdout=fp,
                stderr=fp,
                start_new_session=True,
            )
        append_log(paths.log_path(), f"[controller] spawned pid={getattr(p, 'pid', None)}")
    finally:
        try:
            fp.close()
        except Exception:
            pass

    # Best-effort: check if state starts updating shortly after spawn.
    try:
        time.sleep(0.25)
        seq2 = _read_seq(state_path)
        append_log(paths.log_path(), f"[controller] post-spawn state seq={seq2} path={state_path}")
    except Exception:
        pass



from __future__ import annotations

import argparse

from . import paths
from .controller import ensure_face_controller_running
from .logging_utils import append_log
from .io_utils import read_user_text, write_target
from .ollama_client import ollama_chat_json


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="AIComp main: text -> ollama -> target -> smoother -> state")
    ap.add_argument("--once", action="store_true", help="Run one cycle (default).")
    ap.add_argument("--no-controller", action="store_true", help="Do not start face_controller.py.")
    ap.add_argument("--ollama-model", type=str, default="qwen2.5:7b-instruct", help="Ollama model name.")
    ap.add_argument("--ollama-host", type=str, default="http://127.0.0.1:11434", help="Ollama API host.")
    args = ap.parse_args(argv)

    append_log(paths.log_path(), f"[main] start repoRoot={paths.repo_root()} assets={paths.assets_dir()}")
    append_log(paths.log_path(), f"[main] paths text={paths.user_text_path()} target={paths.face_target_path()} state={paths.face_state_path()}")
    append_log(paths.log_path(), f"[main] backend=ollama_target model={args.ollama_model} host={args.ollama_host}")

    if not args.no_controller:
        ensure_face_controller_running()

    text = read_user_text(paths.user_text_path())
    append_log(paths.log_path(), f"[main] read text len={len(text)} preview={text[:60]}")
    target, meta = ollama_chat_json(text=text, model=args.ollama_model, host=args.ollama_host)
     write_target(paths.face_target_path(), target)
    append_log(paths.log_path(), f"[main] wrote target: {paths.face_target_path()} meta={meta}")
    try:
        sz = paths.face_target_path().stat().st_size
        append_log(paths.log_path(), f"[main] target size={sz} target_keys={list(target.keys())}")
    except Exception:
        pass
    append_log(paths.log_path(), "[main] done")
    return 0



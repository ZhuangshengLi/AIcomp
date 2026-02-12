from __future__ import annotations

import json
import time
import urllib.request
from typing import Any


def _clamp(v: float, lo: float, hi: float) -> float:
    return lo if v < lo else hi if v > hi else v


def _extract_first_json_object(s: str) -> dict[str, Any] | None:
    """
    Try to extract the first JSON object from a string.
    Ollama models sometimes return surrounding text; we only want the JSON.
    """
    start = s.find("{")
    if start < 0:
        return None
    depth = 0
    in_str = False
    esc = False
    for i in range(start, len(s)):
        ch = s[i]
        if in_str:
            if esc:
                esc = False
            elif ch == "\\":
                esc = True
            elif ch == '"':
                in_str = False
            continue
        else:
            if ch == '"':
                in_str = True
                continue
            if ch == "{":
                depth += 1
            elif ch == "}":
                depth -= 1
                if depth == 0:
                    blob = s[start : i + 1]
                    try:
                        j = json.loads(blob)
                        return j if isinstance(j, dict) else None
                    except Exception:
                        return None
    return None


def normalize_target(obj: dict[str, Any]) -> tuple[dict[str, float], dict[str, Any]]:
    """
    Normalize/clamp a model output dict to the target schema consumed by face_controller.
    Returns (target, meta).
    """
    # ranges consistent with previous ONNX pipeline (small deltas; controller limits handle motion)
    ranges = {
        "angleX": (-0.8, 0.8),
        "angleY": (-0.8, 0.8),
        "angleZ": (-0.8, 0.8),
        "eyeBallX": (-1.0, 1.0),
        "eyeBallY": (-1.0, 1.0),
        "mouthOpenY": (0.0, 1.0),
        "mouthForm": (-1.0, 1.0),
        "eyeLOpen": (0.0, 1.0),
        "eyeROpen": (0.0, 1.0),
    }

    target: dict[str, float] = {}
    for k, (lo, hi) in ranges.items():
        v = obj.get(k)
        if isinstance(v, (int, float)):
            target[k] = float(_clamp(float(v), lo, hi))

    # Defaults
    target.setdefault("eyeLOpen", 1.0)
    target.setdefault("eyeROpen", 1.0)

    ttl_ms = obj.get("ttl_ms")
    if isinstance(ttl_ms, (int, float)):
        ttl_ms = int(_clamp(float(ttl_ms), 300, 8000))
    else:
        ttl_ms = None

    meta: dict[str, Any] = {"ttl_ms": ttl_ms, "raw_keys": list(obj.keys())}
    return target, meta


def ollama_chat_json(
    *,
    text: str,
    model: str = "qwen2.5:7b-instruct",
    host: str = "http://127.0.0.1:11434",
    timeout_sec: float = 60.0,
) -> tuple[dict[str, float], dict[str, Any]]:
    """
    Call local Ollama and return a normalized face target dict.
    """
    system = (
        "You are a Live2D facial expression controller.\n"
        "Given the user text, output ONLY a single JSON object (no markdown, no extra text).\n"
        "JSON schema:\n"
        "{\n"
        '  "angleX": float, "angleY": float, "angleZ": float,           // [-0.8, 0.8]\n'
        '  "eyeBallX": float, "eyeBallY": float,                        // [-1, 1]\n'
        '  "mouthOpenY": float, "mouthForm": float,                     // mouthOpenY [0,1], mouthForm [-1,1]\n'
        '  "eyeLOpen": float, "eyeROpen": float,                        // [0,1]\n'
        '  "ttl_ms": int                                                // optional 300..8000\n'
        "}\n"
        "Choose natural values: small head angles, gentle eye gaze, mouth depends on speaking/emotion."
    )

    payload = {
        "model": model,
        "stream": False,
        "messages": [
            {"role": "system", "content": system},
            {"role": "user", "content": text},
        ],
        "options": {"temperature": 0.3},
    }

    url = host.rstrip("/") + "/api/chat"
    t0 = time.time()
    req = urllib.request.Request(
        url,
        data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=timeout_sec) as resp:
        body = resp.read().decode("utf-8", errors="replace")
    dt_ms = int((time.time() - t0) * 1000)

    j = json.loads(body)
    content = ""
    try:
        msg = j.get("message")
        if isinstance(msg, dict):
            c = msg.get("content")
            if isinstance(c, str):
                content = c
    except Exception:
        content = ""

    parsed = None
    try:
        parsed = json.loads(content)
    except Exception:
        parsed = _extract_first_json_object(content)
    if not isinstance(parsed, dict):
        raise ValueError(f"ollama returned non-JSON content: {content[:200]}")

    target, meta = normalize_target(parsed)
    meta.update({"backend": "ollama", "model": model, "url": url, "latency_ms": dt_ms})
    return target, meta


def normalize_frames(obj: dict[str, Any], *, fps: int) -> tuple[list[dict[str, float]], dict[str, Any]]:
    """
    Normalize a frames script: {duration_ms:int, frames:[{...},...]}.
    Returns (frames, meta).
    """
    dur = obj.get("duration_ms")
    if not isinstance(dur, (int, float)):
        dur = 1200
    duration_ms = int(_clamp(float(dur), 300, 2500))
    expected = max(1, int(round(duration_ms * fps / 1000.0)))

    raw_frames = obj.get("frames")
    if not isinstance(raw_frames, list):
        raise ValueError("frames must be a list")

    frames: list[dict[str, float]] = []
    prev: dict[str, float] = {
        "angleX": 0.0,
        "angleY": 0.0,
        "angleZ": 0.0,
        "eyeBallX": 0.0,
        "eyeBallY": 0.0,
        "mouthOpenY": 0.0,
        "mouthForm": 0.0,
        "eyeLOpen": 1.0,
        "eyeROpen": 1.0,
    }
    for item in raw_frames:
        if not isinstance(item, dict):
            continue
        tgt, _ = normalize_target(item)
        # Carry forward missing keys
        merged = dict(prev)
        merged.update(tgt)
        frames.append(merged)
        prev = merged

    if not frames:
        frames = [prev]

    # Resample to expected length (simple clamp/nearest)
    if len(frames) != expected:
        out: list[dict[str, float]] = []
        for i in range(expected):
            j = int(round(i * (len(frames) - 1) / max(1, expected - 1)))
            out.append(frames[j])
        frames = out

    meta = {"backend": "ollama_frames", "duration_ms": duration_ms, "fps": fps, "frame_count": len(frames)}
    return frames, meta


def ollama_generate_frames(
    *,
    text: str,
    fps: int = 30,
    model: str = "qwen2.5:7b-instruct",
    host: str = "http://127.0.0.1:11434",
    timeout_sec: float = 90.0,
) -> tuple[list[dict[str, float]], dict[str, Any]]:
    """
    Ask Ollama to generate a short 30Hz clip (frames) in one call.
    This avoids calling the model 30 times/sec while still achieving 30Hz control locally.
    """
    system = (
        "You generate a short Live2D face motion clip.\n"
        "Output ONLY one JSON object. No markdown, no extra text.\n"
        "Schema:\n"
        "{\n"
        '  "duration_ms": int,                     // 300..2500 (pick 1200~1800 typically)\n'
        '  "frames": [ {                            // exactly duration_ms*fps/1000 frames (fps=30)\n'
        '    "angleX": float, "angleY": float, "angleZ": float,          // [-0.8, 0.8]\n'
        '    "eyeBallX": float, "eyeBallY": float,                       // [-1, 1]\n'
        '    "mouthOpenY": float, "mouthForm": float,                    // mouthOpenY [0,1], mouthForm [-1,1]\n'
        '    "eyeLOpen": float, "eyeROpen": float                         // [0,1]\n'
        "  }, ... ]\n"
        "}\n"
        "Rules:\n"
        "- Make motion subtle and natural.\n"
        "- Use variation across frames (avoid constant values).\n"
        "- Ensure frames is not huge; keep duration <= 1800ms unless strong emotion.\n"
    )

    payload = {
        "model": model,
        "stream": False,
        "messages": [
            {"role": "system", "content": system},
            {"role": "user", "content": f"fps={fps}. user_text={text}"},
        ],
        "options": {"temperature": 0.4},
    }

    url = host.rstrip("/") + "/api/chat"
    t0 = time.time()
    req = urllib.request.Request(
        url,
        data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=timeout_sec) as resp:
        body = resp.read().decode("utf-8", errors="replace")
    dt_ms = int((time.time() - t0) * 1000)

    j = json.loads(body)
    content = ""
    msg = j.get("message")
    if isinstance(msg, dict) and isinstance(msg.get("content"), str):
        content = msg["content"]

    parsed: Any
    try:
        parsed = json.loads(content)
    except Exception:
        parsed = _extract_first_json_object(content)
    if not isinstance(parsed, dict):
        raise ValueError(f"ollama returned non-JSON content: {content[:200]}")

    frames, meta = normalize_frames(parsed, fps=fps)
    meta.update({"model": model, "url": url, "latency_ms": dt_ms})
    return frames, meta



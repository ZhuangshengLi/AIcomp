"""
AIComp runtime pipeline (Python).

Responsibilities:
- Read user text from assets/aicomp_user_text.txt
- Call local Ollama (qwen2.5:7b-instruct) to produce assets/aicomp_face_target.json
- Ensure smoothing controller is running (face_controller.py)
- Controller produces assets/aicomp_face_state.json for Live2D overlay polling
"""



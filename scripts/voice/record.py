"""Records the lesson coach's voice lines into public/voice/*.mp3.

Voice: Kokoro 82M (Apache 2.0), voice "af_heart", through kokoro-onnx (MIT). Needs ffmpeg.

    RECORD=1 npx vitest run src/lesson/clips.test.ts    # writes scripts/voice/clips.json from src/lesson/speech.ts
    pip install kokoro-onnx soundfile
    # kokoro-v1.0.onnx and voices-v1.0.bin: github.com/thewh1teagle/kokoro-onnx, release model-files-v1.0
    python scripts/voice/record.py <folder with the model files> [--all]

Only missing clips are recorded; --all records everything again (needed after changing a sentence's text).
"""
import json
import subprocess
import sys
from pathlib import Path

import numpy as np
from kokoro_onnx import Kokoro

here = Path(__file__).resolve().parent
out = here.parent.parent / "public" / "voice"
clips = json.loads((here / "clips.json").read_text())
model = Path(sys.argv[1])
kokoro = Kokoro(str(model / "kokoro-v1.0.onnx"), str(model / "voices-v1.0.bin"))
out.mkdir(parents=True, exist_ok=True)

for name, text in clips.items():
    target = out / f"{name}.mp3"
    if target.exists() and "--all" not in sys.argv:
        continue
    # "Bars 5" is followed by "to 8.": spoken with a comma, so the voice stays up
    spoken = text if text.endswith((".", "?", "!")) else text + ","
    audio, rate = kokoro.create(spoken, voice="af_heart", speed=1.0, lang="en-us")
    loud = np.flatnonzero(np.abs(audio) > 0.01 * np.abs(audio).max())
    audio = audio[max(0, loud[0] - int(0.02 * rate)) : loud[-1] + int(0.06 * rate)]
    audio = 0.85 * audio / np.abs(audio).max()
    subprocess.run(
        ["ffmpeg", "-y", "-loglevel", "error", "-f", "f32le", "-ar", str(rate), "-ac", "1", "-i", "-", "-b:a", "40k", str(target)],
        input=audio.astype(np.float32).tobytes(), check=True,
    )

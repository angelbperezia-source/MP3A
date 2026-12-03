from __future__ import annotations

import hashlib
import os
import tempfile

from fastapi import FastAPI, File, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

PPS = 200
MAX_FILE_SIZE = 90 * 1024 * 1024

app = FastAPI(title="MP3 A DJ Analyzer")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["POST", "GET"],
    allow_headers=["*"],
)


def _make_waveform(audio, sample_rate: int, duration: float):
    import numpy as np

    if audio.ndim > 1:
        mono = np.mean(audio, axis=0)
    else:
        mono = audio

    hop = max(1, round(sample_rate / PPS))
    total = max(1, int(np.ceil(len(mono) / hop)))
    peaks = np.zeros(total, dtype=np.float32)
    lows = np.zeros(total, dtype=np.float32)

    low = 0.0
    alpha = 1.0 - np.exp(-2 * np.pi * 150 / sample_rate)

    for index in range(total):
        start = index * hop
        end = min(len(mono), start + hop)
        block = mono[start:end]
        if len(block):
            peaks[index] = float(np.max(np.abs(block)))

            for sample in block:
                low += alpha * (float(sample) - low)
                lows[index] = max(lows[index], abs(low))

    peak_max = float(np.max(peaks)) or 1.0
    low_max = float(np.max(lows)) or 1.0
    return (
        (peaks / peak_max).tolist(),
        (lows / low_max).tolist(),
        duration,
        float(sample_rate / hop),
    )


def _detect_tempo(audio, sample_rate: int) -> tuple[float, float]:
    import numpy as np
    from scipy.signal import find_peaks

    sample_count = audio.shape[-1]
    if sample_count < sample_rate * 20:
        return 0.0, 0.0

    if audio.ndim > 1:
        mono = np.mean(audio, axis=0)
    else:
        mono = audio

    hop = max(1, int(sample_rate * 0.01))
    frame_count = len(mono) // hop
    energy = np.zeros(frame_count, dtype=np.float64)
    for frame in range(frame_count):
        block = mono[frame * hop:(frame + 1) * hop]
        energy[frame] = np.sqrt(np.mean(block * block))

    energy = np.maximum(energy - np.mean(energy), 0)
    if not np.max(energy):
        return 0.0, 0.0

    frames_per_second = sample_rate / hop
    best_bpm = 0.0
    best_score = -1.0

    for bpm in np.arange(70, 180.25, 0.25):
        lag = round(60.0 * frames_per_second / bpm)
        if lag <= 0 or lag >= len(energy):
            continue
        correlation = float(np.dot(energy[:-lag], energy[lag:]))
        prior = float(np.exp(-0.5 * ((np.log2(bpm / 125.0) / 0.7) ** 2)))
        score = correlation * prior
        if score > best_score:
            best_score = score
            best_bpm = float(bpm)

    beat_length = 60.0 / best_bpm if best_bpm else 0.0
    if beat_length <= 0:
        return 0.0, 0.0

    peak_indexes, _ = find_peaks(energy, distance=max(1, round(beat_length * frames_per_second * 0.75)))
    if len(peak_indexes):
        offset = float((peak_indexes[0] / frames_per_second) % beat_length)
    else:
        offset = 0.0

    return round(best_bpm, 2), offset

def _analyze_file(path: str) -> dict:
    import librosa
    import numpy as np

    audio, sample_rate = librosa.load(path, sr=None, mono=False)
    duration = float(audio.shape[-1] / sample_rate)
    peaks, lows, duration, pps = _make_waveform(audio, sample_rate, duration)
    bpm, beat_offset = _detect_tempo(audio, sample_rate)

    return {
        "peaks": peaks,
        "lows": lows,
        "duration": duration,
        "pps": pps,
        "bpm": bpm,
        "beatOffset": beat_offset,
    }


@app.get("/api/health")
def health():
    return {"ok": True, "service": "MP3 A DJ analyzer"}


@app.post("/api/analyze-dj")
async def analyze_dj(file: UploadFile = File(...)):
    if not file.filename:
        raise HTTPException(status_code=400, detail="Falta el archivo")

    content = await file.read(MAX_FILE_SIZE + 1)
    if len(content) > MAX_FILE_SIZE:
        raise HTTPException(status_code=413, detail="El archivo supera 90 MB")

    file_hash = hashlib.sha256(content).hexdigest()
    cache_path = os.path.join(tempfile.gettempdir(), f"mp3a-dj-{file_hash}.json")

    if os.path.exists(cache_path):
        import json

        with open(cache_path, "r", encoding="utf-8") as cache_file:
            return JSONResponse(json.load(cache_file))

    suffix = os.path.splitext(file.filename)[1].lower() or ".audio"
    try:
        with tempfile.NamedTemporaryFile(delete=False, suffix=suffix) as temp_file:
            temp_file.write(content)
            temp_path = temp_file.name

        result = _analyze_file(temp_path)
    except Exception as exc:
        raise HTTPException(status_code=422, detail=f"No se pudo analizar el audio: {exc}") from exc
    finally:
        if "temp_path" in locals():
            try:
                os.unlink(temp_path)
            except OSError:
                pass

    import json

    with open(cache_path, "w", encoding="utf-8") as cache_file:
        json.dump(result, cache_file)
    return JSONResponse(result)


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host="127.0.0.1", port=8000)

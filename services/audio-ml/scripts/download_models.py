"""Download and pin every model the service loads. Run at Docker build time.

Writes <AUDIO_ML_MODEL_DIR>/manifest.json with the resolved revisions so the image
(and the calibrated thresholds) are tied to exact weights.
"""

from __future__ import annotations

import json
import os
from importlib.metadata import version
from pathlib import Path

MODEL_DIR = Path(os.environ.get("AUDIO_ML_MODEL_DIR", "/models"))
WHISPER_SIZE = os.environ.get("AUDIO_ML_WHISPER_MODEL", "small")
ECAPA_REVISION = os.environ.get("AUDIO_ML_ECAPA_REVISION")  # optional explicit pin


def main() -> None:
    MODEL_DIR.mkdir(parents=True, exist_ok=True)
    os.environ.setdefault("AUDIOSEAL_CACHE_DIR", str(MODEL_DIR))

    from faster_whisper import download_model
    from huggingface_hub import HfApi, snapshot_download

    whisper_path = download_model(WHISPER_SIZE, cache_dir=str(MODEL_DIR / "whisper"))

    repo = "speechbrain/spkrec-ecapa-voxceleb"
    revision = ECAPA_REVISION or HfApi().model_info(repo).sha
    snapshot_download(repo_id=repo, revision=revision, local_dir=MODEL_DIR / f"speechbrain-ecapa-{revision}")

    from audioseal import AudioSeal

    AudioSeal.load_generator("audioseal_wm_16bits")
    AudioSeal.load_detector("audioseal_detector_16bits")

    manifest = {
        "whisper_model": WHISPER_SIZE,
        "whisper_path": str(Path(whisper_path).relative_to(MODEL_DIR)),
        "ecapa_revision": revision,
        "audioseal_version": version("audioseal"),
        "faster_whisper_version": version("faster-whisper"),
        "speechbrain_version": version("speechbrain"),
    }
    (MODEL_DIR / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")
    print(json.dumps(manifest))


if __name__ == "__main__":
    main()

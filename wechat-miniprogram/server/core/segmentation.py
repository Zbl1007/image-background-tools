# ported from server.py (desktop)
import sys
from pathlib import Path

import numpy as np
import onnxruntime as ort
from PIL import Image


def preprocess(image: Image.Image) -> np.ndarray:
    if image.mode != "RGBA":
        image = image.convert("RGBA")
    # Composite over white so hidden RGB values in transparent pixels are ignored.
    rgb = Image.alpha_composite(Image.new("RGBA", image.size, "white"), image).convert("RGB")
    small = np.asarray(rgb.resize((1024, 1024), Image.Resampling.LANCZOS), dtype=np.float32)
    small /= max(float(small.max()), 1e-6)
    mean = np.array([.485, .456, .406], dtype=np.float32)
    std = np.array([.229, .224, .225], dtype=np.float32)
    small = (small - mean) / std
    return np.ascontiguousarray(small.transpose(2, 0, 1)[None])


def postprocess(logits: np.ndarray, size: tuple[int, int]) -> Image.Image:
    """Convert the model's two-dimensional logits to a grayscale mask."""
    pred = 1.0 / (1.0 + np.exp(-np.clip(logits, -80, 80)))
    low, high = float(pred.min()), float(pred.max())
    if high - low > 1e-6:
        pred = (pred - low) / (high - low)
    mask = Image.fromarray(np.uint8(np.clip(pred * 255, 0, 255)))
    return mask.resize(size, Image.Resampling.LANCZOS)


def load_session(model_path: Path, threads: int) -> ort.InferenceSession:
    options = ort.SessionOptions()
    options.intra_op_num_threads = threads
    options.inter_op_num_threads = 1
    options.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
    if sys.platform == "linux":
        # The pooled CPU allocations exceeded the Linux worker's memory limit.
        options.enable_cpu_mem_arena = False
        options.enable_mem_pattern = False
    return ort.InferenceSession(
        str(model_path), sess_options=options, providers=["CPUExecutionProvider"]
    )


def predict_mask(image: Image.Image, session) -> Image.Image:
    batch = preprocess(image)
    logits = session.run(None, {session.get_inputs()[0].name: batch})[0][0, 0]
    return postprocess(logits, image.size)

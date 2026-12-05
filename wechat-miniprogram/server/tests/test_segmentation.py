import os
import sys
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, sentinel

import numpy as np
import onnxruntime as ort
import pytest
from PIL import Image

from core.images import decode_image
from core.segmentation import load_session, postprocess, predict_mask, preprocess


class FakeSession:
    def __init__(self, logits):
        self.logits = logits

    def get_inputs(self):
        return [SimpleNamespace(name="pixels")]

    def run(self, output_names, input_feed):
        assert output_names is None
        assert set(input_feed) == {"pixels"}
        assert input_feed["pixels"].shape == (1, 3, 1024, 1024)
        return [self.logits]


def test_preprocess_shape_and_white_background():
    tensor = preprocess(Image.new("RGBA", (10, 20), (0, 0, 0, 0)))

    assert tensor.shape == (1, 3, 1024, 1024)
    assert tensor.dtype == np.float32
    assert tensor.flags.c_contiguous
    expected = (1 - np.array([.485, .456, .406])) / np.array([.229, .224, .225])
    assert np.allclose(tensor[0, :, 0, 0], expected, atol=1e-3)


def test_preprocess_normalizes_by_resized_maximum():
    tensor = preprocess(Image.new("RGBA", (10, 20), (100, 50, 0, 255)))

    expected = (np.array([1, .5, 0]) - np.array([.485, .456, .406])) / np.array(
        [.229, .224, .225]
    )
    assert np.allclose(tensor[0, :, 0, 0], expected, atol=1e-3)


def test_postprocess_clips_logits_and_stretches_range():
    logits = np.array([[-1000.0, 0.0]], dtype=np.float32)

    with np.errstate(over="raise"):
        mask = postprocess(logits, (2, 1))

    assert mask.mode == "L"
    np.testing.assert_array_equal(np.asarray(mask), [[0, 255]])


@pytest.mark.parametrize("platform, use_arena", [("darwin", True), ("linux", False)])
def test_load_session_uses_cpu_and_requested_threads(monkeypatch, platform, use_arena):
    factory = Mock(return_value=sentinel.session)
    monkeypatch.setattr(ort, "InferenceSession", factory)
    monkeypatch.setattr(sys, "platform", platform)
    model_path = Path("model.onnx")

    assert load_session(model_path, threads=2) is sentinel.session

    assert factory.call_count == 1
    args, kwargs = factory.call_args
    assert args == (str(model_path),)
    assert kwargs["providers"] == ["CPUExecutionProvider"]
    options = kwargs["sess_options"]
    assert options.intra_op_num_threads == 2
    assert options.inter_op_num_threads == 1
    assert options.execution_mode == ort.ExecutionMode.ORT_SEQUENTIAL
    assert options.enable_cpu_mem_arena is use_arena
    assert options.enable_mem_pattern is use_arena


def test_predict_mask_with_fake_session():
    session = FakeSession(np.full((1, 1, 1024, 1024), 3.0, np.float32))

    mask = predict_mask(Image.new("RGBA", (300, 200)), session)

    assert mask.mode == "L"
    assert mask.size == (300, 200)
    assert mask.getextrema() == (242, 242)


@pytest.mark.skipif(os.environ.get("RUN_MODEL_TESTS") != "1", reason="需要真实模型")
def test_real_model_on_sample():
    root = Path(__file__).resolve().parents[3]
    sample = root / "output/playwright/portrait-closeup.jpg"
    image = decode_image(sample.read_bytes(), max_bytes=10_000_000)
    session = load_session(Path(os.environ["MODEL_PATH"]), threads=4)

    mask = predict_mask(image, session)

    assert mask.mode == "L"
    assert mask.size == image.size
    width, height = image.size
    pixels = np.asarray(mask)
    center_x, center_y = width // 2, height // 2
    center = pixels[center_y - 16 : center_y + 16, center_x - 16 : center_x + 16]
    assert center.mean() > 128
    assert pixels[:32, :32].mean() < 64

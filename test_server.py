import io
import unittest
from types import SimpleNamespace

import numpy as np
from PIL import Image

from server import decode_image, predict_mask


class FakeSession:
    def get_inputs(self):
        return [SimpleNamespace(name="input")]

    def run(self, _, inputs):
        data = inputs["input"]
        assert data.shape == (1, 3, 1024, 1024)
        assert data.dtype == np.float32 and np.isfinite(data).all()
        out = np.full((1, 1, 1024, 1024), -20, dtype=np.float32)
        out[:, :, :, 512:] = 20
        return [out]


class PortraitTests(unittest.TestCase):
    def test_mask_preserves_dimensions_and_edges(self):
        result = predict_mask(Image.new("RGBA", (300, 200), "black"), FakeSession())
        self.assertEqual(result.size, (300, 200))
        self.assertEqual(result.getpixel((10, 10)), 0)
        self.assertEqual(result.getpixel((290, 10)), 255)

    def test_constant_model_output_does_not_produce_nan(self):
        session = FakeSession()
        session.run = lambda *_: [np.full((1, 1, 1024, 1024), -80, dtype=np.float32)]
        self.assertEqual(predict_mask(Image.new("RGBA", (10, 10)), session).getextrema(), (0, 0))

    def test_orientation_and_original_alpha_retained(self):
        source = Image.new("RGBA", (30, 20), (20, 30, 40, 128))
        raw = io.BytesIO(); source.save(raw, format="PNG")
        result = decode_image(raw.getvalue())
        self.assertEqual(result.size, (30, 20))
        self.assertEqual(result.getpixel((0, 0)), (20, 30, 40, 128))
        exif = Image.Exif(); exif[274] = 6
        raw = io.BytesIO(); source.convert("RGB").save(raw, format="JPEG", exif=exif)
        self.assertEqual(decode_image(raw.getvalue()).size, (20, 30))

    def test_invalid_input_rejected(self):
        for data in [b"", b"not an image"]:
            with self.assertRaises((ValueError, OSError)):
                decode_image(data)


if __name__ == "__main__":
    unittest.main()

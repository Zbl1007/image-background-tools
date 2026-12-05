import argparse
import resource
import sys
from pathlib import Path
from time import perf_counter

from app.config import load_settings
from core.images import decode_image
from core.segmentation import load_session, predict_mask


def main() -> None:
    parser = argparse.ArgumentParser(description="Measure BiRefNet CPU inference time and peak process RSS.")
    parser.add_argument("--image", type=Path, required=True)
    parser.add_argument("--runs", type=int, default=3)
    args = parser.parse_args()
    if args.runs < 1:
        parser.error("--runs must be greater than zero")

    settings = load_settings()
    started = perf_counter()
    session = load_session(settings.model_path, settings.cutout_threads)
    print(f"model_load_seconds={perf_counter() - started:.2f}", flush=True)

    with decode_image(args.image.read_bytes(), max_bytes=settings.max_image_bytes) as image:
        for run in range(1, args.runs + 1):
            started = perf_counter()
            with predict_mask(image, session):
                seconds = perf_counter() - started
                peak_rss = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
            peak_bytes = peak_rss if sys.platform == "darwin" else peak_rss * 1024
            print(f"run={run} seconds={seconds:.2f} peak_rss_gb={peak_bytes / 1_000_000_000:.3f}", flush=True)


if __name__ == "__main__":
    main()

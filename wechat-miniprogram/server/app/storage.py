import os
from pathlib import Path
from stat import S_ISREG
from typing import Literal
from uuid import uuid4


PDF_TTL = 1800
_AREA_TTLS = {"inputs": 600, "results": 600, "pdf": PDF_TTL}
_THUMBNAIL_SUFFIX = ".thumb.jpg"


def pdf_thumbnail_path(image: Path) -> Path:
    return image.with_name(image.name + _THUMBNAIL_SUFFIX)


class JobData:
    def __init__(self, root: Path) -> None:
        self.root = root.resolve()
        self._areas = {area: self.root / area for area in _AREA_TTLS}
        for directory in self._areas.values():
            directory.mkdir(parents=True, exist_ok=True)

    def write(self, area: Literal["inputs", "results", "pdf"], data: bytes, suffix: str) -> Path:
        if "/" in suffix or "\\" in suffix:
            raise ValueError("suffix must not contain a path separator")
        path = self._areas[area] / (uuid4().hex + suffix)
        self._write_new(path, data)
        return path

    @staticmethod
    def _write_new(path: Path, data: bytes) -> None:
        file = path.open("xb")
        try:
            with file:
                file.write(data)
        except OSError:
            path.unlink(missing_ok=True)
            raise

    def write_pdf_result(self, data: bytes, suffix: str, thumbnail: bytes | None) -> Path:
        path = self.write("pdf", data, suffix)
        if thumbnail:
            try:
                self._write_new(pdf_thumbnail_path(path), thumbnail)
            except OSError:
                # Clients can still build a preview from the full-size file.
                pass
        return path

    def _check_path(self, path: Path) -> None:
        if path.resolve().parent not in self._areas.values():
            raise ValueError("path is outside jobdata areas")

    def read(self, path: Path) -> bytes:
        self._check_path(path)
        return path.read_bytes()

    def touch(self, path: Path) -> None:
        self._check_path(path)
        os.utime(path)

    def delete(self, path: Path | None) -> None:
        if path is not None:
            self._check_path(path)
            path.unlink(missing_ok=True)
            if path.parent == self._areas["pdf"] and path.suffix in {".png", ".jpeg"}:
                pdf_thumbnail_path(path).unlink(missing_ok=True)

    def sweep(self, now: float) -> int:
        removed = 0
        for area, ttl in _AREA_TTLS.items():
            for path in self._areas[area].iterdir():
                try:
                    info = path.stat(follow_symlinks=False)
                    if not S_ISREG(info.st_mode):
                        continue
                    # A thumbnail shares the original's expiry, regardless of directory iteration order.
                    expired = now - info.st_mtime > ttl
                    if area == "pdf" and path.name.endswith(_THUMBNAIL_SUFFIX) and not expired:
                        image = path.with_name(path.name.removesuffix(_THUMBNAIL_SUFFIX))
                        try:
                            expired = now - image.stat().st_mtime > ttl
                        except FileNotFoundError:
                            expired = True
                    if expired:
                        path.unlink()
                        removed += 1
                except FileNotFoundError:
                    continue
        return removed

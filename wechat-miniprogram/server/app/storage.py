import os
from pathlib import Path
from stat import S_ISREG
from typing import Literal
from uuid import uuid4


PDF_TTL = 1800
_AREA_TTLS = {"inputs": 600, "results": 600, "pdf": PDF_TTL}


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
        file = path.open("xb")
        try:
            with file:
                file.write(data)
        except OSError:
            path.unlink(missing_ok=True)
            raise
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

    def sweep(self, now: float) -> int:
        removed = 0
        for area, ttl in _AREA_TTLS.items():
            for path in self._areas[area].iterdir():
                try:
                    info = path.stat(follow_symlinks=False)
                    if S_ISREG(info.st_mode) and now - info.st_mtime > ttl:
                        path.unlink()
                        removed += 1
                except FileNotFoundError:
                    continue
        return removed

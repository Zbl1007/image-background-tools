import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

from app.main import create_app


_DEPLOY = Path(__file__).resolve().parents[2] / "deploy"
_MODEL = "birefnet-portrait.onnx"


def test_export_openapi_matches_the_running_app():
    result = subprocess.run(
        [sys.executable, "-m", "app.export_openapi"],
        cwd=_DEPLOY.parent / "server",
        capture_output=True,
        text=True,
    )
    assert result.returncode == 0, result.stderr
    schema = json.loads(result.stdout)
    assert "/v1/cutout/jobs" in schema["paths"]
    assert schema == create_app().openapi()


@pytest.fixture
def model_download(tmp_path):
    deploy = tmp_path / "deploy"
    (deploy / "scripts").mkdir(parents=True)
    (deploy / "models").mkdir()
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    commands = {
        "curl": """while [ "$#" -gt 0 ]; do
    if [ "$1" = --output ] || [ "$1" = -o ]; then
        printf '%s' "$DOWNLOAD_CONTENTS" > "$2"
        exit 0
    fi
    shift
done
exit 2
""",
        "checksum": """for file do :; done
case "$(cat "$file")" in
    verified) digest=c3a64a6abf20250d090cd055f12a3b67 ;;
    *) digest=00000000000000000000000000000000 ;;
esac
case "${0##*/}" in
    md5) printf '%s\\n' "$digest" ;;
    md5sum) printf '%s  %s\\n' "$digest" "$file" ;;
esac
""",
    }
    for name in ("curl", "md5", "md5sum"):
        tool = bin_dir / name
        tool.write_text("#!/bin/sh\n" + commands[name if name == "curl" else "checksum"])
        tool.chmod(0o755)

    script = deploy / "scripts" / "download-model.sh"
    model = deploy / "models" / _MODEL

    def run(contents):
        shutil.copyfile(_DEPLOY / "scripts" / script.name, script)
        return subprocess.run(
            ["sh", str(script)],
            cwd=tmp_path,
            env={**os.environ, "PATH": f"{bin_dir}:{os.environ['PATH']}", "DOWNLOAD_CONTENTS": contents},
            capture_output=True,
            text=True,
        )

    return run, model


def test_download_installs_only_the_verified_file_and_skips_an_existing_model(model_download):
    run, model = model_download
    result = run("verified")
    assert result.returncode == 0, result.stderr
    assert model.read_bytes() == b"verified"
    assert list(model.parent.iterdir()) == [model]

    before = model.stat().st_mtime_ns
    result = run("wrong digest")
    assert result.returncode == 0, result.stderr
    assert model.stat().st_mtime_ns == before
    assert list(model.parent.iterdir()) == [model]


def test_download_cleans_up_invalid_bytes_without_replacing_the_model(model_download):
    run, model = model_download
    model.write_bytes(b"previous version")

    result = run("wrong digest")
    assert result.returncode == 1
    assert "MD5" in result.stderr
    assert model.read_bytes() == b"previous version"
    assert list(model.parent.iterdir()) == [model]

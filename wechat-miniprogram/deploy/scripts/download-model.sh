#!/bin/sh
set -eu

deploy_dir=$(CDPATH='' cd "$(dirname "$0")/.." && pwd)
model_dir="$deploy_dir/models"
model="$model_dir/birefnet-portrait.onnx"
partial="$model.part"
lock="$partial.lock"
url=https://github.com/danielgatis/rembg/releases/download/v0.0.0/BiRefNet-portrait-epoch_150.onnx
expected=c3a64a6abf20250d090cd055f12a3b67

checksum() {
    case "$(uname -s)" in
        Darwin) md5 -q "$1" ;;
        *) md5sum "$1" | cut -d ' ' -f 1 ;;
    esac
}

mkdir -p "$model_dir"
if [ -f "$model" ] && [ "$(checksum "$model")" = "$expected" ]; then
    printf '%s\n' '模型已存在，MD5 校验通过。'
    exit 0
fi

if ! mkdir "$lock" 2>/dev/null; then
    printf '%s\n' '无法取得模型下载锁，请检查模型目录或等待当前下载结束。' >&2
    exit 1
fi
cleanup() {
    rm -f "$partial"
    rmdir "$lock"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM

curl --fail --location --silent --show-error --retry 3 --output "$partial" "$url"
if [ "$(checksum "$partial")" != "$expected" ]; then
    printf '%s\n' '模型 MD5 校验失败。' >&2
    exit 1
fi
mv -f "$partial" "$model"
printf '%s\n' '模型下载完成，MD5 校验通过。'

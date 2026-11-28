#!/usr/bin/env bash
set -euo pipefail

step=arguments
fail() {
    printf '%s failed (%s)\n' "$step" "$*" >&2
    exit 1
}
ok() {
    printf '%s ok\n' "$step"
}

if [[ $# -lt 1 || $# -gt 2 || ( $# -eq 2 && $2 != --full ) ]]; then
    fail '用法：smoke.sh <base_url> [--full]，--full 仅用于模拟登录环境'
fi
base_url=${1%/}
step=dependencies
command -v curl >/dev/null || fail '需要 curl'
command -v jq >/dev/null || fail '需要 jq'

step='temporary directory'
scratch=$(mktemp -d "${TMPDIR:-/tmp}/dise-smoke.XXXXXX") || fail '无法创建临时目录'
response="$scratch/response"
token= cutout_url= pdf_file_url= pdf_job_url=
cleanup() {
    local resource
    for resource in "$cutout_url" "$pdf_job_url" "$pdf_file_url"; do
        if [[ -n $resource ]]; then
            curl --silent --max-time 4 --output /dev/null -X DELETE \
                -H "Authorization: Bearer $token" "$resource" || true
        fi
    done
    rm -f "$response"
    rmdir "$scratch"
}
trap cleanup EXIT
trap 'fail "收到中断信号"' HUP INT TERM

request() {
    local expected=$1 result status
    shift
    result=$(curl --silent --show-error --connect-timeout 5 --max-time 15 --output "$response" \
        --write-out '%{http_code} %{content_type}' "$@") || fail '请求失败'
    status=${result%% *}
    media_type=${result#* }
    [[ $status == "$expected" ]] || fail "收到 HTTP $status，预期 $expected"
}

check_json() {
    jq -e "$1" "$response" >/dev/null || fail '响应内容不符合预期'
}

read_string() {
    jq -er "$1 | strings | select(length > 0)" "$response"
}

wait_for_job() {
    local url=$1 deadline=$((SECONDS + 180)) status
    while (( SECONDS < deadline )); do
        request 200 "${auth[@]}" "$url"
        status=$(read_string '.status') || fail '响应缺少任务状态'
        case "$status" in
            done) return ;;
            queued|running) sleep 1.5 ;;
            *) fail "任务状态为 $status" ;;
        esac
    done
    fail '等待任务超过 180 秒'
}

step=health
request 200 "$base_url/v1/health"
check_json '.ok == true and (.queues | has("cutout") and has("pdf")) and (.workers | has("cutout") and has("pdf"))'
ok

step='auth required'
request 401 "$base_url/v1/me/quota"
check_json '.error.code == "AUTH_REQUIRED"'
ok

if [[ $# -eq 1 ]]; then
    exit 0
fi

step=fixtures
repo=$(cd "$(dirname "$0")/../../.." && pwd) || fail '无法定位仓库目录'
image=${SMOKE_IMAGE_PATH:-$repo/output/playwright/portrait-closeup.jpg}
pdf=${SMOKE_PDF_PATH:-$repo/tmp/pdfs/cid-fonts.pdf}
[[ -f $image && -r $image ]] || fail "无法读取人像样图 $image"
[[ -f $pdf && -r $pdf ]] || fail "无法读取 PDF 样本 $pdf"

step='mock login'
request 200 -H 'Content-Type: application/json' \
    --data "{\"code\":\"smoke-$$-$(date +%s)\"}" "$base_url/v1/auth/login"
token=$(read_string '.token') || fail '响应缺少 token'
auth=(-H "Authorization: Bearer $token")
ok

step='cutout submit'
request 202 "${auth[@]}" -F "image=@\"$image\";type=image/jpeg" "$base_url/v1/cutout/jobs"
job_id=$(read_string '.jobId') || fail '响应缺少 jobId'
cutout_url="$base_url/v1/cutout/jobs/$job_id"
check_json '.status == "queued" and .position >= 1'
ok

step='cutout poll'
wait_for_job "$cutout_url"
ok

step='cutout download'
request 200 "${auth[@]}" "$cutout_url/mask"
[[ $media_type == image/png && -s $response ]] || fail '响应缺少 PNG 蒙版'
ok

step='cutout delete'
request 204 "${auth[@]}" -X DELETE "$cutout_url"
request 404 "${auth[@]}" "$cutout_url/mask"
check_json '.error.code == "JOB_NOT_FOUND"'
cutout_url=
ok

step='pdf upload'
request 201 "${auth[@]}" -F "file=@\"$pdf\";type=application/pdf" "$base_url/v1/pdf/files"
file_id=$(read_string '.fileId') || fail '响应缺少 fileId'
pdf_file_url="$base_url/v1/pdf/files/$file_id"
check_json '.encrypted == false and .pageCount >= 1'
ok

step='pdf submit'
request 202 "${auth[@]}" -H 'Content-Type: application/json' \
    --data '{"mode":"pages","format":"png","dpi":150,"pages":"1"}' "$pdf_file_url/jobs"
job_id=$(read_string '.jobId') || fail '响应缺少 jobId'
pdf_job_url="$base_url/v1/pdf/jobs/$job_id"
check_json '.total == 1 and .position >= 1'
ok

step='pdf poll'
wait_for_job "$pdf_job_url"
check_json '.done == 1 and .total == 1 and (.pages | length == 1 and .[0].page == 1 and .[0].bytes > 0)'
ok

step='pdf download'
request 200 "${auth[@]}" "$pdf_job_url/pages/1"
[[ $media_type == image/png && -s $response ]] || fail '响应缺少 PNG 页面'
ok

step='pdf job delete'
request 204 "${auth[@]}" -X DELETE "$pdf_job_url"
request 404 "${auth[@]}" "$pdf_job_url/pages/1"
check_json '.error.code == "JOB_NOT_FOUND"'
pdf_job_url=
ok

step='pdf file delete'
request 204 "${auth[@]}" -X DELETE "$pdf_file_url"
pdf_file_url=
ok

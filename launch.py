"""Double-click launcher; reuse a live service and allow its pages to own its lifetime."""
import fcntl
import json
import subprocess
import time
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent
URL = 'http://127.0.0.1:18765'


def service_info():
    try:
        with urllib.request.urlopen(URL + '/api/health', timeout=1) as response:
            return json.load(response)
    except (OSError, ValueError):
        return None


def ensure_service():
    # Two rapid launches must not spawn two copies or fight over the local port.
    with (ROOT / '.launch.lock').open('a') as lock:
        fcntl.flock(lock.fileno(), fcntl.LOCK_EX)
        process = None
        deadline = time.monotonic() + 60
        while time.monotonic() < deadline:
            info = service_info()
            if info:
                if info.get('app') != 'portrait-background-tool':
                    raise RuntimeError('工具端口被其他应用占用。')
                if info.get('lifecycleVersion') != 1:
                    raise RuntimeError('旧版服务尚未退出，请先停止旧版服务。')
                if not info.get('stopping'):
                    request = urllib.request.Request(URL + '/api/launch', data=b'', method='POST',
                        headers={'Origin': URL, 'X-Tool-Token': info['token']})
                    try:
                        with urllib.request.urlopen(request, timeout=2) as response:
                            if response.status == 200:
                                return
                    except OSError:
                        pass  # The last page may have closed during the launch handshake.
            elif process is None or process.poll() is not None:
                with (ROOT / 'server.log').open('ab') as log:
                    process = subprocess.Popen([str(ROOT / '.venv/bin/python'), str(ROOT / 'server.py')], cwd=ROOT,
                        stdout=log, stderr=log, stdin=subprocess.DEVNULL, start_new_session=True)
                # Give imports and socket binding time before deciding whether startup failed.
                for _ in range(20):
                    time.sleep(.15)
                    if service_info():
                        break
                    if process.poll() is not None:
                        raise RuntimeError('本地服务启动失败，请检查 server.log。')
            time.sleep(.25)
        raise RuntimeError('本地服务正在退出或无法启动，请稍后再试。')


def main():
    try:
        ensure_service()
        subprocess.run(['open', '-a', 'Safari', URL], check=True)
    except (RuntimeError, OSError, subprocess.CalledProcessError) as error:
        print(str(error))
        subprocess.run(['osascript', '-e', 'display dialog "人像工具暂时无法启动，请稍后再试。" buttons {"好"} default button 1'])
        raise SystemExit(1)


if __name__ == '__main__':
    main()

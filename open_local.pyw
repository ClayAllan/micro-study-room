"""Start an owner-only local Streamlit window using the installed GitHub CLI."""
import ctypes
from pathlib import Path
import os
import sys
import subprocess
import secrets
import time
import urllib.request

base = Path(__file__).resolve().parent
url = "http://127.0.0.1:8596/"
health = url + "_stcore/health"
def connected():
    try:
        with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(health, timeout=1) as r:
            return r.status == 200 and r.read(4) == b"ok"
    except OSError:
        return False

def start():
    if connected():
        os.startfile(url)
        return
    nonce = secrets.token_urlsafe(24)
    env = dict(os.environ, MICRO_ROOM_MODE="desktop", MICRO_ROOM_LAUNCH=nonce)
    deps=base.parent/"tmp"/"网页自习室_20261231"/"deps"
    if deps.is_dir():
        env["PYTHONPATH"]=str(deps)
    child = subprocess.Popen([sys.executable, "-B", "-m", "streamlit", "run", "app.py",
        "--server.address=127.0.0.1", "--server.port=8596", "--server.fileWatcherType=none"],
        env=env, cwd=base, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL, creationflags=subprocess.CREATE_NO_WINDOW)
    for _ in range(80):
        if child.poll() is not None:
            break
        if connected():
            os.startfile(url+"?open="+nonce)
            return
        time.sleep(.2)
    raise RuntimeError("Local service unavailable")

if __name__ == "__main__":
    try:
        start()
    except Exception:
        ctypes.windll.user32.MessageBoxW(0, "未能启动微机自习室。请检查本地依赖和 8596 端口。", "微机自习室", 48)

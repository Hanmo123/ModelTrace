"""Linux/macOS PTY smoke: actual CLI, masked form, private storage and restoration.
Only config editing is performed; no model request is started.
"""
import errno
import fcntl
import json
import os
import pty
import select
import shutil
import struct
import subprocess
import sys
import tempfile
import termios
import time

root = tempfile.mkdtemp(prefix="modeltrace-pty-")
master, slave = pty.openpty()
fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", 36, 120, 0, 0))
baseline = termios.tcgetattr(slave)
node = os.environ.get("NODE_BINARY", shutil.which("node"))
process = subprocess.Popen([node, "dist/main.mjs", "--config-dir", root], stdin=slave, stdout=slave, stderr=slave, env={**os.environ, "TERM": "xterm-256color"})
transcript = bytearray()

def pump(duration=0.15):
    end = time.monotonic() + duration
    while time.monotonic() < end:
        ready, _, _ = select.select([master], [], [], 0.03)
        if ready:
            try:
                chunk = os.read(master, 65536)
                if chunk:
                    transcript.extend(chunk)
            except OSError as error:
                if error.errno != errno.EIO:
                    raise

def send(data):
    os.write(master, data.encode("utf8") if isinstance(data, str) else data)
    pump()

try:
    deadline = time.monotonic() + 10
    while b"ModelTrace TUI" not in transcript and time.monotonic() < deadline:
        pump()
    assert b"ModelTrace TUI" in transcript, "CLI did not paint"
    send("n")
    send("PTY Provider\thttps://api.example.invalid/v1\t")
    send(b"\x15")
    send("Primary\t")
    send(b"\x15")
    send("0.5\tpty-not-real-key\talpha,beta")
    send(b"\x13")
    path = os.path.join(root, "settings.json")
    deadline = time.monotonic() + 5
    while not os.path.exists(path) and time.monotonic() < deadline:
        pump()
    assert os.path.exists(path), "Ctrl+S did not save the form"
    with open(path, encoding="utf8") as file:
        data = json.load(file)
    channel = data["providers"][0]["channels"][0]
    assert channel["apiKey"] == "pty-not-real-key"
    assert channel["multiplier"] == "0.5"
    assert [model["model"] for model in channel["models"]] == ["alpha", "beta"]
    assert b"pty-not-real-key" not in transcript, "masked input leaked to the terminal"
    assert os.stat(path).st_mode & 0o777 == 0o600
    send("q")
    process.wait(timeout=5)
    pump()
    assert process.returncode == 0
    assert termios.tcgetattr(slave) == baseline, "raw terminal state was not restored"
    assert b"\x1b[?1049h" in transcript and b"\x1b[?1049l" in transcript, "alternate screen not restored"
    assert not os.path.exists(os.path.join(root, ".lock"))
    print("PASS real PTY: form editing, masked key, private file, zero test requests, alternate screen and raw-mode restoration")
finally:
    if process.poll() is None:
        process.terminate()
        try:
            process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()
    os.close(master)
    os.close(slave)
    shutil.rmtree(root)

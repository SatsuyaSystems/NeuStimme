"""Aufruf: python3 work/test_api.py http://127.0.0.1:7860"""
import http.client
import io
import json
import math
import struct
import sys
import uuid
import wave
from urllib.parse import quote, urlsplit


origin = sys.argv[1].rstrip("/")
base = urlsplit(origin)
if (base.scheme != "http" or base.hostname not in ("127.0.0.1", "localhost", "::1")
        or base.path or base.query or base.fragment or base.username is not None):
    raise SystemExit("Bitte eine lokale HTTP-Adresse ohne Pfad angeben.")


def call(method, path, body=b"", mime=None, *, reject=False, status=None,
         token=True, source=origin, extra=None):
    headers = {"Origin": source, **(extra or {})}
    if token and method != "GET":
        headers["X-Neustimme"] = "1"
    if mime:
        headers["Content-Type"] = mime
    conn = http.client.HTTPConnection(base.hostname, base.port, timeout=15)
    try:
        conn.request(method, path, body, headers)
        res = conn.getresponse()
        data = res.read()
        check = (method, path, res.status, data[:180])
        if reject:
            assert 400 <= res.status < 500, check
            msg = json.loads(data)["error"]
            assert isinstance(msg, str) and msg.strip(), check
            return
        if status:
            assert res.status == status, check
            return data, res.headers
        assert res.status in (200, 201), check
        return json.loads(data)
    finally:
        conn.close()


def upload(name, transcript, audio, **options):
    mark = uuid.uuid4().hex
    body = (
        f'--{mark}\r\nContent-Disposition: form-data; name="name"\r\n\r\n{name}\r\n'
        f'--{mark}\r\nContent-Disposition: form-data; name="transcript"\r\n\r\n{transcript}\r\n'
        f'--{mark}\r\nContent-Disposition: form-data; name="file"; filename="ton.wav"\r\n'
        'Content-Type: audio/wav\r\n\r\n'
    ).encode() + audio + f"\r\n--{mark}--\r\n".encode()
    return call("POST", "/api/voices", body, f"multipart/form-data; boundary={mark}", **options)


def tone(seconds):
    rate = 16000
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wav:
        wav.setparams((1, 2, rate, 0, "NONE", ""))
        period = struct.pack("<160h", *(int(8000 * math.sin(i * math.pi / 80)) for i in range(160)))
        wav.writeframes(period * round(100 * seconds))
    return buf.getvalue()


state = call("GET", "/api/state")
assert isinstance(state["ready"], bool) and isinstance(state["busy"], bool)
assert isinstance(state["device"], str) and isinstance(state["free_mb"], (int, float, type(None)))
assert isinstance(state["voices"], list) and isinstance(state["clips"], list)
assert [m["name"] for m in state["models"]]==["Q4_K_M","Q5_K_M","Q6_K","Q8_0","F16"]
for name in ("../file", "custom", None):
    payload = json.dumps({"action":"download", "name":name}).encode()
    call("POST","/api/models",payload,"application/json",reject=True)
assert call("GET","/api/models")["download"]==state["download"]
assert call("GET","/api/music")["profiles"]==state["music"]["profiles"]
assert [item["id"] for item in state["music"]["profiles"]]==[
    "flash","flash-int4","flash-int8","flash-bf16","step-turbo","yue2"]
for invalid in ({"action":"install","id":"../flash"}, {"action":"download","id":"flash"}, []):
    call("POST","/api/music",json.dumps(invalid).encode(),"application/json",reject=True)
call("POST","/api/music",b'{"action":"stop"}',"application/json",reject=True,token=False)
call("POST","/api/music",b'{"action":"unload"}',"application/json",reject=True,token=False)
unloaded, _ = call("POST","/api/music",b'{"action":"unload"}',"application/json",status=202)
assert json.loads(unloaded)["resident"] is None
for invalid in ({"model":"acemusic-api"}, {"model":"yue2","settings":{"duration":361}},
                {"settings":{"performance":"fast"}},
                {"settings":{"depth":4}},{"settings":{"staged":"yes"}},{"voice":"../test"}):
    body = dict(id=uuid.uuid4().hex,kind="music",text="Test",**invalid)
    call("POST","/api/jobs",json.dumps(body).encode(),"application/json",reject=True)
call("GET","/audio/clips/"+uuid.uuid4().hex+".unknown.wav",reject=True)
assert "loaded" in state["engine"]
call("POST","/api/unload",b"{}","application/json",token=False,reject=True)
call("GET","/api/live/"+uuid.uuid4().hex,reject=True)
call("POST","/api/jobs",json.dumps(dict(id=uuid.uuid4().hex,text="Test",mode="auto",
     playback="unknown")).encode(),"application/json",reject=True)
audio = tone(2)
label = "Prüfton " + uuid.uuid4().hex[:12]
words = "Zwei Sekunden für den Audiotest."
item = upload(label, words, audio)
key = item["id"]
endpoint = "/api/voices/" + quote(key, safe="")
try:
    assert item["name"] == label and item["transcript"] == words
    assert abs(item["seconds"] - 2) < 0.02
    assert any(v["id"] == key for v in call("GET", "/api/state")["voices"])
    url = item["url"].removeprefix(origin)
    assert url.startswith("/") and not url.startswith("//")
    full, headers = call("GET", url, status=200)
    assert headers.get_content_type().startswith("audio/") and full.startswith(b"RIFF")
    part, headers = call("GET", url, status=206, extra={"Range": "bytes=0-127"})
    assert part == full[:128] and headers["Content-Range"] == f"bytes 0-127/{len(full)}"
    copy, headers = call("GET", url + "?download=1", status=200)
    assert copy == full and headers.get_content_disposition() == "attachment"
    call("DELETE", endpoint, token=False, reject=True)
    call("DELETE", endpoint, source="https://fremd.invalid", reject=True)
    assert any(v["id"] == key for v in call("GET", "/api/state")["voices"])
finally:
    deleted = call("DELETE", endpoint)
    assert deleted["ok"] is True
assert all(v["id"] != key for v in call("GET", "/api/state")["voices"])
call("GET", url, reject=True)
for name, text, file in [
    ("x" * 61, words, audio), (label, "x" * 1201, audio), (label, "", audio),
    (label, words, tone(0.5)), (label, words, tone(61)), (label, words, b"kein WAV"),
]:
    upload(name, text, file, reject=True)
call("POST", "/api/generate", b"{", "application/json", reject=True)
missing = {"text": "Test.", "voice": key, "emotion": "", "mode": "auto"}
call("POST", "/api/generate", json.dumps(missing).encode(), "application/json", reject=True)
print("OK – Status, Stimmen, Wiedergabe, Range, Download, Zugriffsschutz und Fehlerfälle")

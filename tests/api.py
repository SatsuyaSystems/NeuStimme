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

effects = call("GET", "/api/sfx")
assert isinstance(state["total_mb"], (int, type(None)))
assert effects["profiles"] == state["sfx"]["profiles"]
assert [item["id"] for item in effects["profiles"]] == ["small-q8", "small-f16", "medium-q8", "medium-f16"]
assert all(item["size"] > 0 and 0 < item["min_free_mib"] < item["target_gib"]*1024 and isinstance(item["installed"], bool)
           for item in effects["profiles"])
for action in ({"action":"install", "id":"../model"}, {"action":"download"}, {"action":"pause", "id":"x"}, []):
    call("POST", "/api/sfx", json.dumps(action).encode(), "application/json", status=400)
call("POST", "/api/sfx", b'{"action":"pause"}', "application/json", token=False, status=403)
call("POST", "/api/sfx", b'{}', "application/json", source="https://fremd.invalid", status=403)
for invalid in ({"model":"../test"}, {"voice":uuid.uuid4().hex}, {"settings":{"loop":"yes"}},
                {"settings":{"duration":121}}, {"settings":{"steps":-1}}, {"settings":{"device":"custom"}}):
    body = dict(id=uuid.uuid4().hex, kind="sfx", text="Wind", **invalid)
    call("POST", "/api/jobs", json.dumps(body).encode(), "application/json", status=400)

projects = "/api/projects"
project_id = uuid.uuid4().hex
project_url = projects + "/" + project_id
lane = dict(name="Sprache", kind="speech", mute=False, solo=False, volume=90, pan=-10, clips=[])
draft = dict(id=project_id, name="Prüfmix " + project_id[:12], revision=0, duck=True, tracks=[lane])
payload = json.dumps(draft).encode()
call("POST", projects, payload, "application/json", token=False, status=403)
saved = call("POST", projects, payload, "application/json")
try:
    assert saved["revision"] == 1 and saved["tracks"] == [lane]
    assert call("GET", project_url) == saved
    assert any(p["id"] == project_id and p["name"] == draft["name"]
               for p in call("GET", projects)["projects"])
    edit = json.dumps(dict(saved, duck=False)).encode()
    updated = call("POST", projects, edit, "application/json")
    assert updated["revision"] == 2 and updated["duck"] is False
    call("POST", projects, edit, "application/json", status=409)
    call("DELETE", project_url, token=False, status=403)
    assert call("GET", project_url) == updated
finally:
    deleted = call("DELETE", project_url)
    assert deleted["ok"] is True
call("GET", project_url, status=404)

mix = io.BytesIO()
with wave.open(mix, "wb") as wav:
    wav.setparams((2, 2, 48000, 0, "NONE", ""))
    wav.writeframes((struct.pack("<hh", 4200, -2100) + bytes(12)) * 1200)
imports = []
try:
    headers = {"X-Neustimme-Name": quote("Prüfung 1 + 2")}
    for path, model in [("/api/music/import", "recording"), ("/api/layers", "layers")]:
        call("POST", path, b"x", "audio/wav", token=False, status=403)
        call("POST", path, mix.getvalue(), "audio/wav", status=400)
        for invalid in [tone(.1), mix.getvalue()[:-1], mix.getvalue()+b"!!"]:
            call("POST", path, invalid, "audio/wav", extra=headers, status=400)
        clip = call("POST", path, mix.getvalue(), "audio/wav", extra=headers)
        imports.append(clip)
        assert clip["model"] == model and clip["name"] == "Prüfung 1 + 2"
        assert clip["bits"] == 16 and clip["seconds"] == .1
        assert call("GET", clip["url"], status=200)[0] == mix.getvalue()
    music, layers = imports
    for wrong in [layers["id"], uuid.uuid4().hex]:
        call("POST", "/api/music/master/"+wrong, mix.getvalue(), "audio/wav", extra=headers, status=404)
    master = call("POST", "/api/music/master/"+music["id"], mix.getvalue(), "audio/wav", extra=headers)
    imports.append(master)
    assert master["settings"]["original"] == music["id"] and master["id"] != music["id"]
    assert call("GET", music["url"], status=200)[0] == mix.getvalue()
finally:
    for clip in imports:
        call("DELETE", "/api/clips/"+clip["id"])

for fmt, mime, signature in [("flac", "audio/flac", b"fLaC"), ("mp3", "audio/mpeg", b"\xff\xfb")]:
    path = "/api/mix/" + fmt
    call("POST", path, b"x", "audio/wav", token=False, status=403)
    call("POST", path, b"invalid", "audio/wav", status=400)
    data, headers = call("POST", path, mix.getvalue(), "audio/wav", status=200)
    assert headers.get_content_type() == mime and data.startswith(signature)
    assert int(headers["Content-Length"]) == len(data)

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
print("OK – Status, Stimmen, Soundeffekte, Studioprojekte, MP3, FLAC, Wiedergabe, Range, Download, Zugriffsschutz und Fehlerfälle")

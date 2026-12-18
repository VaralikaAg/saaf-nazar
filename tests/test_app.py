import base64
import json
import time
import urllib.request

import cv2
import numpy as np
import pytest
from scene import FAR, H, NEAR, W, degrade, scene
import local_aws

app = local_aws.start("admin")


def call(method, path, key="", body=b"", kind="application/json"):
    raw = json.dumps(body).encode() if isinstance(body, dict) else body
    out = app.api({"requestContext": {"http": {"method": method}}, "rawPath": path, "isBase64Encoded": True,
                   "headers": {"x-key": key, "content-type": kind}, "body": base64.b64encode(raw).decode()}, None)
    return out["statusCode"], json.loads(out["body"])


def jpeg(img):
    return cv2.imencode(".jpg", img, [cv2.IMWRITE_JPEG_QUALITY, 85])[1].tobytes()


def camera(site, name="Gate 2"):
    owner = app.token("owner", site)
    code, cam = call("POST", "/cameras", owner, {"site": site, "name": name})
    assert code == 200
    cam["owner"] = owner
    code, _ = call("PUT", f"/cameras/{cam['id']}/reference", cam["key"], {
        "picture": base64.b64encode(jpeg(scene())).decode(), "boxes": {"near": NEAR, "far": FAR}})
    assert code == 200
    return cam


def frames(cam, img, n=3):
    for _ in range(n):
        code, out = call("POST", f"/cameras/{cam['id']}/frames", cam["key"], jpeg(img), "image/jpeg")
        assert code == 200, out
    return out


MIST = degrade(scene(), "mist", 0.4)


def clip():
    import tempfile, vision
    with tempfile.NamedTemporaryFile(suffix=".mp4") as f:
        w = vision.writer(f.name, (W, H))
        for i in range(20):
            w.stdin.write(degrade(scene(100 + 10 * i), "mist", 0.4, i).tobytes())
        w.stdin.close(), w.wait()
        return open(f.name, "rb").read()


def upload(post, data):
    edge = b"----x"
    parts = b"".join(b"--" + edge + f'\r\nContent-Disposition: form-data; name="{k}"\r\n\r\n{v}\r\n'.encode()
                     for k, v in post["fields"].items())
    parts += b"--" + edge + b'\r\nContent-Disposition: form-data; name="file"; filename="c"\r\n\r\n' + data + b"\r\n--" + edge + b"--\r\n"
    urllib.request.urlopen(urllib.request.Request(post["url"], parts, {"content-type": "multipart/form-data; boundary=----x"}))


def test_whole_incident():
    cam, start = camera("society"), len(local_aws.sent)
    assert frames(cam, scene(), 1)["next"] == 60
    assert frames(cam, MIST, 2)["incident"] is None  # two bad pictures are not enough
    out = frames(cam, MIST, 5)
    incident = out["incident"]
    assert out["state"] == "lens" and incident
    assert len(local_aws.sent) == start + 1 and "Wipe the lens" in local_aws.sent[-1]["text"]  # told once, not five times

    code, post = call("POST", f"/incidents/{incident}/clips", cam["key"], {"start": 1_797_500_000_000})
    assert code == 200
    upload(post, clip())
    assert call("POST", f"/incidents/{incident}/clips/done", cam["key"])[0] == 409  # still open
    assert frames(cam, scene())["incident"] is None
    assert "Can see again" in local_aws.sent[-1]["text"]
    assert call("POST", f"/incidents/{incident}/clips/done", cam["key"])[0] == 200
    for _ in range(100):
        site = call("GET", "/sites/society", cam["view_token"])[1]
        if site["incidents"][0]["video"] == "ready":
            break
        time.sleep(0.2)
    done = site["incidents"][0]
    assert done["video"] == "ready" and done["recovered"] > 90 and len(done["sha256"]) == 1
    assert urllib.request.urlopen(done["clean_url"]).read()[4:8] == b"ftyp"
    assert call("POST", f"/incidents/{incident}/clips", cam["key"], {"start": 1})[0] == 409


def test_unreadable_clip_is_reported_and_kept():
    cam = camera("broken")
    incident = frames(cam, MIST)["incident"]
    upload(call("POST", f"/incidents/{incident}/clips", cam["key"], {"start": 5})[1], b"not a video")
    frames(cam, scene())
    with pytest.raises(ValueError):
        app.clean({"incident": incident}, None)
    seen = call("GET", "/sites/broken", cam["view_token"])[1]["incidents"][0]
    assert seen["video"] == "failed" and len(seen["clips"]) == 1
    assert "could not be enhanced" in local_aws.sent[-1]["text"]


def incident_of(cam):
    return app.get(app.incident_key(app.get(app.camera_key(cam["id"]))["incident"]))


def test_even_mist_on_two_cameras_says_wipe_once():
    a, b = camera("two", "A"), camera("two", "B")
    assert frames(a, MIST)["state"] == "lens"
    assert local_aws.sent[-1]["text"].endswith("Wipe the lens.")
    assert frames(b, MIST)["state"] == "lens"
    assert "Wipe once. If it stays white, go and stand there." in local_aws.sent[-1]["text"]
    start = len(local_aws.sent)
    frames(a, MIST, 2)
    assert len(local_aws.sent) == start  # the other camera must be losing its view for three pictures too
    frames(a, MIST, 5)
    assert len(local_aws.sent) == start + 1 and "Wipe once" in local_aws.sent[-1]["text"]  # the first answer is corrected, once
    assert incident_of(a)["cause"] == "lens" and incident_of(a)["action"] == "wipe_first"
    assert len(call("GET", "/sites/two", a["view_token"])[1]["incidents"]) == 2


def test_fog_stays_fog_and_a_cobweb_is_not_corrected(monkeypatch):
    a, b = camera("web", "A"), camera("web", "B")
    monkeypatch.setattr(app, "second_opinion", lambda *_: "cobweb")
    frames(a, MIST)
    assert "Remove the cobweb" in local_aws.sent[-1]["text"]
    assert frames(b, degrade(scene(), "fog", 70))["state"] == "fog"
    start = len(local_aws.sent)
    frames(a, MIST, 5)
    assert len(local_aws.sent) == start


def fail_once(monkeypatch):
    def publish(*_):
        monkeypatch.setattr(app, "publish", real)
        raise RuntimeError("SNS is down")
    real = app.publish
    monkeypatch.setattr(app, "publish", publish)


def tick_after(monkeypatch, seconds):
    """Runs the minute check that much later. Returns the messages it sent."""
    start, real = len(local_aws.sent), time.time
    monkeypatch.setattr(app, "now", lambda: int((real() + seconds) * 1000))
    app.tick(None, None)
    monkeypatch.setattr(app, "now", lambda: int(real() * 1000))
    return local_aws.sent[start:]


def test_failed_messages_are_sent_by_the_minute_check(monkeypatch):
    cam, fog = camera("lost"), degrade(scene(), "fog", 70)
    mine = lambda seconds: [m["text"] for m in tick_after(monkeypatch, seconds) if cam["id"] in m["incident"]]
    for img, words in ((MIST, "Wipe the lens"), (fog, "It is fog"), (scene(), "Can see again")):
        frames(cam, img, 2)
        fail_once(monkeypatch)
        with pytest.raises(RuntimeError):
            frames(cam, img, 1)
        assert mine(20) == []  # the request that failed could still be running
        fail_once(monkeypatch)
        assert mine(60) == []  # fails again, so it must stay waiting
        got = mine(115)
        assert len(got) == 1 and words in got[0]
        assert mine(170) == []
        if img is MIST:
            incident = incident_of(cam)["id"]
            assert call("POST", f"/incidents/{incident}/ack", cam["site_token"])[0] == 200
        elif img is fog:
            item = incident_of(cam)
            assert item["acked"] is None and [p[0] for p in item["past"]] == ["lens"]  # a new cause needs a new answer


def test_failed_picture_still_sends_the_alert(monkeypatch):
    cam, real = camera("nophoto"), app.put_file
    def put_file(key, *rest):
        if key.startswith("incidents/"):
            raise RuntimeError("S3 is down")
        real(key, *rest)
    monkeypatch.setattr(app, "put_file", put_file)
    with pytest.raises(RuntimeError):
        frames(cam, MIST)
    assert [m["photo"] for m in tick_after(monkeypatch, 60) if cam["id"] in m["incident"]] == [None]


def test_failed_repeat_is_sent_later_and_two_checks_send_one(monkeypatch):
    cam = camera("again")
    frames(cam, MIST)
    key = app.incident_key(incident_of(cam)["id"])
    later = app.now() + 6 * 60_000
    fail_once(monkeypatch)
    with pytest.raises(RuntimeError):
        app.check(app.get(key), later)
    waiting, start = app.get(key), len(local_aws.sent)
    app.check(waiting, later + 60_000)
    app.check(waiting, later + 60_000)  # a second check that read the same record
    assert [m["text"][:13] for m in local_aws.sent[start:]] == ["Still waiting"]


def test_silent_camera_and_repeat_alert():
    cam = camera("quiet")
    frames(cam, scene(), 1)
    real = app.now
    try:
        app.now = lambda: real() + 4 * 60_000
        app.tick(None, None)
        assert "No picture is arriving" in local_aws.sent[-1]["text"]
        app.now = lambda: real() + 10 * 60_000
        app.tick(None, None)
        n = [m for m in local_aws.sent if m["text"].startswith("Still waiting") and cam["id"] in m["incident"]]
        app.tick(None, None)
        assert len(n) == 1 == len([m for m in local_aws.sent if m["text"].startswith("Still waiting") and cam["id"] in m["incident"]])
    finally:
        app.now = real
    assert frames(cam, scene())["state"] == "clear"


def test_report():
    a, b = camera("rep", "A"), camera("rep", "B")
    for c in (a, b):
        frames(c, scene(), 1)
    noon = 1_797_489_000_000  # 17 Dec 2026, 12:00 in India
    minute = 60_000
    def add(cam, opened, closed, cause, **more):
        i = f"{opened}-{cam['id']}"
        app.table.put_item(Item=app.incident_key(i) | {"id": i, "camera": cam["id"], "opened": opened, "closed": closed, "cause": cause} | more)
    # A: called mist for 5 minutes, then fog for 20, straddling noon; B: fog at the same time, so it counts once for the site
    add(a, noon - 15 * minute, noon + 10 * minute, "fog", past=[["lens", noon - 10 * minute]], response=4 * minute)
    add(b, noon - 10 * minute, noon + 5 * minute, "fog")
    add(b, noon - 9 * app.DAY, noon - 9 * app.DAY + minute, "fog")  # too old
    real = app.now
    try:
        app.now = lambda: noon + 60 * minute
        code, out = call("GET", "/sites/rep/report", a["view_token"])
    finally:
        app.now = real
    assert code == 200 and len(out["nights"]) == 7
    assert [n["fog"] / minute for n in out["nights"]][-2:] == [10, 10] and out["nights"][-1]["start"] == noon
    first, second = out["cameras"]
    assert (first["name"], first["lens"] / minute, first["fog"] / minute, first["times"], first["response"] / minute) == ("A", 5, 20, 1, 4)
    assert (second["fog"] / minute, second["times"], second["answered"], second["response"]) == (15, 1, 0, None)
    assert call("GET", "/sites/rep/report", a["key"])[0] == 403
    try:  # one camera's own report: only its fog counts
        app.now = lambda: noon + 60 * minute
        code, out = call("GET", f"/sites/rep/report/{b['id']}", a["view_token"])
    finally:
        app.now = real
    assert code == 200 and out["camera"] == "B" and [c["name"] for c in out["cameras"]] == ["B"]
    assert [n["fog"] / minute for n in out["nights"]][-2:] == [10, 5]
    assert call("GET", "/sites/rep/report/rep-nope", a["view_token"])[0] == 404


def test_keys_are_checked():
    a, b = camera("one"), camera("other")
    assert call("POST", "/cameras", "wrong", {"site": "x", "name": "y"})[0] == 403
    assert call("POST", f"/cameras/{a['id']}/frames", b["key"], jpeg(scene()), "image/jpeg")[0] == 403
    assert call("GET", "/sites/one", b["site_token"])[0] == 403
    incident = frames(a, MIST)["incident"]
    assert call("POST", f"/incidents/{incident}/ack", a["view_token"])[0] == 403
    assert call("POST", f"/incidents/{incident}/ack", a["site_token"])[0] == 200
    assert call("POST", f"/incidents/{incident}/clips", b["key"], {"start": 5})[0] == 403


def test_bad_input():
    cam = camera("bad")
    assert call("POST", f"/cameras/{cam['id']}/frames", cam["key"], b"GIF89a", "image/jpeg")[0] == 400
    plain = base64.b64encode(jpeg(np.full((H, W, 3), 120, np.uint8))).decode()
    code, out = call("PUT", f"/cameras/{cam['id']}/reference", cam["key"], {"picture": plain, "boxes": {"near": NEAR, "far": FAR}})
    assert code == 400 and "too plain" in out["error"]
    assert call("POST", "/cameras", "admin", b"[1]")[0] == 400
    assert app.api({"requestContext": {"http": {"method": "OPTIONS"}}, "rawPath": "/cameras", "headers": {}}, None)["statusCode"] == 204
    assert call("POST", "/cameras", "admin", b"[" * 200_000)[0] == 400
    huge = jpeg(np.zeros((6000, 6000, 3), np.uint8))
    assert call("POST", f"/cameras/{cam['id']}/frames", cam["key"], huge, "image/jpeg")[0] == 400


def test_actions():
    assert app.pick_action("lens", None) == "lens"
    assert app.pick_action("lens", "droplets") == "lens"
    assert app.pick_action("lens", "cobweb") == "cobweb"
    assert app.pick_action("lens", "object_in_front") == "unclear"
    assert app.pick_action("fog", "dirt") == "fog"
    for opinion in (None, "condensation", "fog", "unsure"):
        assert app.pick_action("wipe_first", opinion) == "wipe_first"
    assert app.pick_action("wipe_first", "cobweb") == "cobweb"
    assert app.pick_action("wipe_first", "covered") == "covered"


def test_telegram_falls_back_to_text(monkeypatch):
    tried = []
    monkeypatch.setattr(app, "telegram", lambda method, data: tried.append((method, data)) or method == "sendMessage")
    data = {"incident": "1-society-ab12", "photo": "incidents/x.jpg", "text": "Wipe the lens."}
    app.notify({"Records": [{"Sns": {"Message": json.dumps(data)}}]}, None)
    assert [m for m, _ in tried] == ["sendPhoto", "sendMessage"] and tried[1][1]["text"] == "Wipe the lens."
    monkeypatch.setattr(app, "telegram", lambda *a: False)
    with pytest.raises(RuntimeError):  # so that SNS tries again
        app.notify({"Records": [{"Sns": {"Message": json.dumps(data)}}]}, None)


def test_society_login_and_dashboard():
    code, me = call("POST", "/sites", "", {"name": "Rose Court", "password": "fog-season-1"})
    assert code == 200 and me["site"] == "rose-court"
    assert call("POST", "/sites", "", {"name": "Rose Court", "password": "another-one"})[0] == 409
    assert call("POST", "/sites", "", {"name": "Lily", "password": "short"})[0] == 400
    assert call("POST", "/login", body={"site": "Rose Court", "password": "nope-nope"})[0] == 403
    assert call("POST", "/login", body={"site": "Nowhere", "password": "fog-season-1"})[0] == 403
    code, again = call("POST", "/login", body={"site": "rose court", "password": "fog-season-1"})
    assert code == 200 and again["token"] == me["token"] and again["name"] == "Rose Court"
    code, cam = call("POST", "/cameras", me["token"], {"site": "rose-court", "name": "Back gate"})
    assert code == 200
    assert call("POST", "/cameras", me["token"], {"site": "other", "name": "x"})[0] == 403  # only its own society
    code, page = call("GET", "/sites/rose-court", me["token"])
    assert page["owner"] and page["can_act"] and page["name"] == "Rose Court" and page["cameras"][0]["key"] == cam["key"]
    code, duty = call("GET", "/sites/rose-court", page["duty_token"])
    assert not duty["owner"] and "key" not in duty["cameras"][0] and "duty_token" not in duty


def test_removed_camera_stops_everything():
    code, me = call("POST", "/sites", "", {"name": "Tulip", "password": "fog-season-1"})
    cam = camera("tulip")
    frames(cam, MIST)
    open_id = call("GET", "/sites/tulip", me["token"])[1]["cameras"][0]["incident"]
    assert call("DELETE", f"/cameras/{cam['id']}", cam["site_token"])[0] == 403  # the duty link cannot remove it
    assert call("DELETE", f"/cameras/{cam['id']}", me["token"])[0] == 200
    item = app.get(app.incident_key(open_id))
    assert item["closed"] and item["video"] == "none" and not item.get("pending")
    assert call("POST", f"/cameras/{cam['id']}/frames", cam["key"], jpeg(scene()), "image/jpeg")[0] == 404
    assert call("GET", "/sites/tulip", me["token"])[1]["cameras"] == []
    assert call("GET", "/sites/tulip/report", me["token"])[0] == 200
    sent = len(local_aws.sent)
    app.tick(None, None)
    assert len(local_aws.sent) == sent


def test_live_video_calls_and_nothing_kept():
    cam = camera("live")
    cid, view = cam["id"], cam["view_token"]
    assert frames(cam, scene(), 3)["next"] == 60
    kept = lambda: sum(o["Key"].endswith(".jpg") for o in app.s3.list_objects_v2(Bucket=app.BUCKET).get("Contents", [])
                       if "references/" not in o["Key"] and cid in o["Key"])
    assert kept() == 0  # a clear view is never stored
    offer = {"offer": "v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\n"}
    assert call("POST", f"/cameras/{cid}/calls", "wrong", offer)[0] == 403
    assert call("POST", f"/cameras/{cid}/calls", view, {"offer": "<script>"})[0] == 400
    assert call("GET", f"/cameras/{cid}/ice", view)[1]["ice"]
    code, out = call("POST", f"/cameras/{cid}/calls", view, offer)
    assert code == 200
    call_id = out["call"]
    assert call("GET", f"/cameras/{cid}/calls", view)[0] == 403  # only the camera's own phone sees the calls
    code, out = call("GET", f"/cameras/{cid}/calls", cam["key"])
    assert [c["call"] for c in out["calls"]] == [call_id] and out["ice"]
    assert call("GET", f"/cameras/{cid}/calls/{call_id}", view)[1]["answer"] is None
    answer = {"answer": "v=0\r\no=- 3 4 IN IP4 127.0.0.1\r\n"}
    assert call("POST", f"/cameras/{cid}/calls/{call_id}/answer", view, answer)[0] == 403
    assert call("POST", f"/cameras/{cid}/calls/{call_id}/answer", cam["key"], answer)[0] == 200
    assert call("POST", f"/cameras/{cid}/calls/{call_id}/answer", cam["key"], answer)[0] == 409  # answered once
    assert call("GET", f"/cameras/{cid}/calls/{call_id}", view)[1]["answer"] == answer["answer"]
    assert call("GET", f"/cameras/{cid}/calls", cam["key"])[1]["calls"] == []
    for _ in range(app.MAX_CALLS - 1):
        assert call("POST", f"/cameras/{cid}/calls", view, offer)[0] == 200
    assert call("POST", f"/cameras/{cid}/calls", view, offer)[0] == 429  # a few at a time
    assert call("POST", "/cameras/live-nothere/calls", app.token("view", "live"), offer)[0] == 404
    frames(cam, MIST, 3)
    assert kept() == 1  # what shows a problem is kept, as the incident's evidence
    shown = [c for c in call("GET", "/sites/live", view)[1]["cameras"] if c["id"] == cid][0]
    assert shown["picture_kind"] == "problem" and shown["picture_at"]


def test_password_guessing_is_stopped():
    assert call("POST", "/sites", "", {"name": "Guess Me", "password": "right-password"})[0] == 200
    for _ in range(app.MAX_FAILS):
        assert call("POST", "/login", "", {"site": "guess-me", "password": "wrong-password"})[0] == 403
    assert call("POST", "/login", "", {"site": "guess-me", "password": "right-password"})[0] == 429  # even the right one waits


def test_open_sign_up_and_camera_cap():
    code, out = call("POST", "/sites", "", {"name": "Open Door", "password": "open-door-1"})
    assert code == 200 and out["site"] == "open-door"
    for n in range(app.MAX_CAMERAS):
        assert call("POST", "/cameras", out["token"], {"site": "open-door", "name": f"Gate {n}"})[0] == 200
        if n == 0:
            assert call("POST", "/cameras", out["token"], {"site": "open-door", "name": " gate 0"})[0] == 409  # already used
    assert call("POST", "/cameras", out["token"], {"site": "open-door", "name": "One more"})[0] == 409


def test_society_named_in_hindi():
    ids = []
    for name in ("टावर 1", "सेक्टर 1"):
        code, out = call("POST", "/sites", "", {"name": name, "password": "hindi-name-1"})
        assert code == 200 and out["name"] == name
        assert call("POST", "/login", "", {"site": f" {name} ", "password": "hindi-name-1"})[1]["site"] == out["site"]
        assert call("POST", "/cameras", out["token"], {"site": out["site"], "name": "गेट"})[0] == 200
        ids.append(out["site"])
    assert ids[0] != ids[1]
    assert call("POST", "/sites", "", {"name": "!!!", "password": "hindi-name-1"})[0] == 400
    assert app.slug("Green Park Society") == "green-park-society"  # names already in use keep their id


def test_removed_camera_still_gets_its_last_video(monkeypatch):
    made = []
    monkeypatch.setattr(app, "start_clean", made.append)  # the cleaner starts only after the camera is gone
    cam = camera("leaving")
    incident = frames(cam, MIST)["incident"]
    post = call("POST", f"/incidents/{incident}/clips", cam["key"], {"start": app.now()})[1]
    upload(post, clip())
    frames(cam, scene())
    assert call("POST", f"/incidents/{incident}/clips/done", cam["key"])[0] == 200 and made == [incident]
    assert call("DELETE", f"/cameras/{cam['id']}", cam["owner"])[0] == 200
    app.clean({"incident": incident}, None)
    assert call("GET", "/sites/leaving", cam["view_token"])[1]["incidents"][0]["video"] == "ready"


def test_video_is_cleaned_against_the_picture_from_when_it_started(monkeypatch):
    monkeypatch.setattr(app, "start_clean", lambda _: None)
    cam = camera("retake")
    old = app.get(app.camera_key(cam["id"]))["reference"]
    incident = frames(cam, MIST)["incident"]
    time.sleep(0.01)
    assert call("PUT", f"/cameras/{cam['id']}/reference", cam["key"], {
        "picture": base64.b64encode(jpeg(scene(5))).decode(), "boxes": {"near": NEAR, "far": FAR}})[0] == 200
    assert app.get(app.camera_key(cam["id"]))["reference"] != old
    assert app.get(app.incident_key(incident))["reference"] == old


def test_removing_a_camera_as_its_incident_opens(monkeypatch):
    cam, real = camera("race"), app.get
    def slow(key):  # the view goes bad between reading the camera and removing it
        item = real(key)
        if key["sk"].startswith("CAM#") and not item.get("incident"):
            monkeypatch.setattr(app, "get", real)
            frames(cam, MIST)
        return item
    monkeypatch.setattr(app, "get", slow)
    assert call("DELETE", f"/cameras/{cam['id']}", cam["owner"])[0] == 200
    monkeypatch.setattr(app, "get", real)
    assert all(i["closed"] for i in call("GET", "/sites/race", cam["view_token"])[1]["incidents"])
    assert call("DELETE", f"/cameras/{cam['id']}", cam["owner"])[0] == 404  # already gone


def test_hostile_input():
    cam = camera("hostile")
    me = cam["owner"]
    for name in ("", "   ", "\n\t", "\ud800"):
        assert call("POST", "/cameras", me, {"site": "hostile", "name": name})[0] == 400, repr(name)
    code, made = call("POST", "/cameras", me, {"site": "hostile", "name": "Gate\n\nCall 999  now"})
    assert code == 200
    assert "Gate Call 999 now" in [c["name"] for c in call("GET", "/sites/hostile", me)[1]["cameras"]]  # cannot fake extra lines in an alert
    path, pic = f"/cameras/{cam['id']}", base64.b64encode(jpeg(scene())).decode()
    for boxes in (None, [], {}, {"near": NEAR}, {"near": [0, 0, 0, 0], "far": FAR}, {"near": [2, 2, 2, 2], "far": FAR},
                  {"near": ["nan"] * 4, "far": FAR}, {"near": [1e999] * 4, "far": FAR}, {"near": "abcd", "far": FAR}, {"near": [0.1], "far": FAR}):
        assert call("PUT", path + "/reference", cam["key"], {"picture": pic, "boxes": boxes})[0] == 400, boxes
    for picture in (None, 5, "", "!!", base64.b64encode(b"\xff\xd8junk").decode(), base64.b64encode(b"GIF89a").decode()):
        assert call("PUT", path + "/reference", cam["key"], {"picture": picture, "boxes": {"near": NEAR, "far": FAR}})[0] == 400, picture
    for body in (b"", b"\xff\xd8", b"x" * 100, b"\xff\xd8" + b"\0" * 1_100_000):
        assert call("POST", path + "/frames", cam["key"], body, "image/jpeg")[0] in (400, 413)
    for start in (None, True, -1, 0, 1.5, "1", 10**14):
        incident = f"1-{cam['id']}"
        assert call("POST", f"/incidents/{incident}/clips", cam["key"], {"start": start})[0] in (400, 404)
    assert call("POST", "/cameras", "admin", {"site": "hostile", "name": "x"})[0] == 403  # no master key for strangers' societies
    assert call("GET", "/sites/../hostile", me)[0] == 404
    assert call("GET", "/sites/hostile", "é" * 40)[0] == 403

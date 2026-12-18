"""Fill a public demo society from real recordings, played as cameras through the real API.

The recordings are real (Wikimedia Commons, see web/demo-credits.txt); the lens mist and the fog are added here,
with the physics the cleaner assumes, so judges can compare the clean video with the clear picture.

    python tools/demo.py check PARKING.mov NIGHT.mov       # local: how each frame is classified, nothing sent
    python tools/demo.py run   PARKING.mov NIGHT.mov API   # needs AWS access to read the admin key
"""
import base64, json, os, secrets, subprocess, sys, tempfile, threading, time, urllib.error, urllib.request

import cv2
import imageio_ffmpeg
import numpy as np

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "backend"))
import vision  # noqa: E402

W, H, FPS = 640, 360, 10
SOCIETY = "Demo Society"


def read(path, start, seconds):
    cmd = [imageio_ffmpeg.get_ffmpeg_exe(), "-loglevel", "error", "-ss", str(start), "-t", str(seconds), "-i", path,
           "-vf", f"fps={FPS},scale={W}:{H}", "-f", "rawvideo", "-pix_fmt", "bgr24", "-"]
    raw = subprocess.run(cmd, capture_output=True, check=True).stdout
    return np.frombuffer(raw, np.uint8).reshape(-1, H, W, 3)


def ramp(t, up, full, down, gone):
    return float(np.clip(min((t - up) / (full - up), (gone - t) / (gone - down)), 0, 1))


def blotches(seed, scale, wide=1):
    z = np.random.default_rng(seed).random((max(2, H // scale), max(2, wide * W // scale))).astype(np.float32)
    z = cv2.resize(z, (wide * W, H), interpolation=cv2.INTER_CUBIC)
    return (z - z.min()) / (np.ptp(z) + 1e-6)


DROPS = blotches(1, 12) * 0.5 + blotches(2, 90) * 0.5  # fine beads of water over larger patches


def mist(frame, k):
    """Water on the lens: light is spread out and a white glow added, unevenly, more at the edges."""
    if k <= 0:
        return frame
    x = frame.astype(np.float32) / 255
    yy, xx = np.mgrid[-1:1:H * 1j, -1:1:W * 1j]
    edge = np.clip(0.75 + 0.35 * (xx ** 2 + yy ** 2), 0, 1.2)
    d = np.clip(0.92 * k * (0.55 + 0.45 * DROPS) * edge, 0, 0.86)[..., None]
    near_blur = cv2.GaussianBlur(x, (0, 0), 1 + 4 * k)
    glow = cv2.GaussianBlur(x, (0, 0), 25)
    out = (1 - d) * near_blur + d * (0.55 * glow + 0.45 * 0.82)
    return (np.clip(out, 0, 1) * 255).astype(np.uint8)


BANKS = blotches(3, 120, wide=3)
HORIZON = 0.33  # where the ground meets the trees in the fog camera's view


def fog(frame, k, t):
    """Fog in the air: the farther away, the more white. Distance from the height in the picture, as on a flat lot."""
    if k <= 0:
        return frame
    y = np.linspace(0, 1, H)[:, None]
    dist = np.where(y > HORIZON + 0.02, 6 * (1 - HORIZON) / np.maximum(y - HORIZON, 0.02), 300).astype(np.float32)
    shift = int(t * 6) % (2 * W)
    drift = 0.8 + 0.4 * BANKS[:, shift:shift + W]  # thicker and thinner banks, drifting
    visibility = 400 - 360 * k  # metres
    tr = np.exp(-3.912 * dist * drift / visibility)[..., None]
    x = frame.astype(np.float32) / 255
    return (np.clip(x * tr + np.float32([0.80, 0.81, 0.80]) * (1 - tr), 0, 1) * 255).astype(np.uint8)


CAMERAS = [  # name, source, start, seconds, near box, far box, effect, when it starts in the run
    ("Parking, east", 0, 74, 80, [0.55, 0.72, 0.3, 0.22], [0.3, 0.2, 0.4, 0.18],
     lambda f, t: mist(f, ramp(t, 12, 26, 56, 64)), 0),
    ("Parking, west", 0, 257, 58, [0.25, 0.72, 0.4, 0.24], [0.0, 0.03, 0.45, 0.24],
     lambda f, t: fog(f, ramp(t, 8, 22, 40, 50), t), 110),
    ("Back lane, night", 1, 100, 170, [0.66, 0.68, 0.3, 0.2], [0.08, 0.38, 0.3, 0.25],
     lambda f, t: f, 0),
]


def stamp_mask(frames):
    """The camera's ID stamp: the only dark pixels in its corner that never change."""
    y0, y1, x0, x1 = int(0.885 * H), int(0.96 * H), int(0.78 * W), int(0.975 * W)  # where it is printed
    dark = np.all([cv2.cvtColor(f, cv2.COLOR_BGR2GRAY) < 40 for f in frames[:: max(1, len(frames) // 6)]], axis=0)
    mask = np.zeros((H, W), bool)
    n, labels, stats, _ = cv2.connectedComponentsWithStats(dark[y0:y1, x0:x1].astype(np.uint8))
    letters = [i for i in range(1, n) if stats[i, 2] <= 0.03 * W and stats[i, 3] <= 0.05 * H and stats[i, 4] >= 4]
    mask[y0:y1, x0:x1] = cv2.dilate(np.isin(labels, letters).astype(np.uint8), np.ones((3, 3))) > 0
    return len(letters), mask


def render(sources):
    """Every camera's frames as it will be seen, effect included. The camera writes its stamp after the lens."""
    clips = [read(sources[c[1]], c[2], c[3]) for c in CAMERAS]
    masks = {}  # one per recording: views of the same camera share the stamp, and a parked car may hide letters in one
    for c, frames in zip(CAMERAS, clips):
        masks[c[1]] = max(masks.get(c[1], (-1, None)), stamp_mask(frames), key=lambda m: m[0])
    out = []
    for c, frames in zip(CAMERAS, clips):
        effect, mask = c[6], masks[c[1]][1]
        done = []
        for i, f in enumerate(frames):
            g = effect(f, i / FPS).copy()
            g[mask] = f[mask]
            done.append(g)
        out.append(done)
    return out


def check(sources):
    for cam, frames in zip(CAMERAS, render(sources)):
        name, near, far = cam[0], cam[4], cam[5]
        ref = frames[0]
        boxes = {"near": near, "far": far}
        seen = {k: vision.contrast(ref, b) for k, b in boxes.items()}
        line = []
        for i in range(0, len(frames), 3 * FPS):
            state, n, f = vision.classify(frames[i], boxes, seen)
            line.append(f"{i // FPS}s:{state}({n},{f})")
        print(name, {k: round(v) for k, v in seen.items()}, "\n  ", " ".join(line))
        cv2.imwrite(os.path.join(tempfile.gettempdir(), name.split(",")[0] + str(cam[2]) + ".jpg"),
                    np.hstack([frames[0], frames[len(frames) // 2]]))


# ---- the real API ----

def ask(api, method, path, key, body=None):
    data = body if isinstance(body, bytes) or body is None else json.dumps(body).encode()
    req = urllib.request.Request(api + path, data=data, method=method, headers={
        "x-key": key, "content-type": "image/jpeg" if isinstance(body, bytes) else "application/json"})
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.loads(r.read() or b"{}")


def jpeg(img):
    return cv2.imencode(".jpg", img, [cv2.IMWRITE_JPEG_QUALITY, 82])[1].tobytes()


def write_clip(path, frames):
    p = subprocess.Popen([imageio_ffmpeg.get_ffmpeg_exe(), "-y", "-loglevel", "error", "-f", "rawvideo",
                          "-pix_fmt", "bgr24", "-s", f"{W}x{H}", "-r", str(FPS), "-i", "-", "-c:v", "libx264",
                          "-preset", "veryfast", "-crf", "23", "-pix_fmt", "yuv420p", "-movflags", "+faststart", path],
                         stdin=subprocess.PIPE)
    p.stdin.write(np.ascontiguousarray(frames).tobytes())
    p.stdin.close()
    p.wait()


def upload(api, key, incident, start, path):
    post = ask(api, "POST", f"/incidents/{incident}/clips", key, {"start": start})
    boundary = secrets.token_hex(8)
    parts = b"".join(f'--{boundary}\r\nContent-Disposition: form-data; name="{k}"\r\n\r\n{v}\r\n'.encode()
                     for k, v in post["fields"].items())
    parts += f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="clip.mp4"\r\n' \
             f'Content-Type: video/mp4\r\n\r\n'.encode() + open(path, "rb").read() + f"\r\n--{boundary}--\r\n".encode()
    urllib.request.urlopen(urllib.request.Request(post["url"], data=parts, method="POST", headers={
        "content-type": f"multipart/form-data; boundary={boundary}"}), timeout=60)


def play(api, cam, frames, tmp, began):
    """Act like the phone page: a picture every few seconds, 10 s clips kept, sent while an incident is open."""
    name, key, cam_id = cam["name"], cam["key"], cam["id"]
    clip_s = 10
    clips = []  # (start ms, path)
    for c in range(0, len(frames), clip_s * FPS):
        path = os.path.join(tmp, f"{cam_id}-{c}.mp4")
        write_clip(path, frames[c:c + clip_s * FPS])
        clips.append((began + c * 1000 // FPS, path))
    incident, sent, last = None, set(), len(frames) / FPS
    while True:
        t = (time.time() * 1000 - began) / 1000
        if t >= last:
            break
        r = ask(api, "POST", f"/cameras/{cam_id}/frames", key, jpeg(frames[int(t * FPS)]))
        now_ms = time.time() * 1000
        if r.get("incident"):
            incident = r["incident"]
            opened = int(incident.split("-")[0])
            for start, path in clips:  # from just before the view went bad, each clip once it is complete
                if start not in sent and start + clip_s * 1000 <= now_ms and start + clip_s * 1000 > opened - clip_s * 1000:
                    upload(api, key, incident, start, path)
                    sent.add(start)
        elif incident:
            for start, path in clips:
                if start not in sent and start <= now_ms and start + clip_s * 1000 > int(incident.split("-")[0]) - clip_s * 1000:
                    upload(api, key, incident, start, path)
                    sent.add(start)
            ask(api, "POST", f"/incidents/{incident}/clips/done", key)
            print(name, "incident closed, video on its way")
            incident = None
        print(f"{name} {t:5.0f}s {r['view']:>8} -> {r['state']}", flush=True)
        time.sleep(3)
    # leave the last clear picture as the camera's own
    ask(api, "POST", f"/cameras/{cam_id}/frames", key, jpeg(frames[-1]))


def previews(cams, aws):
    """A 10 s clip of each camera's clear view for its card. Outside incidents/, so it is not deleted after 30 days."""
    s3, table, bucket = aws
    with tempfile.TemporaryDirectory() as tmp:
        for cam_id, frames in cams:
            path = os.path.join(tmp, "p.mp4")
            write_clip(path, frames[-10 * FPS:])  # the end: the view is clear again
            key = f"previews/{cam_id}.mp4"
            s3.upload_file(path, bucket, key, ExtraArgs={"ContentType": "video/mp4"})
            table.update_item(Key={"pk": f"SITE#{cam_id.rsplit('-', 1)[0]}", "sk": f"CAM#{cam_id}"},
                              UpdateExpression="SET preview = :k, preview_at = :t",
                              ExpressionAttributeValues={":k": key, ":t": int(time.time() * 1000)})


def stack(name):
    import boto3
    return boto3.client("cloudformation", region_name="ap-south-1").describe_stack_resource(
        StackName="saaf-nazar", LogicalResourceId=name)["StackResourceDetail"]["PhysicalResourceId"]


def run(sources, api):
    import boto3
    ssm = boto3.client("ssm", region_name="ap-south-1")
    admin = ssm.get_parameter(Name="/saaf-nazar/admin-key", WithDecryption=True)["Parameter"]["Value"]
    try:
        password = ssm.get_parameter(Name="/saaf-nazar/demo-password", WithDecryption=True)["Parameter"]["Value"]
    except ssm.exceptions.ParameterNotFound:
        password = secrets.token_urlsafe(12)
        ssm.put_parameter(Name="/saaf-nazar/demo-password", Value=password, Type="SecureString")
    try:
        login = ask(api, "POST", "/login", "", {"site": SOCIETY, "password": password})
    except urllib.error.HTTPError:  # not made yet
        login = ask(api, "POST", "/sites", admin, {"name": SOCIETY, "password": password})
    site, owner = login["site"], login["token"]
    for old in ask(api, "GET", f"/sites/{site}", owner)["cameras"]:
        ask(api, "DELETE", f"/cameras/{old['id']}", owner)
    table = boto3.resource("dynamodb", region_name="ap-south-1").Table(
        boto3.client("cloudformation", region_name="ap-south-1").describe_stack_resource(
            StackName="saaf-nazar", LogicalResourceId="Table")["StackResourceDetail"]["PhysicalResourceId"])
    all_frames = render(sources)
    cams, view = [], None
    for (name, src, start, seconds, near, far, effect, at), frames in zip(CAMERAS, all_frames):
        made = ask(api, "POST", "/cameras", owner, {"site": site, "name": name})
        view = made["view_token"]
        ask(api, "PUT", f"/cameras/{made['id']}/reference", made["key"],
            {"picture": base64.b64encode(jpeg(frames[0])).decode(), "boxes": {"near": near, "far": far}})
        # a demo camera is not a lost camera when the script ends
        table.update_item(Key={"pk": f"SITE#{site}", "sk": f"CAM#{made['id']}"}, UpdateExpression="SET demo = :y",
                          ExpressionAttributeValues={":y": True})
        cams.append(({"name": name, "key": made["key"], "id": made["id"]}, frames, at))
    print("Demo dashboard (view only):", f"site.html#site={site}&token={view}")
    with tempfile.TemporaryDirectory() as tmp:
        t0 = time.time()
        threads = []
        for cam, frames, at in cams:
            def go(cam=cam, frames=frames, at=at):
                time.sleep(max(0, t0 + at - time.time()))
                play(api, cam, frames, tmp, int(time.time() * 1000))
            threads.append(threading.Thread(target=go))
            threads[-1].start()
        for th in threads:
            th.join()
    previews([(cam["id"], frames) for cam, frames, at in cams],
             (boto3.client("s3", region_name="ap-south-1"), table, stack("Bucket")))
    print("Done. Videos are ready in a minute or two.")


def add_previews(sources, api):
    import boto3
    ssm = boto3.client("ssm", region_name="ap-south-1")
    password = ssm.get_parameter(Name="/saaf-nazar/demo-password", WithDecryption=True)["Parameter"]["Value"]
    login = ask(api, "POST", "/login", "", {"site": SOCIETY, "password": password})
    by_name = {c["name"]: c["id"] for c in ask(api, "GET", f"/sites/{login['site']}", login["token"])["cameras"]}
    table = boto3.resource("dynamodb", region_name="ap-south-1").Table(stack("Table"))
    previews([(by_name[c[0]], f) for c, f in zip(CAMERAS, render(sources))],
             (boto3.client("s3", region_name="ap-south-1"), table, stack("Bucket")))


if __name__ == "__main__":
    mode, sources = sys.argv[1], sys.argv[2:4]
    {"check": lambda: check(sources), "previews": lambda: add_previews(sources, sys.argv[4].rstrip("/")),
     "run": lambda: run(sources, sys.argv[4].rstrip("/"))}[mode]()

"""Why a camera cannot see, and a clean video of what it recorded meanwhile."""
import os
import subprocess
from datetime import datetime, timedelta, timezone

os.environ.setdefault("OPENCV_IO_MAX_IMAGE_PIXELS", "4000000")  # before cv2: limits decompression bombs
import cv2
import imageio_ffmpeg
import numpy as np

KEPT_MIN = 0.5  # share of reference contrast below which a box counts as lost
FOG_RATIO = 0.6  # mist on the lens dims near and far alike; fog dims far much more than near
T_MIN = 0.15  # below this share of surviving scene there is nothing to bring back
SHARPEN = 0.3  # mist also spreads light; undoing a little of it scored best on real scenes (more brings out noise)
FPS = 10
IST = timezone(timedelta(hours=5, minutes=30))


def decode(jpeg):
    try:
        img = cv2.imdecode(np.frombuffer(jpeg, np.uint8), cv2.IMREAD_COLOR) if jpeg[:2] == b"\xff\xd8" else None
    except cv2.error:  # over the pixel limit above
        img = None
    if img is None:
        raise ValueError("Send a JPEG picture.")
    return img


def contrast(img, box):
    """Detail inside box, given as [x, y, w, h] fractions of the picture."""
    h, w = img.shape[:2]
    x0, y0 = int(box[0] * w), int(box[1] * h)
    x1, y1 = int((box[0] + box[2]) * w), int((box[1] + box[3]) * h)
    grey = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)[y0:y1, x0:x1]
    if grey.size < 64:
        raise ValueError("That box is too small.")
    grey = cv2.GaussianBlur(grey, (3, 3), 0).astype(np.float32)  # so sensor noise is not counted as detail
    rows, cols = np.mgrid[-1:1:grey.shape[0] * 1j, -1:1:grey.shape[1] * 1j]
    for slope in (rows, cols):  # nor is fog that thickens evenly across the box
        grey = grey - slope * (grey * slope).mean() / (slope * slope).mean()
    return float(grey.std())


def classify(img, boxes, reference):
    """Return (state, near kept, far kept)."""
    near = contrast(img, boxes["near"]) / reference["near"]
    far = contrast(img, boxes["far"]) / reference["far"]
    grey = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    if grey.mean() < 25:
        state = "too_dark"
    elif grey.std() < 4 and grey.mean() < 110:
        state = "covered"
    elif near >= KEPT_MIN and far >= KEPT_MIN:
        state = "clear"
    elif far < FOG_RATIO * near:
        state = "fog"
    else:
        state = "lens"
    return state, round(near, 2), round(far, 2)


def read_clip(path, size):
    """Frames of a phone clip at a steady rate. Phones write uneven frame times, so ffmpeg resamples."""
    w, h = size
    cmd = [imageio_ffmpeg.get_ffmpeg_exe(), "-loglevel", "error",
           # a hostile upload must not open other files, or unpack a tiny clip into gigabytes (phones send 10 s clips)
           "-protocol_whitelist", "file", "-format_whitelist", "mov,matroska", "-max_pixels", "4000000", "-t", "60", "-i", path,
           "-vf", f"fps={FPS},scale={w}:{h}", "-f", "rawvideo", "-pix_fmt", "bgr24", "-"]
    raw = subprocess.run(cmd, capture_output=True, timeout=120).stdout  # a cut-off clip still yields its good part
    n = len(raw) // (w * h * 3)
    return np.frombuffer(raw, np.uint8, n * w * h * 3).reshape(n, h, w, 3)


def writer(path, size):
    w, h = size
    return subprocess.Popen(
        [imageio_ffmpeg.get_ffmpeg_exe(), "-y", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "bgr24",
         "-s", f"{w}x{h}", "-r", str(FPS), "-i", "-", "-c:v", "libx264", "-preset", "veryfast", "-crf", "26",
         "-pix_fmt", "yuv420p", "-movflags", "+faststart", path], stdin=subprocess.PIPE)


def measure_haze(frames, reference):
    """Fit `typical frame = a * reference + b` around every pixel, at a quarter of the size.

    a is the share of the scene that still gets through and b is the white added on top.
    Pixels that fit badly (someone standing there, now or in the reference) are then given little say and it is
    fitted again, so a person is not mistaken for haze. Plain areas, like a road, borrow a from detailed ones nearby.
    """
    small = lambda f: cv2.resize(f, None, fx=0.25, fy=0.25, interpolation=cv2.INTER_AREA)
    typical = np.median([small(f) for f in frames[:: max(1, len(frames) // 10)]], axis=0).astype(np.float32) / 255
    ref = small(reference).astype(np.float32) / 255
    near = ref.shape[1] / 16
    blur = lambda z, s=near: cv2.GaussianBlur(z, (0, 0), s)
    m, r = typical.mean(2), ref.mean(2)
    w = np.ones_like(m)
    for _ in range(4):
        total = blur(w)
        mm, mr = blur(w * m) / total, blur(w * r) / total
        same, spread = blur(w * m * r) / total - mm * mr, blur(w * r * r) / total - mr * mr
        pooled = blur(same, 2 * near) / (blur(spread, 2 * near) + 2e-5)
        a = np.clip((same + 2e-4 * pooled) / (spread + 2e-4), 0, 1.5)  # detail speaks for itself, plain areas ask around
        off = np.abs(m - a * r - (mm - a * mr))
        w = np.exp(-((off / (3 * np.median(off) + 0.01)) ** 2)) + 1e-3
    b = np.dstack([blur(w * (typical[..., c] - a * ref[..., c])) / total for c in range(3)])
    return a, b


def clean_frames(frames, haze):
    """Remove the haze from one clip. haze: a function giving (a, b) for a frame number."""
    n, (h, w) = len(frames), frames.shape[1:3]
    soft = [cv2.resize(f, (w // 4, h // 4), interpolation=cv2.INTER_AREA).astype(np.float32) for f in frames]
    stripes = (np.add.outer(np.arange(h), np.arange(w)) // 6) % 4 == 0
    for i in range(n):
        a, b = haze(i)
        a, b = cv2.resize(a, (w, h)), cv2.resize(b, (w, h))
        total, weight = np.zeros((h, w, 3), np.float32), np.zeros((h, w), np.float32)
        for j in range(max(0, i - 2), min(n, i + 3)):  # average neighbours only where nothing moved
            k = cv2.resize(np.exp(-((np.abs(soft[j] - soft[i]).max(2) / 2) ** 2)), (w, h))
            total += frames[j] * k[..., None]
            weight += k
        out = (total / weight[..., None] - 255 * b) / np.maximum(a, T_MIN)[..., None]
        out = (out - SHARPEN * cv2.GaussianBlur(out, (0, 0), 3)) / (1 - SHARPEN)
        out = np.clip(out, 0, 255).astype(np.uint8)
        lost = a < T_MIN
        out[lost] = frames[i][lost]
        out[lost & stripes] = (70, 120, 255)
        yield out


def between(points, n):
    """(a, b) at frame n, blended from the two nearest measurements. points: [(frame, a, b)]."""
    after = next((k for k, p in enumerate(points) if p[0] >= n), len(points) - 1)
    (n0, a0, b0), (n1, a1, b1) = points[max(0, after - 1)], points[after]
    u = min(1.0, max(0.0, (n - n0) / (n1 - n0))) if n1 > n0 else 0.0
    return a0 * (1 - u) + a1 * u, b0 * (1 - u) + b1 * u


def label(img, when):
    h, w = img.shape[:2]
    cv2.rectangle(img, (0, h - 22), (w, h), (0, 0, 0), -1)
    text = f"ENHANCED - SEE ORIGINAL   {when:%d %b %Y %H:%M:%S}"
    cv2.putText(img, text, (6, h - 7), cv2.FONT_HERSHEY_SIMPLEX, 0.42, (255, 255, 255), 1, cv2.LINE_AA)
    return img


def clean_video(clips, reference, original_out, clean_out):
    """clips: [(start in ms, path)] in order. Writes two videos of equal length; returns % of view recovered."""
    size = reference.shape[1], reference.shape[0]
    step = 2 * FPS  # mist can arrive within seconds, so measure it every two
    readable, points, total = [], [], 0
    for t0, path in clips:
        frames = read_clip(path, size)
        if len(frames):
            readable.append((t0, path, total))
            for s in range(0, max(1, len(frames) - step // 2), step):
                part = frames[s: s + step]
                points.append((total + s + len(part) // 2, *measure_haze(part, reference)))
            total += len(frames)
    if not readable:
        raise ValueError("No readable video arrived for this incident.")
    original, clean = writer(original_out, size), writer(clean_out, size)
    for t0, path, first in readable:
        frames = read_clip(path, size)
        for n, out in enumerate(clean_frames(frames, lambda i: between(points, first + i))):
            original.stdin.write(frames[n].tobytes())
            clean.stdin.write(label(out, datetime.fromtimestamp(t0 / 1000 + n / FPS, IST)).tobytes())
    for proc in (original, clean):
        proc.stdin.close()
        if proc.wait():
            raise RuntimeError("Could not write the video.")
    return round(100 * float(np.mean([(a >= T_MIN).mean() for _, a, _ in points])))

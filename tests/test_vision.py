import subprocess

import cv2
import imageio_ffmpeg
import numpy as np
import pytest
import vision
from scene import FAR, H, NEAR, W, degrade, scene

BOXES = {"near": NEAR, "far": FAR}
REF = {k: vision.contrast(scene(), b) for k, b in BOXES.items()}


@pytest.mark.parametrize("img, want", [
    (scene(), "clear"),
    (degrade(scene(), "fog", 70), "fog"),
    (degrade(scene(), "fog", 30), "fog"),
    (degrade(scene(), "mist", 0.3), "lens"),
    (degrade(scene(), "mist", 0.5), "lens"),
    (np.full((H, W, 3), 40, np.uint8), "covered"),
    (np.zeros((H, W, 3), np.uint8), "too_dark"),
])
def test_classify(img, want):
    assert vision.classify(img, BOXES, REF)[0] == want


def test_decode_rejects_other_files():
    with pytest.raises(ValueError):
        vision.decode(b"GIF89a")


def error(a, b):
    return np.abs(a.astype(float) - b).mean()


@pytest.mark.parametrize("kind, strength", [("fog", 120), ("mist", 0.5)])
def test_clean_shows_person_who_is_not_in_reference(kind, strength):
    truth = [scene(100 + 8 * i) for i in range(40)]
    hazy = np.stack([degrade(f, kind, strength, i) for i, f in enumerate(truth)])
    haze = vision.measure_haze(hazy, scene())
    out = list(vision.clean_frames(hazy, lambda i: haze))[20]
    person = np.s_[155:225, 263:283]
    assert error(out[person], truth[20][person]) < 0.5 * error(hazy[20][person], truth[20][person])
    assert error(out, truth[20]) < 0.5 * error(hazy[20], truth[20])


def test_someone_standing_still_is_not_taken_for_haze():
    hazy = np.stack([degrade(scene(300), "mist", 0.4, i) for i in range(20)])
    haze = vision.measure_haze(hazy, scene())
    out = list(vision.clean_frames(hazy, lambda i: haze))[10]
    assert error(out[155:225, 303:323], scene(300)[155:225, 303:323]) < 25


def test_plain_road_is_not_called_lost():
    road = lambda: cv2.rectangle(scene(), (150, 100), (450, 300), (150, 150, 150), -1)
    a, _ = vision.measure_haze(np.stack([degrade(road(), "mist", 0.4, i) for i in range(20)]), road())
    assert (a >= vision.T_MIN).all()


def test_quick_change_is_followed():
    points = [(10, 1.0, 0.0), (30, 0.4, 0.5)]
    assert vision.between(points, 0) == (1.0, 0.0) and vision.between(points, 99) == (0.4, 0.5)
    assert vision.between(points, 20)[0] == pytest.approx(0.7)


def test_lost_view_is_marked_not_invented():
    white = np.stack([degrade(scene(), "mist", 0.02, i) for i in range(10)])
    a, b = vision.measure_haze(white, scene())
    assert (a < vision.T_MIN).all()
    out = next(vision.clean_frames(white, lambda i: (a, b)))
    same = (out == white[0]).all(2)
    assert 0.5 < same.mean() < 0.9  # original pixels with stripes over them


def test_clean_video_files(tmp_path):
    clips = []
    for c in range(2):
        p = str(tmp_path / f"{c}.mp4")
        w = vision.writer(p, (W, H))
        for i in range(20):
            w.stdin.write(degrade(scene(100 + 10 * i), "mist", 0.5, i).tobytes())
        w.stdin.close(), w.wait()
        clips.append((1_797_500_000_000 + c * 2000, p))
    a, b = str(tmp_path / "a.mp4"), str(tmp_path / "b.mp4")
    assert vision.clean_video(clips, scene(), a, b) > 90
    assert len(vision.read_clip(a, (W, H))) == len(vision.read_clip(b, (W, H))) == 40


def test_hostile_clips(tmp_path):
    def make(name, *args):
        subprocess.run([imageio_ffmpeg.get_ffmpeg_exe(), "-loglevel", "error", "-f", "lavfi", *args, str(tmp_path / name)], check=True)
        return str(tmp_path / name)
    assert len(vision.read_clip(make("ok.webm", "-i", "testsrc=s=320x180:d=2"), (64, 36))) == 20  # phones send mp4 or webm
    make("other.mp4", "-i", "testsrc=s=320x180:d=2")
    (tmp_path / "list").write_text("ffconcat version 1.0\nfile other.mp4\n")
    assert len(vision.read_clip(str(tmp_path / "list"), (64, 36))) == 0  # must not open another file
    bomb = make("bomb.mp4", "-i", "color=black:s=320x180:r=10:d=600", "-preset", "ultrafast")
    assert len(vision.read_clip(bomb, (64, 36))) <= 600  # one minute at most

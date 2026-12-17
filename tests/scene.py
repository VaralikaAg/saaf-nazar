"""A made-up gate view with known depth, so tests know the right answer."""
import cv2
import numpy as np

W, H = 640, 360
NEAR, FAR = [0.3, 0.7, 0.25, 0.25], [0.3, 0.02, 0.25, 0.2]


def scene(person_x=None):
    img = np.full((H, W, 3), 120, np.uint8)
    rng = np.random.default_rng(1)
    for _ in range(260):
        x, y = int(rng.integers(0, W)), int(rng.integers(0, H))
        s = 6 + y // 12
        cv2.rectangle(img, (x, y), (x + s, y + s), rng.integers(20, 235, 3).tolist(), -1)
    if person_x is not None:
        cv2.rectangle(img, (person_x, 150), (person_x + 26, 230), (30, 30, 190), -1)
    return img


def degrade(img, kind, strength, seed=0):
    x = img.astype(np.float32) / 255
    if kind == "fog":  # strength: visibility in metres; 40 m away at the top, 5 m at the bottom
        depth = np.linspace(40, 5, H)[:, None, None]
        t = np.exp(-3.912 * depth / strength)
    else:  # mist. strength: share of light that gets through, at any distance
        t = strength
        x = 0.6 * x + 0.4 * cv2.GaussianBlur(x, (0, 0), 6)
    noise = np.random.default_rng(seed).normal(0, 0.01, x.shape)
    return (np.clip(x * t + 0.8 * (1 - t) + noise, 0, 1) * 255).astype(np.uint8)

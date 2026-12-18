"use strict";
if (session()) $("enter").replaceChildren(el("a", { className: "button", href: "site.html", textContent: "Open your dashboard" }));

// --- the misted glass over the snow: wipe it, and it slowly mists over again ---
const glass = $("glass"), g = glass.getContext("2d"), mist = new Image(), LIFE = 14000;
let brush, reach, arc = [], strokes = [], last = null, timer = 0;

function fit() {
  const w = glass.clientWidth, h = glass.clientHeight;
  if (!w || (glass.width === w && glass.height === h)) return;
  glass.width = w; glass.height = h; strokes = []; last = null;
  reach = Math.round(Math.max(44, w * 0.045));
  brush = el("canvas", { width: 2 * reach, height: 2 * reach });
  const b = brush.getContext("2d"), soft = b.createRadialGradient(reach, reach, reach * 0.45, reach, reach, reach);
  soft.addColorStop(0, "rgba(0,0,0,.5)"); soft.addColorStop(1, "rgba(0,0,0,0)");
  b.fillStyle = soft; b.fillRect(0, 0, 2 * reach, 2 * reach);
  // one hand-wipe is already there, so the glass explains itself
  arc = [];
  const narrow = w < 700, cx = w * (narrow ? 0.9 : 0.8), cy = h * (narrow ? 1.06 : 0.74);
  for (const [d, from, to] of [[0.3, 3.35, 5.95], [0.42, 5.9, 3.5], [0.54, 3.75, 5.75]]) {
    let p = null;
    for (let i = 0; i <= 30; i++) {
      const t = from + (to - from) * i / 30, q = [cx + Math.cos(t) * h * d * (narrow ? 0.75 : 1.05), cy + Math.sin(t) * h * d * (narrow ? 0.75 : 1)];
      if (p) arc.push([p, q]);
      p = q;
    }
  }
  draw();
}
function draw() {
  // fresh mist each time, then every wipe, fainter as it ages
  const s = Math.max(glass.width / 1600, glass.height / 900), now = Date.now();
  g.globalCompositeOperation = "source-over"; g.globalAlpha = 1; g.clearRect(0, 0, glass.width, glass.height);
  g.drawImage(mist, (glass.width - 1600 * s) / 2, (glass.height - 900 * s) / 2, 1600 * s, 900 * s);
  g.globalCompositeOperation = "destination-out";
  for (const [a, b] of arc) rub(a, b);
  strokes = strokes.filter((k) => now - k[2] < LIFE);
  for (const [a, b, t] of strokes) { g.globalAlpha = Math.min(1, 1.6 * (1 - (now - t) / LIFE)) ** 2; rub(a, b); }
  if (!strokes.length) { clearInterval(timer); timer = 0; }
}
function rub(a, b) {
  const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / (reach / 5)));
  for (let i = 0; i <= n; i++) g.drawImage(brush, a[0] + (b[0] - a[0]) * i / n - reach, a[1] + (b[1] - a[1]) * i / n - reach);
}
mist.onload = () => {
  fit(); new ResizeObserver(fit).observe(glass); $("hint").hidden = false;
  $("hero").onpointerdown = $("hero").onpointermove = (e) => {
    const r = glass.getBoundingClientRect(), at = [e.clientX - r.left, e.clientY - r.top];
    const near = last && Math.hypot(at[0] - last[0], at[1] - last[1]) < glass.width / 3;
    strokes.push([near ? last : at, at, Date.now()]); if (strokes.length > 400) strokes.shift();
    last = at; timer ||= setInterval(draw, 40);
  };
};
mist.src = "img/mist.jpg";

// --- the rest of the page ---
$("ack").onclick = () => { $("ack").textContent = "You’re on it. Thank you."; $("ack").disabled = true; };
wiper($("compare"));
document.querySelectorAll("[data-clip]").forEach((b) => {
  b.onclick = () => {
    const fog = b.dataset.clip === "fog";
    $("before").src = `img/${b.dataset.clip}-before.jpg`; $("after").src = `img/${b.dataset.clip}-after.jpg`;
    $("kind").textContent = fog ? "foggy" : "misty"; $("share").textContent = fog ? 70 : 92;
    document.querySelectorAll("[data-clip]").forEach((x) => x.setAttribute("aria-pressed", x === b));
  };
});

"use strict";
const ID = params.get("id"), KEY = params.get("key"), saved = `ready-${ID}`;
const canvas = $("canvas"), g = canvas.getContext("2d"), video = $("video");
let removed = false;
const fail = (e) => { if (!removed) $("error").textContent = e.message; };
function gone() {  // the camera was removed on the dashboard: never look as if it still watches
  if (removed) return;
  $("error").textContent = $("detail").textContent = $("viewers").textContent = "";
  removed = true; watching = false; round++; localStorage.removeItem(saved);
  peers.forEach((pc) => pc.close()); video.srcObject?.getTracks().forEach((t) => t.stop());
  $("view").hidden = $("again").hidden = $("demo-row").hidden = true;
  show("This camera was removed", "Nobody is watching this spot now. To start again, add a camera on the dashboard and open its new link here.");
}
const jpeg = () => new Promise((r) => canvas.toBlob(r, "image/jpeg", 0.85));
if (!ID || !KEY) { $("source").hidden = true; fail(new Error("This link is incomplete. Open the camera link you got when you added the camera.")); }

// --- picture source ---
$("use-camera").onclick = async () => {
  try {
    video.srcObject = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: "environment", width: { ideal: 1280 }, height: { ideal: 720 } } });
    await begin();
  } catch (e) { fail(new Error(navigator.mediaDevices ? "The camera could not start. Allow camera access for this page, then try again." : "This page needs a secure (https) address to use the camera.")); }
};
$("use-file").onclick = () => $("file").click();
$("file").onchange = async () => {
  if (!$("file").files[0]) return;
  video.src = URL.createObjectURL($("file").files[0]); video.loop = true;
  try { await begin(); } catch { fail(new Error("This video cannot be played here. Try an MP4 file.")); }
};
async function begin() {
  await video.play();
  const k = 640 / Math.max(video.videoWidth, video.videoHeight), even = (n) => 2 * Math.round(n * k / 2);
  canvas.width = even(video.videoWidth); canvas.height = even(video.videoHeight);
  draw(); setInterval(draw, 100);
  $("error").textContent = ""; $("source").hidden = true; $("live").hidden = false;
  localStorage.getItem(saved) ? ready() : aim();
  answering();
}

// --- clear picture and the two objects ---
let still = null, boxes = {};
function draw() {
  g.drawImage(still || video, 0, 0, canvas.width, canvas.height);
  if (!still) return; // the recorded video must never carry these marks
  g.lineWidth = 3; g.font = "600 18px sans-serif";
  for (const [name, b] of Object.entries(boxes)) {
    const [x, y, w, h] = [b[0] * canvas.width, b[1] * canvas.height, b[2] * canvas.width, b[3] * canvas.height];
    g.strokeStyle = g.fillStyle = "#ffb52e"; g.strokeRect(x, y, w, h); g.fillText(name, x + 6, y + 20);
  }
}
function show(title, help, button, action) {
  $("state").textContent = title; $("help").textContent = help;
  $("main").hidden = !button; $("main").textContent = button || ""; $("main").onclick = action; $("main").disabled = false;
}
function aim() {
  watching = false; still = null; boxes = {}; $("again").hidden = $("demo-row").hidden = true; $("detail").textContent = "";
  show("Point at the spot to guard", "Do this while the view is clear. Include something close and something far away.", "Take the clear picture", freeze);
}
$("again").onclick = aim;
async function freeze() {
  still = await createImageBitmap(canvas); boxes = {}; $("view").classList.add("pick"); $("again").hidden = false;
  show("Tap something near", "Within about 5 metres, where dark meets light: a sign, a gate, a chair.");
}
function detail(px, [bx, by, bw, bh]) {  // the server's contrast() in vision.py, so a pick is judged before it is sent
  const W = canvas.width, H = canvas.height, x0 = Math.floor(bx * W), y0 = Math.floor(by * H), x1 = Math.floor((bx + bw) * W), y1 = Math.floor((by + bh) * H);
  let n = 0, sum = 0, sq = 0, gr = 0, gc = 0, rr = 0, cc = 0;
  for (let y = Math.max(1, y0); y < Math.min(H - 1, y1); y++) for (let x = Math.max(1, x0); x < Math.min(W - 1, x1); x++) {
    const i = y * W + x, v = (4 * px[i] + 2 * (px[i - 1] + px[i + 1] + px[i - W] + px[i + W]) + px[i - W - 1] + px[i - W + 1] + px[i + W - 1] + px[i + W + 1]) / 16;
    const a = 2 * (y - y0) / (y1 - y0 - 1) - 1, b = 2 * (x - x0) / (x1 - x0 - 1) - 1;
    n++; sum += v; sq += v * v; gr += v * a; gc += v * b; rr += a * a; cc += b * b;
  }
  return Math.sqrt(Math.max(0, sq / n - (sum / n) ** 2 - gr * gr / rr / n - gc * gc / cc / n));
}
function bestBox(x, y) {  // the box with the clearest edges that still holds the spot tapped
  const c = new OffscreenCanvas(canvas.width, canvas.height).getContext("2d"); c.drawImage(still, 0, 0);
  const d = c.getImageData(0, 0, canvas.width, canvas.height).data, px = new Float32Array(d.length / 4);
  for (let i = 0; i < px.length; i++) px[i] = 0.299 * d[4 * i] + 0.587 * d[4 * i + 1] + 0.114 * d[4 * i + 2];
  const size = 0.2, fit = (v) => Math.min(1 - size, Math.max(0, v - size / 2));
  let best = [fit(x), fit(y), size, size], most = detail(px, best);
  if (most >= 20) return [best, most];  // good enough where it was tapped
  for (const dx of [-0.08, -0.04, 0, 0.04, 0.08]) for (const dy of [-0.08, -0.04, 0, 0.04, 0.08]) {
    const box = [fit(x + dx), fit(y + dy), size, size], got = detail(px, box);
    if (got > most) [best, most] = [box, got];
  }
  return [best, most];
}
canvas.onclick = (e) => {
  if (!still) return;
  const r = canvas.getBoundingClientRect(), s = Math.min(r.width / canvas.width, r.height / canvas.height);
  const x = (e.clientX - r.left - (r.width - canvas.width * s) / 2) / s / canvas.width, y = (e.clientY - r.top - (r.height - canvas.height * s) / 2) / s / canvas.height;
  if (x < 0 || x > 1 || y < 0 || y > 1) return;
  const [box, edges] = bestBox(x, y);
  if (edges < 13) return fail(new Error("That spot is too plain to check, like a bare wall. Tap where dark meets light: a window frame, a shelf of books, a sign."));  // the server needs 12
  $("error").textContent = "";
  if (!boxes.near) { boxes.near = box; show("Now tap something far", "30 metres away or more at a real gate. Trying it in a room? Tap the furthest thing you can see."); }
  else { boxes.far = box; confirmPicks(); }
};
function confirmPicks() { show("Use these two?", "Tap again to move the far one.", "Save and start watching", save); }
async function save() {
  $("main").disabled = true;
  try {
    const c = new OffscreenCanvas(canvas.width, canvas.height); c.getContext("2d").drawImage(still, 0, 0);
    const bytes = new Uint8Array(await (await c.convertToBlob({ type: "image/jpeg", quality: 0.92 })).arrayBuffer());
    await ask("PUT", `/cameras/${ID}/reference`, KEY, { picture: btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join("")), boxes });
    localStorage.setItem(saved, "1"); $("error").textContent = ""; watch();
  } catch (e) { if (e.status === 404) return gone(); fail(e); confirmPicks(); }  // keeps the picture and both picks, so it can simply be tried again
}
function ready() {
  $("again").hidden = false;
  show("Ready", "The saved clear picture will be used. Take a new one if the camera has moved.", "Start watching", watch);
}

// --- video around an incident: kept on the phone, sent only when needed ---
const CLIP = 10000, type = ["video/mp4;codecs=avc1.42E01E", "video/mp4", "video/webm;codecs=vp8", "video/webm"].find((t) => window.MediaRecorder?.isTypeSupported(t));
let clips = [], recorder = null, stopped = null, lastClear = Date.now(), incident = null, sending = Promise.resolve();
function record(stream) {
  const start = Date.now(); let timer;
  recorder = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: 600000 });
  stopped = new Promise((done) => {
    recorder.ondataavailable = (e) => { if (e.data.size) clips.push({ start, end: Date.now(), blob: e.data }); };
    recorder.onstop = () => {
      clearTimeout(timer);
      if (!incident) clips = clips.filter((c) => c.end > lastClear - CLIP).slice(-13); // from just before the view went bad
      done(); if (watching) record(stream); else recorder = null;
    };
  });
  recorder.start(); timer = setTimeout(() => recorder.stop(), CLIP);
}
async function sendClips(id, until) {
  for (const c of clips.filter((c) => c.start <= until)) {
    for (let tries = 0; tries < 5; tries++) {
      try {
        const post = await ask("POST", `/incidents/${id}/clips`, KEY, { start: c.start });
        const form = new FormData();
        for (const [k, v] of Object.entries(post.fields)) form.append(k, v);
        form.append("file", c.blob);
        const reply = await fetch(post.url, { method: "POST", body: form });
        if (!reply.ok) throw new Error("A video clip could not be sent.");
        break;
      } catch (e) { if (e.status === 409) break; fail(e); if (removed) return; await sleep(3000); }
    }
    clips = clips.filter((x) => x !== c);
  }
}
async function finish(id, closed) {
  if (recorder) { const last = stopped; recorder.stop(); await last; }
  await sendClips(id, closed);
  for (let tries = 0; tries < 5; tries++) {
    try { await ask("POST", `/incidents/${id}/clips/done`, KEY); return; } catch (e) { fail(e); if (removed) return; await sleep(3000); }
  } // if this never arrives, the server starts the video by itself after two minutes
}

// --- watching ---
let watching = false, round = 0;
async function watch() {
  const mine = ++round; watching = true; still = null; $("view").classList.remove("pick");
  $("main").hidden = true; $("again").hidden = $("demo-row").hidden = false;
  show("Watching", "Keep this page open and the phone plugged in.");
  if (type && !recorder) record(canvas.captureStream(10));
  if (!type) fail(new Error("This browser cannot record video, so alerts work but there will be no clean video."));
  navigator.wakeLock?.request("screen").catch(() => {});
  while (watching && mine === round) {
    let wait = 10;
    try {
      const r = await ask("POST", `/cameras/${ID}/frames`, KEY, await jpeg());
      wait = r.next; $("error").textContent = "";
      if (r.view === "clear" && !r.incident) lastClear = Date.now();
      if (r.incident) { const id = incident = r.incident; sending = sending.then(() => sendClips(id, Infinity)); }
      else if (incident) { const id = incident, t = Date.now(); incident = null; sending = sending.then(() => finish(id, t)); }
      $("state").textContent = CAUSES[r.state];
      $("help").textContent = r.incident ? "The person on duty has been told. Video is being saved." : "Keep this page open and the phone plugged in.";
      $("detail").textContent = `Detail still visible: near ${Math.round(r.near * 100)}%, far ${Math.round(r.far * 100)}%`;
    } catch (e) { if (e.status === 404) return gone(); fail(e); }
    for (let s = 0; s < ($("demo").checked ? Math.min(2, wait) : wait) && watching && mine === round; s++) await sleep(1000);
  }
}
document.addEventListener("visibilitychange", () => { if (!document.hidden && watching) navigator.wakeLock?.request("screen").catch(() => {}); });

// --- live video: anyone allowed to watch gets this camera's video straight from this phone ---
// Nothing passes through or is kept by the server: it only hands over the two setup notes.
const peers = new Set(), MAX_VIEWERS = 4, VIEW_MS = 10 * 60000;
async function answer(call, ice) {
  const pc = new RTCPeerConnection({ iceServers: ice });
  peers.add(pc);
  const end = () => { pc.close(); peers.delete(pc); };
  pc.onconnectionstatechange = () => ["failed", "closed", "disconnected"].includes(pc.connectionState) && end();
  setTimeout(end, VIEW_MS);  // a viewer reconnects by itself if still watching
  const stream = video.srcObject || canvas.captureStream(10);  // a test video file plays through the canvas
  stream.getVideoTracks().forEach((t) => pc.addTrack(t, stream));
  try {
    await pc.setRemoteDescription({ type: "offer", sdp: call.offer });
    await pc.setLocalDescription(await pc.createAnswer());
    await settled(pc);
    await ask("POST", `/cameras/${ID}/calls/${call.call}/answer`, KEY, { answer: pc.localDescription.sdp });
  } catch { end(); }
}
async function answering() {
  if (!window.RTCPeerConnection) return;
  while (!removed) {
    try {
      const r = await ask("GET", `/cameras/${ID}/calls`, KEY);
      for (const call of r.calls) if (peers.size < MAX_VIEWERS) answer(call, r.ice);
      $("viewers").textContent = peers.size ? `${peers.size} watching live now` : "";
    } catch (e) { if (e.status === 404) gone(); }
    await sleep(3000);
  }
}

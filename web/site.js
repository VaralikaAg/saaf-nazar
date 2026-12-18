"use strict";
// A link from Telegram (#site=...&token=...) wins; otherwise the society's own login on this device.
const login = session(), SITE = params.get("site") || login?.site, TOKEN = params.get("token") || (params.get("site") ? null : login?.token);
let data = null, wanted = params.get("incident"), drawn = "";
const clock = (ms) => new Date(ms).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
const ago = (ms) => { const m = Math.round((Date.now() - ms) / 60000); return m < 1 ? "just now" : m < 60 ? `${m} min ago` : clock(ms); };
const lasted = (i) => { const m = Math.max(1, Math.round(((i.closed || Date.now()) - i.opened) / 60000)); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`; };
const here = new URL(".", location.href).href, OFFLINE = 3 * 60000;

function job(i) {
  const [hindi, english] = TASKS[i.action] || TASKS.unclear;
  const words = el("div", {},
    el("div", { className: "where", textContent: `${i.name}, since ${ago(i.opened)}` }),
    el("div", { className: "do", lang: "hi", textContent: hindi }),
    el("div", { className: "do-en", textContent: english }));
  if (i.acked) words.append(el("div", { className: "where", textContent: "Someone is on it" }));
  else if (data.can_act) {
    const b = el("button", { textContent: "जा रहे हैं (I'm on it)" });
    b.onclick = async () => { b.disabled = true; try { await ask("POST", `/incidents/${i.id}/ack`, TOKEN); await load(); } catch (e) { b.disabled = false; $("error").textContent = e.message; } };
    words.append(b);
  }
  return el("article", { className: `job ${i.action === "fog" ? "fog" : ""}` }, words, i.photo && el("img", { src: i.photo, alt: `What ${i.name} sees now` }));
}

// --- cameras ---
const cameraLink = (c) => `${here}camera.html#id=${c.id}&key=${c.key}`;
const whatsapp = (text) => `https://wa.me/?text=${encodeURIComponent(text)}`;
function copy(button, text, label) {
  navigator.clipboard.writeText(text).then(() => { button.textContent = "Copied"; setTimeout(() => { button.textContent = label; }, 2000); },
    () => prompt("Copy this link:", text));
}
function cameraCard(c) {
  const fresh = c.state === "new", online = c.seen && Date.now() - c.seen < OFFLINE;
  // every picture says what it is: live, a recording, or a still and how old
  const picture = online && !c.demo && !fresh && window.RTCPeerConnection ? liveShot(c)
    : c.clip  // a short recording, said to be one, never passed off as live
    ? el("div", { className: "shot" }, el("video", { src: c.clip, poster: c.picture || "", muted: true, autoplay: true, loop: true, playsInline: true, ariaLabel: `Recorded clip from ${c.name}` }),
        el("span", { className: "tag", textContent: `Recorded clip, ${ago(c.clip_at)}` }))
    : c.picture
    ? el("div", { className: "shot" }, el("img", { src: c.picture, alt: `Picture from ${c.name}` }),
        el("span", { className: "tag", textContent: c.picture_kind === "problem" ? `Picture of the problem, ${ago(c.picture_at)}` : "Setup picture, camera off" }))
    : el("div", { className: "empty", textContent: "No picture yet" });
  const health = fresh ? ["soft", "Not set up yet"] : c.demo ? ["soft", "Demo recording, finished"]
    : online ? ["ok", `Camera on, checked ${ago(c.seen)}`] : ["bad", `No picture since ${c.seen ? ago(c.seen) : "it started"}`];
  return el("li", { className: "card" }, picture,
    el("div", { className: "card-body" },
      fresh ? el("strong", { textContent: c.name })  // the whole card opens this camera's fog report
        : el("a", { className: "card-link", href: `report.html#site=${SITE}&token=${TOKEN}&camera=${c.id}`, textContent: c.name }),
      el("span", { className: c.state === "clear" ? "ok" : fresh ? "soft" : "bad", textContent: fresh ? "" : `View: ${CAUSES[c.state]}` }),
      el("span", { className: health[0], textContent: health[1] }),
      el("div", { className: "actions" }, ...(fresh
        ? [data.owner && el("button", { className: "quiet", textContent: "Set it up", onclick: () => tab("setup") })]
        : [el("button", { textContent: "Live view", onclick: () => openLive([c]) }), el("span", { className: "soft more", textContent: "Tap the card for its fog report" })]))));
}
function setupRow(c) {
  const link = cameraLink(c);
  const copyButton = el("button", { className: "quiet", textContent: "Copy link" });
  copyButton.onclick = () => copy(copyButton, link, "Copy link");
  const remove = el("button", { className: "quiet danger", textContent: "Remove" });
  remove.onclick = async () => {
    if (!confirm(`Remove ${c.name}? Its link stops working. Its past videos stay until they expire.`)) return;
    remove.disabled = true;
    try { await ask("DELETE", `/cameras/${c.id}`, TOKEN); await load(); } catch (e) { remove.disabled = false; $("error").textContent = e.message; }
  };
  return el("li", { id: `setup-${c.id}` }, el("strong", { textContent: c.name }),
    el("span", { className: c.state === "new" ? "bad" : "ok", textContent: c.state === "new" ? "Waiting for its phone" : "Working" }),
    el("span", { className: "end actions" },
      el("a", { className: "button", href: whatsapp(`Saaf Nazar camera "${c.name}". Open this on the phone that will watch: ${link}`), target: "_blank", rel: "noopener", textContent: "Send on WhatsApp" }),
      copyButton, remove));
}

// --- live video, straight from each camera's phone. Nothing is saved anywhere. ---
const streams = new Map();  // camera id -> one connection, shared by its card and the big view
function stream(c) {
  let s = streams.get(c.id);
  if (s) return s;
  s = { video: el("video", { muted: true, autoplay: true, playsInline: true, poster: c.picture || "", ariaLabel: `Live video from ${c.name}` }),
        tag: el("span", { className: "tag", textContent: "Connecting..." }), media: null, pc: null, gone: false, watchers: new Set() };
  streams.set(c.id, s);
  connect(c, s);
  return s;
}
function show(s, live, text) {
  s.tag.className = `tag ${live ? "live" : ""}`; s.tag.textContent = text;
  for (const v of [s.video, ...s.watchers]) { v.srcObject = live ? s.media : null; }
}
async function connect(c, s) {
  while (!s.gone) {
    const pc = s.pc = new RTCPeerConnection({ iceServers: (await ask("GET", `/cameras/${c.id}/ice`, TOKEN).catch(() => ({}))).ice || [] });
    try {
      pc.addTransceiver("video", { direction: "recvonly" });
      const lost = new Promise((r) => { pc.onconnectionstatechange = () => ["failed", "closed", "disconnected"].includes(pc.connectionState) && r(); });
      pc.ontrack = (e) => { s.media = e.streams[0] || new MediaStream([e.track]); show(s, true, "● LIVE"); };
      await pc.setLocalDescription(await pc.createOffer());
      await settled(pc);
      const { call } = await ask("POST", `/cameras/${c.id}/calls`, TOKEN, { offer: pc.localDescription.sdp });
      let answer = null;
      for (let i = 0; i < 40 && !answer && !s.gone; i++) {  // the phone checks every 3 seconds
        await sleep(1500);
        answer = (await ask("GET", `/cameras/${c.id}/calls/${call}`, TOKEN)).answer;
      }
      if (!answer) throw new Error("The camera's phone did not answer.");
      await pc.setRemoteDescription({ type: "answer", sdp: answer });
      await lost;
    } catch (e) { if (!s.gone) show(s, false, e.status === 429 ? "Busy, retrying" : "Not live, retrying"); }
    pc.close();
    if (!s.gone) { show(s, false, "Reconnecting..."); await sleep(5000); }
  }
}
function stop(id) {
  const s = streams.get(id);
  if (!s) return;
  s.gone = true; s.pc?.close(); streams.delete(id);
}
function liveShot(c) {
  const s = stream(c);
  return el("div", { className: "shot" }, s.video, s.tag);
}
// the phone sends video only while someone looks: stop when the page is hidden, the camera goes off or is removed
document.addEventListener("visibilitychange", () => { if (document.hidden) [...streams.keys()].forEach(stop); else { drawn = ""; render(); } });

function openLive(cams) {
  $("live-title").textContent = cams.length === 1 ? `${cams[0].name}, live` : "All cameras, live";
  $("live-grid").className = `live-grid ${cams.length === 1 ? "one" : ""}`;
  $("live-grid").replaceChildren(...cams.map((c) => {
    const s = streams.get(c.id), v = el("video", { muted: true, autoplay: true, playsInline: true, poster: c.picture || "", ariaLabel: `Live video from ${c.name}` });
    if (s) { s.watchers.add(v); v.srcObject = s.media; }
    const tag = el("span", { className: s?.tag.className || "tag", textContent: s ? s.tag.textContent : c.demo ? "Demo: recording" : "Camera off" });
    return el("figure", {}, el("div", { className: "shot" }, c.demo && c.clip ? el("video", { src: c.clip, muted: true, autoplay: true, loop: true, playsInline: true }) : v, tag),
      el("figcaption", {}, el("strong", { textContent: c.name }), " ", el("span", { className: "soft", textContent: CAUSES[c.state] })));
  }));
  $("live-note").textContent = "Video comes straight from each camera's phone and is not saved. Only problems are kept, as proof.";
  $("live").showModal();
}
$("live").onclose = () => { for (const s of streams.values()) s.watchers.clear(); };
$("live-all").onclick = () => openLive(data.cameras.filter((c) => c.state !== "new"));

// --- videos ---
const VIDEO = { working: "Making the clean video", failed: "Could not be enhanced. Originals saved", none: "No video was recorded" };
function videoCard(i) {
  const ready = i.video === "ready" || i.video === "failed";
  const picture = i.photo ? el("img", { src: i.photo, alt: "" }) : el("div", { className: "empty", textContent: CAUSES[i.cause] });
  const status = !i.closed ? ["bad", `Still blind after ${lasted(i)}. Video comes after.`]
    : i.video === "ready" ? ["ok", `Watch. ${i.recovered}% recovered`]
    : i.video === "failed" ? ["soft", "See the original clips"] : ["soft", VIDEO[i.video] || "Waiting for the video"];
  const card = el(ready ? "button" : "div", { className: "card video-card" }, picture,
    el("div", { className: "card-body" },
      el("strong", { textContent: i.name }),
      el("span", { textContent: `${CAUSES[i.cause]}. ${clock(i.opened)}${i.closed ? `, blind ${lasted(i)}` : ""}` }),
      el("span", { className: status[0], textContent: status[1] })));
  if (ready) card.onclick = () => openPlayer(i);
  return el("li", {}, card);
}

let playing = null;
function openPlayer(i) {
  playing = i.id;
  $("player-title").textContent = `${i.name}, ${clock(i.opened)}`;
  $("files").replaceChildren(...i.clips.map((url, n) => el("li", {}, el("a", { href: url, textContent: `Clip ${n + 1}`, download: "" }),
    el("span", { className: "soft hash", textContent: `SHA-256 ${Object.keys(i.sha256).sort().map((k) => i.sha256[k])[n]}` }))));
  const failed = i.video === "failed";
  document.querySelector("#player .modes").hidden = failed;
  $("downloads").replaceChildren(...(failed ? [] : [
    el("a", { className: "button quiet", href: i.clean_url, textContent: "Download clean", download: "clean.mp4" }),
    el("a", { className: "button quiet", href: i.original_url, textContent: "Download original", download: "original.mp4" })]));
  if (failed) {
    $("stage").replaceChildren(); $("watch-note").textContent = "This video could not be enhanced. The original clips are below.";
  } else {
    const make = (src) => el("video", { src, muted: true, playsInline: true, preload: "auto" });
    const original = make(i.original_url), clean = make(i.clean_url);
    const box = el("div", { className: "stage" },
      el("figure", { className: "original" }, original, el("figcaption", { textContent: "Original, as recorded" })),
      el("figure", { className: "top" }, clean, el("figcaption", { textContent: "Clean, enhanced" })));
    wiper(box);
    const play = el("button", { className: "play", textContent: "Play" }), time = el("span", { className: "soft time", textContent: "0:00" });
    const seek = el("input", { type: "range", min: 0, max: 1, step: "any", value: 0, ariaLabel: "Position in the video" });
    const both = () => [clean, original], mmss = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
    play.onclick = () => {
      if (clean.paused) { if (clean.ended) clean.currentTime = 0; original.currentTime = clean.currentTime; both().forEach((v) => v.play()); }
      else both().forEach((v) => v.pause());
    };
    clean.onplay = () => { play.textContent = "Pause"; }; clean.onpause = () => { play.textContent = "Play"; original.pause(); };
    clean.ontimeupdate = () => {
      seek.value = clean.currentTime / (clean.duration || 1); time.textContent = `${mmss(clean.currentTime)} / ${mmss(clean.duration || 0)}`;
      if (Math.abs(original.currentTime - clean.currentTime) > 0.15) original.currentTime = clean.currentTime;
    };
    seek.oninput = () => { clean.currentTime = original.currentTime = seek.value * (clean.duration || 0); };
    $("stage").replaceChildren(box, el("div", { className: "player" }, play, seek, time));
    mode("side");
    $("watch-note").textContent = `Roughly ${i.recovered}% of the view could be recovered (an estimate).` + (i.recovered < 100 ? " Striped areas had nothing left to recover." : "") + " The clean video is for looking at; the original is the record.";
  }
  if (!$("player").open) $("player").showModal();
}
function mode(name) {
  document.querySelector("#stage .stage")?.setAttribute("data-mode", name);
  document.querySelectorAll("#player [data-mode]").forEach((b) => b.setAttribute("aria-pressed", b.dataset.mode === name));
}
document.querySelectorAll("#player [data-mode]").forEach((b) => { b.onclick = () => mode(b.dataset.mode); });
$("player").onclose = () => { playing = null; $("stage").replaceChildren(); };
document.querySelectorAll("[data-close]").forEach((b) => { b.onclick = () => b.closest("dialog").close(); });

const ROLE = { owner: "Admin", act: "Guard", view: "View only" };
function render() {
  $("name").textContent = data.name || data.site.replaceAll("-", " ");
  $("role").textContent = ROLE[data.owner ? "owner" : data.can_act ? "act" : "view"];
  $("demo-note").hidden = data.site !== "demo-society";
  document.querySelectorAll("[data-owner]").forEach((t) => { t.hidden = !data.owner; });
  const sig = JSON.stringify([$("only").value, data.owner, data.cameras.map((c) => [c.id, c.state, c.name, c.seen && ago(c.seen), c.picture_kind, c.picture_at, c.clip_at]), data.incidents.map((i) => [i.id, i.action, i.acked, i.closed, i.video]), Math.floor(Date.now() / 60000)]);
  if (sig === drawn) return; // do not redraw under someone's finger
  drawn = sig;
  const now = data.incidents.filter((i) => !i.closed), all = data.cameras.filter((c) => c.state !== "new").length;
  $("now-count").hidden = !now.length; $("now-count").textContent = now.length;
  $("jobs").replaceChildren(...now.map(job), ...(now.length ? [] : [el("p", { className: "all-clear", textContent: all ? `${all === 1 ? "The camera" : `All ${all} cameras`} can see. Nothing to do.` : "No camera is watching yet." })]));
  for (const id of streams.keys()) if (!data.cameras.some((c) => c.id === id && c.seen && Date.now() - c.seen < OFFLINE && !c.demo)) stop(id);
  $("cameras").replaceChildren(...data.cameras.map(cameraCard), ...(data.cameras.length ? [] : [el("li", { className: "soft", textContent: data.owner ? "No cameras yet. Add one in Set up cameras." : "No cameras yet." })]));
  for (const s of streams.values()) s.video.play().catch(() => {});  // a moved video element stops playing
  const pick = $("only").value, mine = data.incidents.filter((i) => !pick || i.camera === pick);
  $("only").replaceChildren(el("option", { value: "", textContent: "All cameras" }),
    ...[...new Map(data.incidents.map((i) => [i.camera, i.name]).concat(data.cameras.map((c) => [c.id, c.name])))].map(([id, name]) => el("option", { value: id, textContent: name, selected: id === pick })));
  $("live-all").hidden = all < 2;
  $("videos").replaceChildren(...mine.map(videoCard), ...(mine.length ? [] : [el("li", { className: "soft", textContent: "Nothing in the last 30 days. Every camera could see." })]));
  if (data.owner) {
    $("setup").replaceChildren(...data.cameras.map(setupRow), ...(data.cameras.length ? [] : [el("li", { className: "soft", textContent: "None yet." })]));
    for (const [who, token, words] of [["duty", data.duty_token, "Saaf Nazar alerts for the guard on duty"], ["view", data.view_token, "Saaf Nazar cameras, to look at"]]) {
      $(`${who}-link`).value = `${here}site.html#site=${data.site}&token=${token}`;
      $(`${who}-wa`).href = whatsapp(`${words}: ${$(`${who}-link`).value}`);
    }
  }
  const first = wanted && data.incidents.find((x) => x.id === wanted && (x.video === "ready" || x.video === "failed"));
  if (first) { wanted = null; tab("videos"); openPlayer(first); } // opened from the "video ready" message
}
async function load() {
  try { data = await ask("GET", `/sites/${encodeURIComponent(SITE)}`, TOKEN); $("error").textContent = ""; render(); }
  catch (e) {
    if (e.status === 403 && !params.get("site")) { session(null); location.href = "index.html"; return; } // an old login
    $("error").textContent = e.message;
  }
}

$("only").onchange = render;
function tab(name) {
  if (name !== "now" && name !== "videos" && !data?.owner) name = "now";
  document.querySelectorAll("[data-tab]").forEach((t) => t.setAttribute("aria-selected", t.dataset.tab === name));
  document.querySelectorAll("[role=tabpanel]").forEach((p) => { p.hidden = p.id !== `tab-${name}`; });
  sessionStorage.setItem("saaf-tab", name);
}
document.querySelectorAll("[data-tab]").forEach((t) => { t.onclick = () => tab(t.dataset.tab); });
$("add-camera").onsubmit = async (e) => {
  e.preventDefault();
  const button = e.submitter, name = $("camera-name").value; button.disabled = true;
  try {
    const made = await ask("POST", "/cameras", TOKEN, { site: SITE, name });
    $("camera-name").value = ""; await load();
    $("added").textContent = `${name} added. Now send its link to the phone that will watch.`;
    $(`setup-${made.id}`)?.classList.add("fresh");
  } catch (err) { $("error").textContent = err.message; }
  button.disabled = false;
};
document.querySelectorAll("[data-copy]").forEach((b) => { b.onclick = () => navigator.clipboard.writeText($(b.dataset.copy).value).then(() => { b.textContent = "Copied"; setTimeout(() => { b.textContent = "Copy"; }, 2000); }); });
$("logout").hidden = !login || !!params.get("site");
$("logout").onclick = () => { session(null); location.href = "index.html"; };

if (!SITE || !TOKEN) location.href = "index.html";
else { $("report").href = `report.html#site=${SITE}&token=${TOKEN}`; load().then(() => tab(sessionStorage.getItem("saaf-tab") || "now")); setInterval(() => { if (!document.hidden && !playing) load(); }, 5000); }

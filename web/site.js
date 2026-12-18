"use strict";
// A link from Telegram (#site=...&token=...) wins; otherwise the society's own login on this device.
const login = session(), SITE = params.get("site") || login?.site, TOKEN = params.get("token") || (params.get("site") ? null : login?.token);
let data = null, wanted = params.get("incident"), drawn = "";
const clock = (ms) => new Date(ms).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
const ago = (ms) => { const m = Math.round((Date.now() - ms) / 60000); return m < 1 ? "just now" : m < 60 ? `${m} min ago` : clock(ms); };
const lasted = (i) => { const m = Math.max(1, Math.round(((i.closed || Date.now()) - i.opened) / 60000)); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`; };
const here = new URL(".", location.href).href;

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
function copy(button, text) {
  navigator.clipboard.writeText(text).then(() => { button.textContent = "Copied"; setTimeout(() => { button.textContent = "Copy camera link"; }, 2000); },
    () => prompt("Copy this link:", text));
}
function cameraCard(c) {
  const picture = c.picture ? el("img", { src: c.picture, alt: `Last picture from ${c.name}` }) : el("div", { className: "empty", textContent: "No picture yet" });
  const live = el("button", { textContent: "Live view", onclick: () => openLive([c]) });
  const buttons = el("div", { className: "actions" }, c.state !== "new" && live);
  if (data.owner) {
    const link = `${here}camera.html#id=${c.id}&key=${c.key}`;
    const share = el("button", { className: "quiet", textContent: "Copy camera link" });
    share.onclick = () => copy(share, link);
    const remove = el("button", { className: "quiet danger", textContent: "Remove" });
    remove.onclick = async () => {
      if (!confirm(`Remove ${c.name}? Its camera link stops working. Its past videos stay until they expire.`)) return;
      remove.disabled = true;
      try { await ask("DELETE", `/cameras/${c.id}`, TOKEN); await load(); } catch (e) { remove.disabled = false; $("error").textContent = e.message; }
    };
    buttons.append(share, remove);
  }
  return el("li", { className: "card" }, picture,
    el("div", { className: "card-body" },
      el("strong", { textContent: c.name }),
      el("span", { className: c.state === "clear" ? "ok" : c.state === "new" ? "soft" : "bad", textContent: CAUSES[c.state] }),
      el("span", { className: "soft", textContent: c.state === "new" ? "Open the camera link on a phone to start" : c.seen ? `Last picture ${ago(c.seen)}` : "" }),
      buttons));
}

// --- live view: each camera shown sends a picture every 2 seconds while this is open ---
let watching = 0;
async function openLive(cams) {
  $("live-title").textContent = cams.length === 1 ? `${cams[0].name}, live` : "All cameras, live";
  const tiles = cams.map((c) => ({ c, img: el("img", { src: c.picture || "", alt: `Live picture from ${c.name}` }), note: el("span", { className: "soft", textContent: "Asking the camera for pictures..." }) }));
  $("live-grid").className = `live-grid ${cams.length === 1 ? "one" : ""}`;
  $("live-grid").replaceChildren(...tiles.map((t) => el("figure", {}, t.img, el("figcaption", {}, el("strong", { textContent: t.c.name }), " ", t.note))));
  $("live-note").textContent = "The first picture can take up to a minute while each phone checks in.";
  $("live").showModal();
  const mine = ++watching;
  while (watching === mine && $("live").open) {
    await Promise.all(tiles.map(async (t) => {
      try {
        const r = await ask("POST", `/cameras/${t.c.id}/live`, TOKEN);
        if (r.picture) { const next = new Image(); next.src = r.picture; await next.decode().catch(() => {}); if (watching === mine) t.img.src = r.picture; }
        t.note.textContent = r.seen && Date.now() - r.seen < 15000 ? `${CAUSES[r.state]}, live` : `last picture ${r.seen ? ago(r.seen) : "never"}. Is its page open?`;
      } catch (e) { t.note.textContent = e.message; }
    }));
    await new Promise((done) => setTimeout(done, 2000));
  }
}
$("live").onclose = () => { watching++; };
$("live-all").onclick = () => openLive(data.cameras.filter((c) => c.state !== "new"));

// --- videos ---
const VIDEO = { working: "Making the clean video", failed: "Could not be enhanced. Originals saved", none: "No video was recorded" };
function videoCard(i) {
  const ready = i.video === "ready" || i.video === "failed";
  const picture = i.photo ? el("img", { src: i.photo, alt: "" }) : el("div", { className: "empty", textContent: CAUSES[i.cause] });
  const card = el(ready ? "button" : "div", { className: "card video-card" }, picture,
    el("div", { className: "card-body" },
      el("strong", { textContent: i.name }),
      el("span", { textContent: `${clock(i.opened)}, blind ${lasted(i)}` }),
      el("span", { className: i.video === "ready" ? "ok" : "soft", textContent: i.video === "ready" ? `Watch. ${i.recovered}% recovered` : i.video === "failed" ? "See the originals" : VIDEO[i.video] || "Waiting for the video" })));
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

function row(i) {
  const li = el("li", {}, el("strong", { textContent: i.name }), el("span", { textContent: CAUSES[i.cause] }),
    el("span", { className: "soft", textContent: `${clock(i.opened)}, ${i.closed ? lasted(i) : `still blind after ${lasted(i)}`}` }));
  const end = i.video === "ready" || i.video === "failed"
    ? el("button", { className: "quiet", textContent: i.video === "ready" ? "Watch video" : "See originals", onclick: () => openPlayer(i) })
    : el("span", { className: "soft", textContent: i.closed ? VIDEO[i.video] || "Waiting for the video" : "" });
  end.classList.add("end"); li.append(end);
  return li;
}

function render() {
  $("name").textContent = data.name || data.site.replaceAll("-", " ");
  const sig = JSON.stringify([$("only").value, data.owner, data.cameras.map((c) => [c.id, c.state, c.name, c.seen && ago(c.seen)]), data.incidents.map((i) => [i.id, i.action, i.acked, i.closed, i.video]), Math.floor(Date.now() / 60000)]);
  if (sig === drawn) return; // do not redraw under someone's finger
  drawn = sig;
  const now = data.incidents.filter((i) => !i.closed), all = data.cameras.filter((c) => c.state !== "new").length;
  $("jobs").replaceChildren(...now.map(job), ...(now.length ? [] : [el("p", { className: "all-clear", textContent: all ? `${all === 1 ? "The camera" : `All ${all} cameras`} can see. Nothing to do.` : "No camera is watching yet." })]));
  $("cameras").replaceChildren(...data.cameras.map(cameraCard), ...(data.cameras.length ? [] : [el("li", { className: "soft", textContent: data.owner ? "Add your first camera below." : "No cameras yet." })]));
  const pick = $("only").value, mine = data.incidents.filter((i) => !pick || i.camera === pick);
  $("only").replaceChildren(el("option", { value: "", textContent: "All cameras" }),
    ...[...new Map(data.incidents.map((i) => [i.camera, i.name]).concat(data.cameras.map((c) => [c.id, c.name])))].map(([id, name]) => el("option", { value: id, textContent: name, selected: id === pick })));
  $("live-all").hidden = data.cameras.filter((c) => c.state !== "new").length < 2;
  const videos = mine.filter((i) => i.closed && i.video !== "none");
  $("videos").replaceChildren(...videos.map(videoCard), ...(videos.length ? [] : [el("li", { className: "soft", textContent: "No videos in the last 7 days." })]));
  $("incidents").replaceChildren(...(mine.length ? mine.map(row) : [el("li", { className: "soft", textContent: "None in the last 7 days." })]));
  $("add-camera").hidden = $("share").hidden = !data.owner;
  if (data.owner) {
    $("duty-link").value = `${here}site.html#site=${data.site}&token=${data.duty_token}`;
    $("view-link").value = `${here}site.html#site=${data.site}&token=${data.view_token}`;
  }
  const first = wanted && data.incidents.find((x) => x.id === wanted && (x.video === "ready" || x.video === "failed"));
  if (first) { wanted = null; openPlayer(first); } // opened from the "video ready" message
}
async function load() {
  try { data = await ask("GET", `/sites/${encodeURIComponent(SITE)}`, TOKEN); $("error").textContent = ""; render(); }
  catch (e) {
    if (e.status === 403 && !params.get("site")) { session(null); location.href = "index.html"; return; } // an old login
    $("error").textContent = e.message;
  }
}

$("only").onchange = render;
$("add-camera").onsubmit = async (e) => {
  e.preventDefault();
  const button = e.submitter; button.disabled = true;
  try { await ask("POST", "/cameras", TOKEN, { site: SITE, name: $("camera-name").value }); $("camera-name").value = ""; await load(); }
  catch (err) { $("error").textContent = err.message; }
  button.disabled = false;
};
document.querySelectorAll("[data-copy]").forEach((b) => { b.onclick = () => navigator.clipboard.writeText($(b.dataset.copy).value).then(() => { b.textContent = "Copied"; setTimeout(() => { b.textContent = "Copy"; }, 2000); }); });
$("logout").hidden = !login || !!params.get("site");
$("logout").onclick = () => { session(null); location.href = "index.html"; };

if (!SITE || !TOKEN) location.href = "index.html";
else { $("report").href = `report.html#site=${SITE}&token=${TOKEN}`; load(); setInterval(() => { if (!document.hidden && !playing) load(); }, 5000); }

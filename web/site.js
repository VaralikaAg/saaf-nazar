"use strict";
// A link from Telegram (#site=...&token=...) wins; otherwise the society's own login on this device.
const login = session(), SITE = params.get("site") || login?.site, TOKEN = params.get("token") || (params.get("site") ? null : login?.token);
let data = null, wanted = params.get("incident"), drawn = "", chosen = null;  // chosen: the camera in the big view
const clock = (ms) => new Date(ms).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
const ago = (ms) => { const m = Math.round((Date.now() - ms) / 60000); return m < 1 ? "just now" : m < 60 ? `${m} min ago` : clock(ms); };
const lasted = (i) => spell((i.closed || Date.now()) - i.opened);
const spell = (ms) => { const m = ms ? Math.max(1, Math.round(ms / 60000)) : 0; return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}`; };
const here = new URL(".", location.href).href, OFFLINE = 3 * 60000, DAY = 86400000;

function bars(scores) {
  if (scores?.near == null || scores.far == null) return null;
  return el("div", { className: "bars" }, ...[["Near", scores.near], ["Far", scores.far]].flatMap(([name, v]) => {
    const share = `${Math.round(100 * Math.min(1, Math.max(0, v)))}%`, bar = el("i");
    bar.style.setProperty("--v", share);
    return [el("span", { textContent: name }), bar, el("span", { textContent: `${share} visible` })];
  }));
}
function job(i) {
  const [hindi, english, why] = TASKS[i.action] || TASKS.unclear;
  const card = el("article", { className: `job ${i.acked ? "taken" : ""}` },
    el("p", { className: "where", textContent: `${i.name} can’t see, since ${clock(i.opened)}` }),
    el("p", { className: "order", lang: "hi", textContent: `${hindi}।` }),
    el("h2", { textContent: english }), el("p", { textContent: why }), bars(i.scores));
  if (i.acked) card.append(el("p", { className: "where last", textContent: "Someone is on it. Reminders are off." }));
  else if (data.can_act) {
    const b = el("button", { textContent: "जा रहे हैं (I’m on it)" });
    b.onclick = async () => { b.disabled = true; try { await ask("POST", `/incidents/${i.id}/ack`, TOKEN); await load(); } catch (e) { b.disabled = false; $("error").textContent = e.message; } };
    card.append(el("div", { className: "last" }, b, el("p", { textContent: "We’ll ask again in 5 minutes if nobody answers." })));
  } else card.append(el("p", { className: "where last", textContent: "Nobody has answered yet." }));
  return card;
}
function calm() {  // nothing to do right now: say so, and point at the last time there was
  const set = data.cameras.filter((c) => c.state !== "new"), off = set.filter((c) => c.state === "offline"), last = data.incidents[0];
  const says = !set.length ? "No camera is watching yet." : off.length ? "Nothing to wipe, nowhere to run." : set.length === 1 ? "The camera can see. Nothing to do." : `All ${set.length} cameras can see. Nothing to do.`;
  const card = el("article", { className: "job taken" }, el("h2", { textContent: says }));
  if (!set.length && data.owner) card.append(el("div", { className: "last" }, el("button", { textContent: "Add a camera", onclick: () => tab("setup") })));
  if (last) {
    card.append(el("p", { textContent: `Last time: ${last.name}, ${clock(last.opened)}. ${CAUSES[last.cause]}, for ${lasted(last)}.` }), bars(last.scores) || "");
    if (last.video === "ready") card.append(el("div", { className: "last" }, el("button", { textContent: "See what it missed", onclick: () => { tab("videos"); openPlayer(last); } })));
  }
  return card;
}

// --- cameras ---
const cameraLink = (c) => `${here}camera.html#id=${c.id}&key=${c.key}`;
const whatsapp = (text) => `https://wa.me/?text=${encodeURIComponent(text)}`;
function copy(button, text, label) {
  navigator.clipboard.writeText(text).then(() => { button.textContent = "Copied"; setTimeout(() => { button.textContent = label; }, 2000); },
    () => prompt("Copy this link:", text));
}
// every picture says what it is: live, a recording, or a still and how old.
// Kept between redraws, so a video is not restarted under someone's eyes.
const shots = new Map();
const isOn = (c) => c.seen && Date.now() - c.seen < OFFLINE;
const isLive = (c) => isOn(c) && !c.demo && c.state !== "new" && !!window.RTCPeerConnection;
function shot(c, size) {
  if (isLive(c)) return stream(c)[size];
  const kind = c.clip ? "clip" : c.picture ? "picture" : "none", key = `${c.id} ${size}`;
  const stamp = [kind, c.clip_at, c.picture_kind, c.picture_at, Math.floor(Date.now() / 1800000)].join();  // links last an hour
  let box = shots.get(key);
  if (box?.stamp !== stamp) {
    box = kind === "none" ? el("div", { className: "shot empty" })
      : el("div", { className: "shot" }, kind === "clip"
        ? el("video", { src: c.clip, poster: c.picture || "", muted: true, autoplay: true, loop: true, playsInline: true, ariaLabel: `Recorded clip from ${c.name}` })
        : el("img", { src: c.picture, alt: `Picture from ${c.name}` }));
    box.append(el("span", { className: "tag" })); box.stamp = stamp; shots.set(key, box);
  }
  box.lastChild.textContent = kind === "clip" ? (size === "big" ? `Recorded clip, ${ago(c.clip_at)}` : "Recording")
    : kind === "none" ? "No picture yet"
    : c.picture_kind === "problem" ? (size === "big" ? `Picture of the problem, ${ago(c.picture_at)}` : "Problem picture")
    : size === "big" ? "Setup picture, camera off" : "Setup picture";
  return box;
}
const health = (c) => c.state === "new" ? "Waiting for its phone" : c.demo ? "Demo camera, plays a recording"
  : isOn(c) ? `Checked ${ago(c.seen)}. Live video is not saved` : `No picture since ${c.seen ? ago(c.seen) : "it started"}`;
function fill(node, ...kids) {  // only touch the page when something moved: a moved video stops for a moment
  if (kids.length !== node.childNodes.length || kids.some((k, n) => k !== node.childNodes[n])) node.replaceChildren(...kids);
}
function bigView() {
  const c = data.cameras.find((x) => x.id === chosen);
  if (!c) return $("view").replaceChildren(el("p", { className: "shot empty", textContent: "Your first camera will show up here." }));
  const full = el("button", { textContent: "Full screen", onclick: () => {
    const v = $("view").querySelector("video");
    if ($("view").requestFullscreen) document.fullscreenElement ? document.exitFullscreen() : $("view").requestFullscreen();
    else v?.webkitEnterFullscreen?.();  // iPhone
  } });
  const words = el("div", { className: "label" }, el("div", {}, el("h1", { textContent: c.name }), el("p", { textContent: `${c.state === "new" ? "" : `${CAUSES[c.state]}. `}${health(c)}` })),
    el("div", { className: "actions" }, el("button", { className: "quiet", textContent: "Its fog report", onclick: () => { $("report-camera").value = c.id; tab("report"); } }), full));
  const picture = shot(c, "big");
  if ($("view").firstChild === picture) $("view").lastChild.replaceWith(words); else $("view").replaceChildren(picture, words);
}
const tiles = new Map();
function tile(c) {
  let t = tiles.get(c.id);
  if (!t) {
    t = el("li", {}, el("div"), el("button", { onclick: () => { chosen = c.id; drawn = ""; render(); } }));
    tiles.set(c.id, t);
  }
  const [frame, button] = t.children;
  fill(frame, shot(c, "small"));
  button.setAttribute("aria-pressed", c.id === chosen);
  button.replaceChildren(el("strong", { textContent: c.name }), el("span", { className: c.state === "clear" ? "" : c.state === "new" ? "soft" : "bad", textContent: CAUSES[c.state] }));
  return t;
}

// --- the last 24 hours, one line per camera ---
function dayLines() {
  const now = Date.now(), start = now - DAY, cams = data.cameras.filter((c) => c.state !== "new"), at = (t) => 100 * Math.min(1, Math.max(0, (t - start) / DAY));
  const hour = (t) => new Date(t).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" });
  $("day").hidden = !cams.length;
  $("track").replaceChildren(...cams.flatMap((c) => {
    const bad = data.incidents.filter((i) => i.camera === c.id && (i.closed || now) > start).reverse();
    const part = (a, b, kind) => { const n = el("i", { className: kind }); n.style.right = `${100 - at(b)}%`; n.style.width = `${at(b) - at(a)}%`; return n; };
    const line = el("div", { className: "line" }, isOn(c) ? null : part(c.seen || start, now, "off"),
      ...bad.map((i) => part(i.opened, i.closed || now, { lens: "lens", fog: "fog", offline: "off" }[i.cause] || "other")));
    line.setAttribute("role", "img");
    line.ariaLabel = line.title = bad.length ? bad.map((i) => `${CAUSES[i.cause]} at ${hour(i.opened)} for ${lasted(i)}`).join(". ") : "Nothing wrong";
    return [el("span", { textContent: c.name }), line];
  }), el("span"), el("div", { className: "hours" }, ...[0, 6, 12, 18].map((h) => el("span", { textContent: new Date(start + h * 3600000).toLocaleTimeString("en-IN", { hour: "numeric" }) })), el("span", { textContent: "Now" })));
}
function setupRow(c) {
  const link = cameraLink(c);
  const copyButton = el("button", { className: "quiet", textContent: "Copy link" });
  copyButton.onclick = () => copy(copyButton, link, "Copy link");
  const remove = el("button", { className: "link", textContent: "Remove" });
  remove.onclick = async () => {
    if (!confirm(`Remove ${c.name}? Its link stops working. Its past videos stay until they expire.`)) return;
    remove.disabled = true;
    try { await ask("DELETE", `/cameras/${c.id}`, TOKEN); await load(); } catch (e) { remove.disabled = false; $("error").textContent = e.message; }
  };
  return el("li", { id: `setup-${c.id}` }, el("strong", { textContent: c.name }),
    el("span", { className: isOn(c) ? "ok" : "soft", textContent: c.state === "new" ? "Waiting for its phone" : isOn(c) ? "On" : c.demo ? "Demo" : "Off" }),
    el("span", { className: "end actions" },
      el("a", { className: "button", href: whatsapp(`Saaf Nazar camera "${c.name}". Open this on the phone that will watch: ${link}`), target: "_blank", rel: "noopener", textContent: "Send on WhatsApp" }),
      copyButton, remove));
}

// --- live video, straight from each camera's phone. Nothing is saved anywhere. ---
const streams = new Map();  // camera id -> one connection, shared by its tile and the big view
function stream(c) {
  let s = streams.get(c.id);
  if (s) return s;
  const view = () => el("div", { className: "shot" }, el("video", { muted: true, autoplay: true, playsInline: true, poster: c.picture || "", ariaLabel: `Live video from ${c.name}` }), el("span", { className: "tag", textContent: "Connecting..." }));
  s = { id: c.id, small: view(), big: view(), media: null, pc: null, gone: false };
  streams.set(c.id, s);
  connect(c, s);
  return s;
}
function show(s, live, text) {
  if (!live) s.media = null;
  for (const size of ["small", "big"]) { const tag = s[size].lastChild; tag.className = `tag ${live ? "live" : ""}`; tag.textContent = text; }
  feed(s);
}
function feed(s) {  // the big picture only plays for the chosen camera
  for (const size of ["small", "big"]) {
    const v = s[size].firstChild, want = size === "small" || s.id === chosen ? s.media : null;
    if (v.srcObject !== want) v.srcObject = want;
    if (want) v.play().catch(() => {});  // a moved video stops playing
  }
}
async function connect(c, s) {
  while (!s.gone) {
    const pc = s.pc = new RTCPeerConnection({ iceServers: (await ask("GET", `/cameras/${c.id}/ice`, TOKEN).catch(() => ({}))).ice || [] });
    try {
      pc.addTransceiver("video", { direction: "recvonly" });
      const lost = new Promise((r) => { pc.onconnectionstatechange = () => ["failed", "closed", "disconnected"].includes(pc.connectionState) && r(); });
      pc.ontrack = (e) => { s.media = e.streams[0] || new MediaStream([e.track]); show(s, true, "Live"); };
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
// the phone sends video only while someone looks: stop when the page is hidden, the camera goes off or is removed
document.addEventListener("visibilitychange", () => { if (document.hidden) [...streams.keys()].forEach(stop); else if (data) { drawn = ""; render(); } });

// --- videos ---
const VIDEO = { working: "Making the clean video", failed: "Couldn’t be cleaned. Originals are safe", none: "No video was recorded" };
function videoRow(i) {
  const ready = i.video === "ready" || i.video === "failed";
  const says = !i.closed ? `Still can’t see, ${lasted(i)} so far` : i.video === "ready" ? `${i.recovered}% of the view came back` : VIDEO[i.video] || "Waiting for the video";
  const row = el(ready ? "button" : "div", { className: "video" }, i.photo ? el("img", { src: i.photo, alt: "" }) : el("span", { className: "empty" }),
    el("span", {}, el("strong", { textContent: i.name }), el("span", { textContent: `${CAUSES[i.cause]}, ${clock(i.opened)}${i.closed ? `, for ${lasted(i)}` : ""}` }), el("span", { className: "soft", textContent: says })));
  if (ready) { row.dataset.id = i.id; row.setAttribute("aria-pressed", i.id === playing); row.onclick = () => { openPlayer(i); $("stage").scrollIntoView({ block: "nearest" }); }; }
  return el("li", {}, row);
}

let playing = null;
function openPlayer(i) {
  playing = i.id; markVideo();
  $("files").replaceChildren(...i.clips.map((url, n) => el("li", {}, el("a", { href: url, textContent: `Clip ${n + 1}`, download: "" }),
    el("span", { className: "soft hash", textContent: `SHA-256 ${Object.keys(i.sha256).sort().map((k) => i.sha256[k])[n]}` }))));
  const failed = i.video === "failed";
  $("watch").hidden = failed; $("proof").hidden = false;
  $("downloads").replaceChildren(...(failed ? [] : [
    el("a", { className: "button quiet", href: i.clean_url, textContent: "Download clean", download: "clean.mp4" }),
    el("a", { className: "button quiet", href: i.original_url, textContent: "Download original", download: "original.mp4" })]));
  if (failed) {
    $("stage").replaceChildren(); $("watch-note").textContent = "This video could not be enhanced. The original clips are below, untouched.";
  } else {
    const make = (src) => el("video", { src, muted: true, playsInline: true, preload: "auto" });
    const original = make(i.original_url), clean = make(i.clean_url);
    const box = el("div", { className: "stage" },
      el("figure", { className: "original" }, original, el("figcaption", { className: "tag", textContent: "Original" })),
      el("figure", { className: "top" }, clean, el("figcaption", { className: "tag", textContent: "Cleaned" })));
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
    clean.onloadedmetadata = () => { clean.currentTime = original.currentTime = clean.duration / 2; };  // the clip starts before the view went white
    seek.oninput = () => { clean.currentTime = original.currentTime = seek.value * (clean.duration || 0); };
    $("stage").replaceChildren(box, el("div", { className: "player" }, play, seek, time));
    mode("wipe");
    $("watch-note").textContent = `${i.name}, ${clock(i.opened)}. About ${i.recovered}% of the view came back.` + (i.recovered < 100 ? " Stripes mark the parts where nothing got through." : "") + " The clean video is for looking at. The original is the record.";
  }
}
function mode(name) {
  document.querySelector("#stage .stage")?.setAttribute("data-mode", name);
  document.querySelectorAll("#watch [data-mode]").forEach((b) => b.setAttribute("aria-pressed", b.dataset.mode === name));
}
document.querySelectorAll("#watch [data-mode]").forEach((b) => { b.onclick = () => mode(b.dataset.mode); });
function markVideo() { document.querySelectorAll("#videos button").forEach((b) => b.setAttribute("aria-pressed", b.dataset.id === playing)); }

// --- fog report ---
const night = (ms) => new Date(ms).toLocaleDateString("en-IN", { weekday: "long", timeZone: "Asia/Kolkata" });
async function report() {
  const camera = $("report-camera").value;
  let r;
  try { r = await ask("GET", `/sites/${encodeURIComponent(SITE)}/report${camera ? `/${encodeURIComponent(camera)}` : ""}`, TOKEN); } catch (e) { $("error").textContent = e.message; return; }
  if (camera !== $("report-camera").value) return;  // another camera was picked meanwhile
  const most = Math.max(...r.nights.map((n) => n.fog)), scale = Math.max(most, 3600000);  // at least an hour, so a short night looks short
  const worst = r.nights.findIndex((n) => n.fog === most);
  $("total").textContent = !most ? `No fog${r.camera ? ` at ${r.camera}` : ""} in the last 7 nights` : `${worst === 6 ? "Tonight" : night(r.nights[worst].start)} was the worst of it: ${spell(most)} of fog${r.camera ? ` at ${r.camera}` : ""}`;
  $("nights").replaceChildren(...r.nights.map((n, i) => {
    const col = el("i", { className: most && i === worst ? "worst" : "" });
    col.style.setProperty("--h", n.fog / scale);
    return el("li", {}, el("strong", { textContent: n.fog ? spell(n.fog) : "None" }), col, el("span", { textContent: i === 6 ? "Tonight" : night(n.start).slice(0, 3) }));
  }));
  const cell = (text) => el("td", { textContent: text }), time = (ms) => cell(ms ? spell(ms) : "None");
  $("report-rows").replaceChildren(...r.cameras.map((c) => el("tr", {}, el("th", { scope: "row", textContent: c.name }), time(c.fog), time(c.lens), time(c.other),
    cell(c.times || "Never"), cell(c.times ? `${c.answered} of ${c.times}` : "-"), cell(c.response == null ? "-" : spell(c.response)))));
}
$("report-camera").onchange = report;

const ROLE = { owner: "Admin", act: "Guard", view: "View only" };
function render() {
  $("name").textContent = data.name || data.site.replaceAll("-", " ");
  $("role").textContent = ROLE[data.owner ? "owner" : data.can_act ? "act" : "view"];
  $("demo-note").hidden = data.site !== "demo-society";
  document.querySelectorAll("[data-owner]").forEach((t) => { t.hidden = !data.owner; });
  const open = data.incidents.filter((i) => !i.closed), all = data.cameras.filter((c) => c.state !== "new");
  if (!data.cameras.some((c) => c.id === chosen)) chosen = (data.cameras.find((c) => c.id === (data.incidents.find((i) => i.id === wanted) || open[0])?.camera) || all[0] || data.cameras[0])?.id;
  const sig = JSON.stringify([$("only").value, data.owner, data.cameras.map((c) => [c.id, c.state, c.name, c.seen && ago(c.seen), c.picture_kind, c.picture_at, c.clip_at]), data.incidents.map((i) => [i.id, i.action, i.acked, i.closed, i.video]), Math.floor(Date.now() / 60000)]);
  if (sig === drawn) return; // do not redraw under someone's finger
  drawn = sig;
  $("now-count").hidden = !open.length; $("now-count").textContent = open.length;
  $("jobs").replaceChildren(...(open.length ? open.map(job) : [calm()]));
  for (const id of streams.keys()) if (!data.cameras.some((c) => c.id === id && isLive(c))) stop(id);
  bigView();
  fill($("cameras"), ...data.cameras.map(tile));
  streams.forEach(feed);
  document.querySelectorAll("#tab-now video[src]").forEach((v) => v.play().catch(() => {}));
  dayLines();
  const names = [...new Map(data.incidents.map((i) => [i.camera, i.name]).concat(data.cameras.map((c) => [c.id, c.name])))];
  choices($("only"), names); choices($("report-camera"), all.map((c) => [c.id, c.name]));
  const pick = $("only").value, mine = data.incidents.filter((i) => !pick || i.camera === pick);
  $("videos").replaceChildren(...mine.map(videoRow), ...(mine.length ? [] : [el("li", { className: "soft", textContent: "Nothing to show. Every camera could see." })]));
  if (data.owner) {
    $("setup").replaceChildren(...data.cameras.map(setupRow), ...(data.cameras.length ? [] : [el("li", { className: "soft", textContent: "None yet." })]));
    for (const [who, token, words] of [["duty", data.duty_token, "Saaf Nazar alerts for the guard on duty"], ["view", data.view_token, "Saaf Nazar cameras, to look at"]]) {
      const link = `${here}site.html#site=${data.site}&token=${token}`, button = document.querySelector(`[data-copy=${who}]`);
      $(`${who}-wa`).href = whatsapp(`${words}: ${link}`);
      button.onclick = () => copy(button, link, "Copy link");
    }
  }
  const first = wanted && data.incidents.find((x) => x.id === wanted && (x.video === "ready" || x.video === "failed"));
  if (first) { wanted = null; tab("videos"); openPlayer(first); } // opened from the "video ready" message
  newestVideo();
}
function newestVideo() {  // the Videos tab opens on the latest one
  if ($("tab-videos").hidden || !data) return;
  const newest = data.incidents.find((i) => i.video === "ready");
  if (!playing && newest) openPlayer(newest);
  else if (!playing) $("stage").replaceChildren(el("p", { className: "shot empty", textContent: "The next time a camera goes white, its clean video lands here." }));
}
function choices(select, list) {
  const kept = select.value;
  select.replaceChildren(el("option", { value: "", textContent: "All cameras" }), ...list.map(([id, name]) => el("option", { value: id, textContent: name, selected: id === kept })));
}
async function load() {
  try { data = await ask("GET", `/sites/${encodeURIComponent(SITE)}`, TOKEN); $("error").textContent = ""; render(); }
  catch (e) {
    if (e.status === 403 && !params.get("site")) { session(null); location.href = "login.html"; return; } // an old login
    $("error").textContent = e.message;
  }
}

$("only").onchange = render;
function tab(name) {
  if (!$(`tab-${name}`) || (name === "setup" && !data?.owner)) name = "now";
  document.querySelectorAll("[data-tab]").forEach((t) => t.setAttribute("aria-selected", t.dataset.tab === name));
  document.querySelectorAll("[role=tabpanel]").forEach((p) => { p.hidden = p.id !== `tab-${name}`; });
  document.querySelector(`[data-tab=${name}]`).scrollIntoView({ block: "nearest", inline: "nearest" });
  sessionStorage.setItem("saaf-tab", name);
  if (name === "report") report();
  if (name === "videos") newestVideo();
  if (name !== "videos") document.querySelectorAll("#stage video").forEach((v) => v.pause());
}
document.querySelectorAll("[data-tab]").forEach((t) => { t.onclick = () => tab(t.dataset.tab); });
$("add-camera").onsubmit = async (e) => {
  e.preventDefault();
  const button = e.submitter, name = $("camera-name").value; button.disabled = true; $("added").textContent = "";
  try {
    const made = await ask("POST", "/cameras", TOKEN, { site: SITE, name });
    $("camera-name").value = ""; await load();
    $("added").textContent = `${name} added. Now send its link to the phone that will watch.`;
    $(`setup-${made.id}`)?.classList.add("fresh");
  } catch (err) { $("error").textContent = err.message; }
  button.disabled = false;
};
$("logout").hidden = !login || !!params.get("site");
$("logout").onclick = () => { session(null); location.href = "index.html"; };

if (!SITE || !TOKEN) location.href = "login.html";
else { load().then(() => tab(sessionStorage.getItem("saaf-tab") || "now")); setInterval(() => { if (!document.hidden) load(); }, 5000); }

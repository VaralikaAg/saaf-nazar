"use strict";
const SITE = params.get("site"), TOKEN = params.get("token");
let data = null, wanted = params.get("incident"), drawn = "";
const clock = (ms) => new Date(ms).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
const ago = (ms) => { const m = Math.round((Date.now() - ms) / 60000); return m < 1 ? "just now" : m < 60 ? `${m} min ago` : clock(ms); };
const lasted = (i) => { const m = Math.max(1, Math.round(((i.closed || Date.now()) - i.opened) / 60000)); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`; };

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

const VIDEO = { working: "Making the clean video", failed: "Could not be enhanced", none: "No video was recorded" };
function row(i) {
  const li = el("li", {}, el("strong", { textContent: i.name }), el("span", { textContent: CAUSES[i.cause] }),
    el("span", { className: "soft", textContent: `${clock(i.opened)}, ${i.closed ? lasted(i) : `still blind after ${lasted(i)}`}` }));
  const end = i.video === "ready" || i.video === "failed"
    ? el("button", { className: "quiet", textContent: i.video === "ready" ? "Watch clean video" : "See originals", onclick: () => { wanted = i.id; open(); $("watch").scrollIntoView({ behavior: "smooth" }); } })
    : el("span", { className: "soft", textContent: i.closed ? VIDEO[i.video] || "Waiting for the video" : "" });
  end.classList.add("end"); li.append(end);
  return li;
}

function open() {
  const i = data.incidents.find((x) => x.id === wanted && (x.video === "ready" || x.video === "failed"));
  if (!i || $("watch").dataset.id === i.id) return;
  $("watch").dataset.id = i.id; $("watch").hidden = false;
  $("watch-title").textContent = `${i.name}, ${clock(i.opened)}`;
  $("files").replaceChildren(...i.clips.map((url, n) => el("li", {}, el("a", { href: url, textContent: `Clip ${n + 1}`, download: "" }),
    el("span", { className: "soft hash", textContent: `SHA-256 ${Object.keys(i.sha256).sort().map((k) => i.sha256[k])[n]}` }))));
  if (i.video === "failed") {
    $("stage").replaceChildren(); $("watch-note").textContent = "This video could not be enhanced. The original clips are below.";
    return;
  }
  const make = (src) => el("video", { src, muted: true, playsInline: true, preload: "auto" });
  const hazy = make(i.original_url), clean = make(i.clean_url), box = el("div", { className: "wipe hint" }, hazy, el("div", { className: "top" }, clean));
  wiper(box);
  const play = el("button", { textContent: "Play" }), seek = el("input", { type: "range", min: 0, max: 1, step: "any", value: 0, ariaLabel: "Position in the video" });
  play.onclick = () => { if (clean.paused) { if (clean.ended) clean.currentTime = 0; hazy.currentTime = clean.currentTime; clean.play(); hazy.play(); } else { clean.pause(); hazy.pause(); } };
  clean.onplay = () => { play.textContent = "Pause"; }; clean.onpause = () => { play.textContent = "Play"; hazy.pause(); };
  clean.ontimeupdate = () => { seek.value = clean.currentTime / (clean.duration || 1); if (Math.abs(hazy.currentTime - clean.currentTime) > 0.15) hazy.currentTime = clean.currentTime; };
  seek.oninput = () => { clean.currentTime = hazy.currentTime = seek.value * (clean.duration || 0); };
  $("stage").replaceChildren(box, el("div", { className: "sides" }, el("span", { textContent: "Clean" }), el("span", { textContent: "Original" })),
    el("div", { className: "player" }, play, seek, el("a", { className: "button quiet", href: i.clean_url, textContent: "Download", download: "clean.mp4" })));
  $("watch-note").textContent = `Drag the cloth to compare. Roughly ${i.recovered}% of the view could be recovered (an estimate).` + (i.recovered < 100 ? " Striped areas had nothing left to recover." : "");
}

function render() {
  $("name").textContent = data.site.replaceAll("-", " ");
  const now = data.incidents.filter((i) => !i.closed);
  const sig = JSON.stringify([data.cameras.map((c) => [c.id, c.state, c.name]), data.incidents.map((i) => [i.id, i.action, i.acked, i.closed, i.video]), Math.floor(Date.now() / 60000)]);
  if (sig === drawn) return; // do not redraw under someone's finger
  drawn = sig;
  const blind = now.length, all = data.cameras.filter((c) => c.state !== "new").length;
  $("jobs").replaceChildren(...now.map(job), ...(blind ? [] : [el("p", { className: "all-clear", textContent: all ? `${all === 1 ? "The camera" : `All ${all} cameras`} can see. Nothing to do.` : "No camera is watching yet. Open a camera link on a phone to start." })]));
  $("incidents").replaceChildren(...(data.incidents.length ? data.incidents.map(row) : [el("li", { className: "soft", textContent: "None in the last 7 days." })]));
  $("cameras").replaceChildren(...data.cameras.map((c) => el("li", {}, el("strong", { textContent: c.name }),
    el("span", { className: c.state === "clear" ? "ok" : c.state === "new" ? "soft" : "bad", textContent: CAUSES[c.state] }),
    el("span", { className: "soft end", textContent: c.seen ? `last picture ${ago(c.seen)}` : "" }))));
  open();
}
async function load() {
  try { data = await ask("GET", `/sites/${encodeURIComponent(SITE)}`, TOKEN); $("error").textContent = ""; render(); }
  catch (e) { $("error").textContent = e.message; }
}
if (!SITE || !TOKEN) $("error").textContent = "This link is incomplete. Ask for the site link again.";
else { $("report").href = `report.html#site=${SITE}&token=${TOKEN}`; load(); setInterval(() => { if (!document.hidden) load(); }, 5000); }

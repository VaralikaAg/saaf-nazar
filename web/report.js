"use strict";
const SITE = params.get("site"), TOKEN = params.get("token"), CAMERA = params.get("camera");
const spell = (ms) => { const m = ms ? Math.max(1, Math.round(ms / 60000)) : 0; return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}`; };
const night = (ms) => new Date(ms).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", timeZone: "Asia/Kolkata" });

// Fog minutes per night as columns on a fixed scale (at least 1 hour), so a short night looks short.
const STEPS = [60, 120, 180, 240, 360, 480, 720];
function chart(nights) {
  const most = Math.max(...nights.map((n) => n.fog)) / 60000;
  const top = STEPS.find((s) => s >= most) || Math.ceil(most / 60) * 60;
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => f * top);
  const worst = nights.reduce((a, n) => (n.fog > a.fog ? n : a), nights[0]);
  $("chart").replaceChildren(
    el("div", { className: "y" }, ...ticks.reverse().map((m) => el("span", { textContent: m ? spell(m * 60000) : "0" }))),
    el("div", { className: "plot" },
      ...ticks.map((m) => { const g = el("i", { className: "grid" }); g.style.bottom = `${100 * m / top}%`; return g; }),
      ...nights.map((n) => {
        const bar = el("span", { className: "col" });
        bar.style.height = `${Math.max(n.fog ? 1.5 : 0, 100 * n.fog / 60000 / top)}%`;
        const text = `${night(n.start)}: ${n.fog ? `${spell(n.fog)} of fog` : "no fog"}`;
        const slot = el("div", { className: "slot", tabIndex: 0, ariaLabel: text },
          n === worst && n.fog ? el("span", { className: "value", textContent: spell(n.fog) }) : null, bar);
        slot.dataset.tip = text;
        return slot;
      })),
    el("div", { className: "x" }, ...nights.map((n) => el("span", { textContent: night(n.start).replace(",", "") }))));
}

function render(r) {
  const fog = r.nights.map((n) => n.fog), most = Math.max(...fog, 1);
  $("name").textContent = r.site.replaceAll("-", " ");
  $("total").textContent = `${r.camera ? `${r.camera}: ` : ""}${spell(fog.reduce((a, b) => a + b))} of fog in the last 7 nights`;
  $("scope").textContent = r.camera ? `Time when this camera was blind because of fog. A night runs from noon to noon.` : "Time when at least one camera was blind because of fog. A night runs from noon to noon.";
  $("all").hidden = !r.camera;
  $("per-camera").textContent = r.camera ? "Blind time, by cause" : "Blind time for each camera";
  $("all").href = `report.html#site=${SITE}&token=${TOKEN}`;
  chart(r.nights);
  $("nights").replaceChildren(...r.nights.map((n) => {
    const bar = el("span", { className: "bar" });
    bar.style.width = `${100 * n.fog / most}%`;
    return el("li", {}, el("span", { className: "soft", textContent: night(n.start) }), el("span", {}, bar), el("span", { textContent: n.fog ? spell(n.fog) : "None" }));
  }));
  const cell = (text) => el("td", { textContent: text });
  $("cameras").replaceChildren(...r.cameras.map((c) => el("tr", {}, el("th", { scope: "row", textContent: c.name }),
    cell(spell(c.fog)), cell(spell(c.lens)), cell(spell(c.other)), cell(c.times), cell(c.times ? `${c.answered} of ${c.times}` : "-"), cell(c.response == null ? "-" : spell(c.response)))));
  $("back").href = `site.html#site=${SITE}&token=${TOKEN}`;
  $("report").hidden = false;
}
if (!SITE || !TOKEN) $("error").textContent = "This link is incomplete. Ask for the site link again.";
else ask("GET", `/sites/${encodeURIComponent(SITE)}/report${CAMERA ? `/${encodeURIComponent(CAMERA)}` : ""}`, TOKEN).then(render, (e) => { $("error").textContent = e.status ? e.message : "No connection. Reload this page to try again."; });
window.onhashchange = () => location.reload(); // from one camera to the whole society

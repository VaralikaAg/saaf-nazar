"use strict";
const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.hash.slice(1)); // after #, so keys never reach a server log

async function ask(method, path, key, body) {
  const json = body && !(body instanceof Blob);
  let reply;
  try {
    reply = await fetch(window.API + path, {
      method, headers: { "x-key": key, ...(body && { "content-type": json ? "application/json" : "image/jpeg" }) },
      body: json ? JSON.stringify(body) : body, signal: AbortSignal.timeout(30000),
    });
  } catch { throw Object.assign(new Error("No connection. Trying again."), { status: 0 }); }
  const data = await reply.json().catch(() => ({}));
  if (!reply.ok) throw Object.assign(new Error(data.error || "The server had a problem. Try again."), { status: reply.status });
  return data;
}

// The society's login, kept on this device. Pass a value to save it, null to log out.
function session(value) {
  if (value !== undefined) value ? localStorage.setItem("saaf-login", JSON.stringify(value)) : localStorage.removeItem("saaf-login");
  try { return JSON.parse(localStorage.getItem("saaf-login")); } catch { return null; }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Live video setup: wait until every address is known, so one note carries them all.
const settled = (pc) => new Promise((r) => {
  if (pc.iceGatheringState === "complete") return r();
  pc.addEventListener("icegatheringstatechange", () => pc.iceGatheringState === "complete" && r());
  setTimeout(r, 4000);
});

function el(tag, props = {}, ...kids) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...kids.filter((k) => k != null));
  return node;
}

const TASKS = {
  lens: ["शीशा पोंछें", "Wipe the lens"],
  wipe_first: ["एक बार शीशा पोंछें। फिर भी सफ़ेद रहे, तो वहाँ जाकर खड़े हों", "Wipe once. If it stays white, go and stand there"],
  fog: ["वहाँ जाकर खड़े हों", "Fog. Wiping will not help, go and stand there"],
  covered: ["कैमरे से ढक्कन हटाएँ", "Uncover the camera"],
  too_dark: ["लाइट जाँचें", "Too dark. Check the light"],
  offline: ["बिजली और इंटरनेट जाँचें", "No picture. Check power and internet"],
  unclear: ["कैमरा जाँचें", "View lost, cause unclear. Check this camera"],
  cobweb: ["जाला हटाएँ", "Remove the cobweb"],
};
const CAUSES = { clear: "Can see", new: "Not set up yet", lens: "Lens blocked", fog: "Fog", covered: "Covered", too_dark: "Too dark", offline: "No picture" };
const CLOTH = '<svg viewBox="0 0 72 60" aria-hidden="true"><path d="M8 12q14-9 28-3t29-3q3 12-1 22t2 23q-15 7-29 2T9 55q-4-11 0-21T8 12z" fill="#ffb52e" stroke="#17222c" stroke-width="2"/><path d="M19 17q4 14-1 29M36 14q-4 16 1 33M53 14q4 13-1 30" fill="none" stroke="#17222c" stroke-width="1.5" opacity=".45"/></svg>';

function wiper(box) { // box holds the hazy layer, then .top with the clean one
  const range = el("input", { type: "range", min: 0, max: 100, value: 50, ariaLabel: "Wipe between clean and original" });
  const cloth = el("div", { className: "cloth", innerHTML: CLOTH });
  range.oninput = () => { box.classList.remove("hint"); box.style.setProperty("--at", range.value + "%"); };
  box.append(range, cloth);
}

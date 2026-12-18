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
  const data = await reply.json().catch(() => null);  // null: something else answered, such as a Wi-Fi login page
  if (!reply.ok || !data) throw Object.assign(new Error(data?.error || "The server had a problem. Try again."), { status: reply.status });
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

// Hindi order, the same in English, and why
const TASKS = {
  lens: ["कपड़े से शीशा पोंछें", "Wipe the lens", "The trouble is on the glass, not in the air. A cloth will fix it."],
  wipe_first: ["एक बार शीशा पोंछें। फिर भी सफ़ेद रहे, तो वहाँ जाकर खड़े हों", "Wipe once. If it stays white, go and stand there", "It could be mist or fog, so try the cloth first."],
  fog: ["वहाँ जाकर खड़े हों", "Go and stand there", "It’s fog. Wiping will not help."],
  covered: ["कैमरे से ढक्कन हटाएँ", "Uncover the camera", "Something is in front of the lens."],
  too_dark: ["लाइट जाँचें", "Check the light", "It’s too dark there to see anything."],
  offline: ["बिजली और इंटरनेट जाँचें", "Check power and internet", "The camera has stopped sending pictures."],
  unclear: ["कैमरा जाँचें", "Check this camera", "It can’t see, and we can’t tell why."],
  cobweb: ["जाला हटाएँ", "Remove the cobweb", "There’s a web across the lens."],
};
const CAUSES = { clear: "Can see", new: "Not set up yet", lens: "Lens needs a wipe", fog: "Fog", covered: "Covered", too_dark: "Too dark", offline: "No picture" };
const ARROWS = '<svg viewBox="0 0 26 14" aria-hidden="true"><path d="M7 1 1 7l6 6M19 1l6 6-6 6"/></svg>';

function wiper(box) { // box holds the original, then .top with the clean one
  const range = el("input", { type: "range", min: 0, max: 100, value: 50, ariaLabel: "Compare original and clean video" });
  range.oninput = () => box.style.setProperty("--at", range.value + "%");
  box.append(range, el("div", { className: "cut", innerHTML: ARROWS }));
}

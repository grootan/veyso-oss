/**
 * Captures what the user actually did, so Veyso can focus the video on it.
 *
 * This is the whole reason the extension exists. A screen recording tells you
 * the picture changed; only a script running in the page can tell you a click
 * landed on the button labelled "Create Project". That label goes straight into
 * the timeline as a callout and a caption.
 *
 * Coordinates are normalised against the viewport (0..1). Because the recorder
 * captures the *tab*, the viewport is the video frame, so these numbers survive
 * any resolution or devicePixelRatio without conversion.
 */

/** Populated when the background script says a recording has begun. */
let startedAt = null;
let actions = [];

const MAX_ACTIONS = 500;
const TYPING_IDLE_MS = 900;

let typing = null;
let typingTimer = null;
let lastScrollAt = 0;

const now = () => Date.now();
const clamp01 = (value) => Math.min(1, Math.max(0, value));

/**
 * The element's on-screen box as a fraction of the viewport, clamped so a
 * partially scrolled-off element still produces a rectangle the timeline schema
 * will accept (it requires x+width <= 1 and a positive area).
 */
function normalisedRect(element) {
  if (!element || typeof element.getBoundingClientRect !== "function") return undefined;
  const box = element.getBoundingClientRect();
  if (box.width <= 0 || box.height <= 0) return undefined;

  const vw = window.innerWidth || 1;
  const vh = window.innerHeight || 1;

  const x = clamp01(box.left / vw);
  const y = clamp01(box.top / vh);
  const width = clamp01(box.width / vw - Math.max(0, -box.left / vw));
  const height = clamp01(box.height / vh - Math.max(0, -box.top / vh));

  const fittedWidth = Math.min(width, 1 - x);
  const fittedHeight = Math.min(height, 1 - y);
  if (fittedWidth <= 0.002 || fittedHeight <= 0.002) return undefined;

  return {
    x: Number(x.toFixed(4)),
    y: Number(y.toFixed(4)),
    width: Number(fittedWidth.toFixed(4)),
    height: Number(fittedHeight.toFixed(4)),
  };
}

/**
 * `value` is the visible caption on these, and user-entered data on everything
 * else. A password field shows dots on screen but holds the password in
 * `value`, so reading it indiscriminately would capture in plaintext the one
 * thing the page took care to hide — and we would then store it, and render it
 * into the finished video as a callout.
 */
const VALUE_IS_A_CAPTION = new Set(["submit", "button", "reset"]);

function captionValue(element) {
  if (element?.tagName?.toLowerCase() !== "input") return undefined;
  const type = (element.getAttribute("type") ?? "text").toLowerCase();
  return VALUE_IS_A_CAPTION.has(type) ? element.value : undefined;
}

/**
 * A human-readable name for what was interacted with. Visible text first — that
 * is what the viewer sees and what reads best in a callout — then the
 * accessibility affordances, then a bare tag name as a last resort.
 *
 * Everything here is either already on screen (and therefore already in the
 * recording) or is a static attribute. Nothing the user typed is read.
 */
function labelFor(element) {
  if (!element) return undefined;

  const candidates = [
    element.getAttribute?.("aria-label"),
    element.innerText,
    captionValue(element),
    element.getAttribute?.("placeholder"),
    element.getAttribute?.("title"),
    element.getAttribute?.("alt"),
    element.getAttribute?.("name"),
  ];

  for (const candidate of candidates) {
    const text = String(candidate ?? "")
      .replace(/\s+/g, " ")
      .trim();
    // Long text is a container, not a control; a label that long is noise.
    if (text.length > 0 && text.length <= 80) return text;
  }

  const tag = element.tagName ? element.tagName.toLowerCase() : "element";
  return tag === "div" || tag === "span" ? undefined : tag;
}

/** Walks up to the nearest thing that looks like a control. */
function interactiveTarget(element) {
  let node = element;
  for (let depth = 0; node && depth < 5; depth += 1) {
    const tag = node.tagName?.toLowerCase();
    if (
      tag === "button" ||
      tag === "a" ||
      tag === "input" ||
      tag === "select" ||
      tag === "textarea" ||
      node.getAttribute?.("role") === "button" ||
      node.getAttribute?.("role") === "link"
    ) {
      return node;
    }
    node = node.parentElement;
  }
  return element;
}

function record(type, element, label) {
  if (startedAt === null || actions.length >= MAX_ACTIONS) return;

  const timestamp = Number(((now() - startedAt) / 1000).toFixed(3));
  if (timestamp < 0) return;

  actions.push({
    id: `a${actions.length + 1}`,
    timestamp,
    type,
    source: "metadata",
    target: normalisedRect(element),
    label: label ?? labelFor(element),
    confidence: 1,
  });
}

/** Keystrokes are collapsed into one action per field, at the moment typing stops. */
function flushTyping() {
  if (!typing) return;
  const { element, label, at } = typing;
  typing = null;
  if (startedAt === null) return;

  const timestamp = Number(((at - startedAt) / 1000).toFixed(3));
  if (timestamp < 0 || actions.length >= MAX_ACTIONS) return;

  actions.push({
    id: `a${actions.length + 1}`,
    timestamp,
    type: "typing",
    source: "metadata",
    target: normalisedRect(element),
    label,
    confidence: 1,
  });
}

document.addEventListener(
  "click",
  (event) => {
    const element = interactiveTarget(event.target);
    // A click ends any typing run, and must be ordered after it.
    flushTyping();
    record("click", element);
  },
  true,
);

document.addEventListener(
  "input",
  (event) => {
    if (startedAt === null) return;
    const element = event.target;
    if (typing?.element !== element) {
      flushTyping();
      typing = { element, label: labelFor(element), at: now() };
    }
    clearTimeout(typingTimer);
    typingTimer = setTimeout(flushTyping, TYPING_IDLE_MS);
  },
  true,
);

window.addEventListener(
  "scroll",
  () => {
    if (startedAt === null) return;
    // Scrolling fires continuously; one action per second is plenty to drive a
    // focus effect and keeps the list readable in the editor.
    if (now() - lastScrollAt < 1000) return;
    lastScrollAt = now();
    record("scroll", document.documentElement, "Scrolled");
  },
  { capture: true, passive: true },
);

window.addEventListener("beforeunload", () => {
  flushTyping();
  if (actions.length > 0) chrome.runtime.sendMessage({ type: "actions:partial", actions }).catch(() => {});
});

// -- Portal bridge ------------------------------------------------------------
//
// Veyso runs in an ordinary tab, so it cannot talk to the extension
// directly without knowing its id. This content script is already injected
// there, so it acts as the relay: the page posts a window message, we forward it
// over the extension channel.
//
// Restricted to the server this browser records into. Any site can postMessage,
// and the only thing this exposes is "record into project X", but there is no
// reason to let a random page reach it.

/** Where a fresh install looks. Mirrors `DEFAULT_SERVER_ORIGIN` in connection.js. */
const DEFAULT_SERVER_ORIGIN = "http://localhost:8080";

/**
 * Whether this page is the Veyso the extension records into.
 *
 * The configured server, plus loopback for developing against a local web app
 * on its own port.
 */
async function isPortal() {
  const { serverOrigin = DEFAULT_SERVER_ORIGIN } = await chrome.storage.local.get("serverOrigin");
  return (
    window.location.origin === serverOrigin ||
    /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(window.location.origin)
  );
}

function bridgePortal() {
  window.addEventListener("message", (event) => {
    if (event.source !== window) return;
    const data = event.data;
    if (data?.source !== "veyso-portal") return;

    if (data.type === "ping") {
      window.postMessage(
        { source: "veyso-extension", type: "pong", version: chrome.runtime.getManifest().version },
        window.location.origin,
      );
      return;
    }

    if (data.type === "arm") {
      chrome.runtime
        .sendMessage({ type: "recording:arm", projectId: data.projectId, projectName: data.projectName })
        .then(() => {
          window.postMessage(
            { source: "veyso-extension", type: "armed", projectId: data.projectId },
            window.location.origin,
          );
        })
        .catch(() => {
          window.postMessage(
            { source: "veyso-extension", type: "error", message: "Could not reach the extension" },
            window.location.origin,
          );
        });
    }
  });

  // A DOM marker as well as the message below. Messages are a race — the page
  // may mount its listener after this script has already announced itself —
  // whereas an attribute is simply there to be read at any time. It doubles as
  // the diagnostic: in the portal's console,
  //   document.documentElement.dataset.veysoRecorder
  // returns the version when the bridge is live.
  document.documentElement.dataset.veysoRecorder = chrome.runtime.getManifest().version;

  // Announce on load so a portal page that was already open notices the
  // extension the moment it is installed.
  window.postMessage(
    { source: "veyso-extension", type: "pong", version: chrome.runtime.getManifest().version },
    window.location.origin,
  );
}

isPortal()
  .then((portal) => {
    if (portal) bridgePortal();
  })
  .catch(() => {
    /* storage unavailable: the page recorder still works, the bridge does not */
  });

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === "recording:started") {
    startedAt = message.startedAt;
    actions = [];
    // A navigation replaces this script, so the page announces itself and the
    // background script re-sends the start time.
    sendResponse({ ok: true });
    return true;
  }

  if (message?.type === "recording:stopped") {
    flushTyping();
    const captured = actions;
    actions = [];
    startedAt = null;
    sendResponse({ actions: captured });
    return true;
  }

  if (message?.type === "recording:collect") {
    flushTyping();
    sendResponse({ actions });
    return true;
  }

  return false;
});

// Survive navigations within the recorded tab: ask whether a recording is live.
chrome.runtime
  .sendMessage({ type: "recording:query" })
  .then((response) => {
    if (response?.recording) startedAt = response.startedAt;
  })
  .catch(() => {});

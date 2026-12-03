/**
 * The popup is a thin control surface. All the state lives in the background
 * script, because a popup is destroyed the moment it loses focus — it has to be
 * able to reopen mid-recording and show the truth.
 */

import { getServerOrigin, parseOrigin, serverStatus, setServerOrigin } from "./connection.js";

const el = (id) => document.getElementById(id);

/** Every top-level view. Exactly one is ever visible. */
const SECTIONS = ["idle", "live", "busy"];

let elapsedTimer = null;

/**
 * Keeps the frame the height of its content.
 *
 * The panel is an iframe, and an iframe has no opinion about its content's
 * height — left alone it is whatever was guessed, with dead space under a short
 * view and its last line cut off on a tall one. Harmless when there is no page
 * listening, which is the case in the popup and the standalone window.
 *
 * Observed rather than measured at each view switch, because most of what
 * changes the height happens nowhere near one: the level meter appears when the
 * microphone stream resolves, its caption swaps between one line and two as
 * sound comes and goes, and errors, the armed note and the server status all
 * reveal themselves on their own schedule. Measuring at the switches meant the
 * frame was sized for a view that had not finished arriving — the hint under
 * the record button was clipped clean off the bottom by the meter appearing
 * after it. A call at each of those sites is a list that goes stale the next
 * time someone reveals something; watching the document does not.
 */
const watchHeight = () => {
  if (window.top === window) return;
  let last = 0;
  const post = () => {
    const height = Math.ceil(document.documentElement.getBoundingClientRect().height);
    // `scrollHeight` is the viewport in a frame, not the content; the box is
    // the thing that tracks what is actually drawn.
    if (height === 0 || height === last) return;
    last = height;
    toPanel({ type: "panel:height", height });
  };
  new ResizeObserver(post).observe(document.documentElement);
  post();
};

/**
 * Talks to the content script hosting this frame.
 *
 * `postMessage` to the parent, not `chrome.runtime.sendMessage`. A message sent
 * on the runtime channel from an extension page goes to the extension's own
 * contexts — the worker and other extension pages — and never to the content
 * script of the tab this frame happens to be sitting in. The two are only a
 * frame apart, so the frame boundary is the right channel.
 */
const toPanel = (message) => {
  if (window.top === window) return;
  window.parent.postMessage({ source: "veyso-panel", ...message }, "*");
};

/** Closes the panel, when there is one. In a window, closes the window. */
const dismiss = () => {
  if (window.top === window) window.close();
  else toPanel({ type: "panel:close" });
};

const show = (section) => {
  for (const id of SECTIONS) el(id).hidden = id !== section;
};

function fail(message) {
  el("error").textContent = message;
  el("error").hidden = false;
}

const clearError = () => {
  el("error").hidden = true;
  el("done").hidden = true;
};

/**
 * What a take will be called.
 *
 * The popup used to ask, with the tab title as a fallback nobody reached. An
 * upload takes its name from its file and a recording takes it from its tab —
 * both arrive already called something, and renaming lives in the editor.
 */
const nameForTab = (tab) => tab?.title?.trim() || "Screen recording";

function startElapsed(startedAt) {
  const tick = () => {
    const seconds = Math.max(0, Math.floor((Date.now() - startedAt) / 1000));
    el("elapsed").textContent = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
  };
  tick();
  clearInterval(elapsedTimer);
  elapsedTimer = setInterval(tick, 1000);
  el("elapsed").hidden = false;
  el("mark").dataset.live = "true";
}

function stopElapsed() {
  clearInterval(elapsedTimer);
  el("elapsed").hidden = true;
  delete el("mark").dataset.live;
}

// -- Microphone ---------------------------------------------------------------

let meterStream = null;
let meterContext = null;
let meterFrame = null;

/**
 * Lists the available inputs. Labels are only exposed once the extension has
 * been granted microphone access, so this asks for a stream first — with the
 * `audioCapture` permission in the manifest that grants silently rather than
 * prompting.
 */
async function loadMicrophones() {
  const select = el("mic");
  const remembered = (await chrome.storage.local.get("micDeviceId")).micDeviceId ?? "default";

  select.innerHTML = "";
  select.append(new Option("Default microphone", "default"));

  try {
    // Held only long enough to unlock the device labels; the meter opens its own.
    const probe = await navigator.mediaDevices.getUserMedia({ audio: true });
    probe.getTracks().forEach((track) => track.stop());

    const devices = await navigator.mediaDevices.enumerateDevices();
    for (const device of devices.filter((candidate) => candidate.kind === "audioinput")) {
      if (device.deviceId === "default" || !device.deviceId) continue;
      select.append(new Option(device.label || "Microphone", device.deviceId));
    }
  } catch {
    fail("Microphone unavailable — the recording will capture tab audio only.");
  }

  select.append(new Option("No microphone (tab audio only)", "none"));
  select.value = [...select.options].some((option) => option.value === remembered) ? remembered : "default";

  await startMeter();
}

/** Draws the live input so a muted or wrong microphone is obvious before recording. */
async function startMeter() {
  stopMeter();
  const deviceId = el("mic").value;
  if (deviceId === "none") {
    el("meter").hidden = true;
    return;
  }

  try {
    meterStream = await navigator.mediaDevices.getUserMedia({
      audio: deviceId === "default" ? true : { deviceId: { exact: deviceId } },
    });
  } catch {
    el("meter").hidden = true;
    return;
  }

  el("meter").hidden = false;

  meterContext = new AudioContext();
  const analyser = meterContext.createAnalyser();
  analyser.fftSize = 1024;
  meterContext.createMediaStreamSource(meterStream).connect(analyser);

  const canvas = el("wave");
  const ctx2d = canvas.getContext("2d");
  const samples = new Uint8Array(analyser.frequencyBinCount);
  const note = el("meter-note");
  let quietFrames = 0;

  // Canvas cannot read CSS custom properties, so the waveform colours have to
  // be pulled out of the stylesheet by hand. Doing that beats hardcoding hexes
  // here, which is how the meter ended up drawing in a blue that appeared
  // nowhere else in the popup.
  const tokens = getComputedStyle(document.documentElement);
  const token = (name, fallback) => tokens.getPropertyValue(name).trim() || fallback;
  const palette = {
    baseline: token("--edge-strong", "#2a323d"),
    // --scope, not --ember: the meter reports what the microphone senses, while
    // ember belongs to the record button below it. Two ember elements stacked
    // would leave the popup without a single obvious thing to press.
    live: token("--scope", "#7dd3fc"),
    quiet: token("--ink-400", "#626d7d"),
  };

  const draw = () => {
    analyser.getByteTimeDomainData(samples);

    let peak = 0;
    for (const sample of samples) peak = Math.max(peak, Math.abs(sample - 128) / 128);

    const mid = canvas.height / 2;
    ctx2d.clearRect(0, 0, canvas.width, canvas.height);

    // A baseline, so silence still looks like a working meter rather than a
    // blank box the user cannot distinguish from a broken one.
    ctx2d.strokeStyle = palette.baseline;
    ctx2d.lineWidth = 2;
    ctx2d.beginPath();
    ctx2d.moveTo(0, mid);
    ctx2d.lineTo(canvas.width, mid);
    ctx2d.stroke();

    ctx2d.strokeStyle = peak > 0.02 ? palette.live : palette.quiet;
    ctx2d.lineWidth = 3;
    ctx2d.beginPath();
    for (let x = 0; x < samples.length; x += 1) {
      // Exaggerated a little: speech at a normal level is a small deviation and
      // would otherwise look like nothing is happening.
      const y = mid + ((samples[x] - 128) / 128) * mid * 1.8;
      const px = (x / samples.length) * canvas.width;
      if (x === 0) ctx2d.moveTo(px, y);
      else ctx2d.lineTo(px, y);
    }
    ctx2d.stroke();

    // Roughly two seconds of near-silence is worth mentioning; a brief pause is not.
    quietFrames = peak > 0.02 ? 0 : quietFrames + 1;
    const silent = quietFrames > 120;
    note.dataset.silent = String(silent);
    note.textContent = silent
      ? "No sound detected — check the microphone is unmuted"
      : "Microphone is picking up sound";

    meterFrame = requestAnimationFrame(draw);
  };

  draw();
}

function stopMeter() {
  if (meterFrame) cancelAnimationFrame(meterFrame);
  meterFrame = null;
  meterStream?.getTracks().forEach((track) => track.stop());
  meterStream = null;
  void meterContext?.close();
  meterContext = null;
}

el("mic").addEventListener("change", async () => {
  await chrome.storage.local.set({ micDeviceId: el("mic").value });
  clearError();
  await startMeter();
});

// The popup is torn down whenever it loses focus; release the device with it.
window.addEventListener("pagehide", stopMeter);

// -- Actions ------------------------------------------------------------------

// -- Server -------------------------------------------------------------------

/**
 * Says where a take is going, and whether anything is there to receive it.
 *
 * Checked each time the popup opens and after every save, so an install that
 * is not running is found out here rather than after a ten-minute recording.
 */
async function showServerStatus(origin) {
  const status = el("server-status");
  status.textContent = `Checking ${origin}…`;
  delete status.dataset.reachable;
  const { reachable, text } = await serverStatus(origin);
  status.textContent = text;
  status.dataset.reachable = String(reachable);
}

/**
 * Saves the address, after Chrome has agreed the extension may talk to it.
 *
 * Host access is optional in the manifest, so it is asked for here, for this
 * one address, from the click that is the user's say-so. Declined, nothing is
 * saved and the previous address keeps working.
 */
el("server-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  clearError();
  let origin;
  try {
    origin = parseOrigin(el("server-input").value);
  } catch (error) {
    fail(error.message);
    return;
  }
  const granted = await chrome.permissions.request({ origins: [`${origin}/*`] });
  if (!granted) {
    fail(`Chrome did not allow access to ${origin}.`);
    return;
  }
  await setServerOrigin(origin);
  el("server-input").value = origin;
  await showServerStatus(origin);
});

/**
 * What the live view promises, which is not decided until the take has started.
 *
 * Whether clicks are being tracked depends on what the user picked in a dialog
 * Veyso does not draw, so it is reported rather than assumed — and reported
 * only after Chrome has said what was actually shared.
 */
const liveHint = (tracksActions) => {
  el("live-hint").textContent = tracksActions
    ? "Clicks are being tracked. Switching tabs is fine — the recording keeps going."
    : "Clicks are not tracked on this one. Switching tabs won't interrupt it.";
};

/**
 * Starts a take of whichever surface the user picks.
 *
 * The picker is not opened here. It belongs to the recorder, in the offscreen
 * document, because a captured stream can only be opened by the context that
 * asked for it — and this panel is gone the moment it closes. Pressing the
 * button asks the recorder to ask.
 */
async function begin() {
  clearError();
  el("start").disabled = true;

  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id) throw new Error("No active tab");
    // Armed by the dashboard's own "Record with extension" button, which
    // creates the project first and sends you here to fill it. Anything else
    // is a new project, named after the tab.
    const projectId = armedProjectId;
    const projectName = projectId ? null : nameForTab(tab);

    // Free the preview device before the recorder claims it.
    stopMeter();

    const result = await chrome.runtime.sendMessage({
      type: "recording:start",
      tabId: tab.id,
      projectId,
      projectName,
      micDeviceId: el("mic").value,
    });
    if (result?.error) throw new Error(result.error);

    // The picker was dismissed. Nothing started and nothing went wrong, so the
    // panel goes back to how it was rather than reporting a failure.
    if (result?.cancelled) {
      await startMeter();
      return;
    }

    // The picker was dismissed. Nothing went wrong and nothing started, so the
    // panel goes back to how it was rather than reporting a failure.
    if (result?.cancelled) {
      await startMeter();
      return;
    }

    if (el("mic").value !== "none" && result.micActive === false) {
      fail("Recording started, but the microphone could not be opened — tab audio only.");
    }

    el("live-name").textContent = projectName ?? armedProjectName ?? "the waiting project";
    liveHint(result.tracksActions);
    startElapsed(result.startedAt);
    show("live");
    // Out of the way before the first frame. The panel is drawn into the page,
    // so a panel still open is a panel in the video of that page.
    dismiss();
  } catch (error) {
    fail(error.message);
  } finally {
    el("start").disabled = false;
  }
}

el("start").addEventListener("click", () => begin());

el("stop").addEventListener("click", async () => {
  clearError();
  el("stop").disabled = true;
  el("busy-note").textContent = "Uploading the recording…";
  show("busy");
  stopElapsed();

  try {
    const result = await chrome.runtime.sendMessage({ type: "recording:stop" });
    if (result?.error) throw new Error(result.error);

    const size = (result.sizeBytes / (1024 * 1024)).toFixed(1);
    el("done").innerHTML = `Sent ${size} MB and ${result.actionCount} action${
      result.actionCount === 1 ? "" : "s"
    }. <a href="${result.url}" target="_blank" rel="noreferrer">Open project →</a>`;
    el("done").hidden = false;
    // A take lands in its own project, so the next one starts from scratch.
    armedProjectId = null;
    armedProjectName = null;
    el("armed").hidden = true;
    show("idle");
  } catch (error) {
    fail(error.message);
    show("idle");
  } finally {
    el("stop").disabled = false;
  }
});

// -- Boot ---------------------------------------------------------------------

/**
 * The project the dashboard set aside, when it sent you here.
 *
 * Held here rather than in a control, because there is no longer a control: the
 * only way to record into an existing project is for that project to have asked
 * for this recording.
 */
let armedProjectId = null;
let armedProjectName = null;

/** The connected view: microphone, record, and where it is going. */
async function ready() {
  show("idle");
  await loadMicrophones();
}

(async () => {
  // Before the first view is chosen, so the frame is never sized for a document
  // that is still assembling itself.
  watchHeight();

  const origin = await getServerOrigin();
  el("server-input").value = origin;
  void showServerStatus(origin);

  const state = await chrome.runtime.sendMessage({ type: "recording:query" });
  if (state?.recording) {
    el("live-name").textContent = state.projectName ?? "this tab";
    liveHint(state.tracksActions === true);
    startElapsed(state.startedAt);
    show("live");
    return;
  }

  await ready();

  // The dashboard nominated a project. Say so, so the only thing left to do is
  // press record in the tab being demonstrated.
  if (state?.armed?.projectId) {
    armedProjectId = state.armed.projectId;
    armedProjectName = state.armed.projectName ?? null;
    el("armed").textContent = `Ready to record into "${armedProjectName ?? "the waiting project"}"`;
    el("armed").hidden = false;
  }
})();

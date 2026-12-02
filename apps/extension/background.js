/**
 * Coordinates a recording: capture the tab, collect what the user did, then hand
 * both to Veyso.
 *
 * The service worker owns no media — an MV3 worker is killed when idle and has
 * no DOM. It brokers between the popup, the offscreen document that holds the
 * recorder, and the content script that watches the page.
 */

import { apiFetch, getServerOrigin } from "./connection.js";

/** Survives worker restarts; the worker itself does not. */
async function getState() {
  const { session } = await chrome.storage.session.get("session");
  return session ?? null;
}

const setState = (session) => chrome.storage.session.set({ session });
const clearState = () => chrome.storage.session.remove("session");

/**
 * A project the portal has nominated for the next recording.
 *
 * Chrome will not let a web page start a tab capture — that has to come from a
 * gesture inside the extension — so the portal arms the target and the user
 * starts it from the tab they actually want to record.
 */
const getArmed = async () => (await chrome.storage.session.get("armed")).armed ?? null;
const setArmed = (armed) => chrome.storage.session.set({ armed });
const clearArmed = () => chrome.storage.session.remove("armed");

async function ensureOffscreen() {
  const existing = await chrome.offscreen.hasDocument();
  if (existing) return;
  await chrome.offscreen.createDocument({
    url: "offscreen.html",
    // Both, because the document handles both kinds of stream and the reasons
    // are a gate rather than a label: with USER_MEDIA alone, a stream from the
    // source picker is refused here with "Error starting tab capture", which
    // names the one path that was actually working.
    reasons: ["USER_MEDIA", "DISPLAY_MEDIA"],
    justification: "Holds the MediaRecorder and the microphone for the recording in progress.",
  });
}

/** What the toolbar button says without being opened. */
async function setBadge(state) {
  const text = state === "recording" ? "REC" : state === "armed" ? "\u25CF" : "";
  await chrome.action.setBadgeText({ text });
  if (!text) return;
  await chrome.action.setBadgeBackgroundColor({ color: state === "recording" ? "#ff6900" : "#0284c7" });
}

// -- Start --------------------------------------------------------------------

/**
 * Whether the surface the user picked is the tab this panel was opened from —
 * the one tab we are both allowed to instrument and able to identify.
 *
 * `getDisplayMedia` reports what *kind* of surface was shared but never which
 * one, so a window or a whole screen is ruled out on the kind alone. For a tab,
 * Chrome's own list of tabs under capture is consulted: if it holds exactly one
 * and it is the invoked tab, the user shared this tab and the clicks the
 * content script records are the clicks in the video.
 *
 * Written to be wrong safely. "Exactly one" refuses the ambiguous case rather
 * than choosing between them; matching the invoked tab refuses any other tab,
 * which could not be injected into anyway without host permissions we
 * deliberately do not hold; a throw is caught. Every refusal lands on "no
 * actions", which is strictly better than actions belonging to another screen.
 */
async function capturedInvokedTab(displaySurface, invokedTabId) {
  if (displaySurface !== "browser") return false;
  try {
    const captured = (await chrome.tabCapture.getCapturedTabs()) ?? [];
    const live = captured.filter((tab) => tab.status === "active" || tab.status === "pending");
    return live.length === 1 && live[0].tabId === invokedTabId;
  } catch {
    return false;
  }
}

async function startRecording({ tabId, projectId, projectName, micDeviceId }) {
  const existing = await getState();
  if (existing) throw new Error("A recording is already running");

  // The recorder opens the stream itself, and shows the picker as part of doing
  // so. It has to: a captured stream may only be opened by the context that
  // asked for it, and the recorder is the one context that outlives the panel.
  await ensureOffscreen();
  const result = await chrome.runtime.sendMessage({
    target: "offscreen",
    type: "offscreen:start",
    micDeviceId,
  });
  if (result?.error) throw new Error(result.error);
  if (result?.cancelled) return { cancelled: true };

  const startedAt = result.startedAt;
  const tracksActions = await capturedInvokedTab(result.displaySurface, tabId);
  await setState({ tabId, projectId, projectName, startedAt, actions: [], tracksActions });
  await setBadge("recording");
  await clearArmed();

  // Tell the page to start watching, but only when the page is what is being
  // recorded. A tab with no content script simply records video with no actions.
  if (tracksActions) {
    await chrome.tabs.sendMessage(tabId, { type: "recording:started", startedAt }).catch(() => {});
  }

  // `micActive` is reported back so the popup can say so if the microphone
  // failed to open — the recording is still fine, just without narration.
  return { startedAt, micActive: result.micActive, tracksActions, displaySurface: result.displaySurface };
}

// -- Stop ---------------------------------------------------------------------

async function stopRecording() {
  const session = await getState();
  if (!session) throw new Error("No recording in progress");

  const result = await chrome.runtime.sendMessage({ target: "offscreen", type: "offscreen:stop" });
  if (result?.error) throw new Error(result.error);

  // Only a take identified as this tab has anywhere to collect from.
  const collected = session.tracksActions
    ? await chrome.tabs.sendMessage(session.tabId, { type: "recording:stopped" }).catch(() => ({ actions: [] }))
    : { actions: [] };

  await clearState();
  await setBadge(null);

  // Everything banked from earlier pages, plus whatever the current page still
  // holds. Timestamps are absolute against the recording start, so a plain
  // concatenation is already in order.
  const actions = [...(session.actions ?? []), ...(collected?.actions ?? [])]
    .sort((a, b) => a.timestamp - b.timestamp)
    .map((action, index) => ({ ...action, id: `a${index + 1}` }));

  try {
    const upload = await publish(session, result.blobUrl, actions);
    return { ...upload, actionCount: actions.length, sizeBytes: result.sizeBytes };
  } finally {
    // Closed here, not before publish: the offscreen document owns the blob the
    // upload is reading, and closing it first would revoke the recording out
    // from under the fetch. In a finally so a failed upload still tears it down
    // rather than leaving a document holding a video in memory.
    await chrome.offscreen.closeDocument().catch(() => {});
  }
}

/**
 * Sends the recording and the interactions to Veyso.
 *
 * Order matters: the upload starts the pipeline, and the actions have to be in
 * the database before it reaches action detection, or the detector's guesses
 * would be used instead of what we actually observed.
 */
async function publish(session, blobUrl, actions) {
  let projectId = session.projectId;
  if (!projectId) {
    const created = await apiFetch("/api/projects", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: session.projectName || "Screen recording" }),
    });
    projectId = created.id;
  }

  if (actions.length > 0) {
    await apiFetch(`/api/projects/${projectId}/actions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ actions }),
    });
  }

  // Reads out of the offscreen document, which is still open for exactly this.
  const blob = await (await fetch(blobUrl)).blob();
  const form = new FormData();
  form.append("file", new File([blob], `recording-${Date.now()}.webm`, { type: "video/webm" }));

  await apiFetch(`/api/projects/${projectId}/upload`, { method: "POST", body: form });

  return { projectId, url: projectUrl(await getServerOrigin(), projectId) };
}

/**
 * Where to open the finished project.
 *
 * The dev layout puts the portal on 5173 beside an API on 3000; a deployment
 * serves both from one origin. Swapping the port only when it is the dev port
 * covers each without asking for a second address.
 */
function projectUrl(base, projectId) {
  const portal = base.includes(":3000") ? base.replace(":3000", ":5173") : base;
  return `${portal}/projects/${projectId}`;
}

// -- Messages -----------------------------------------------------------------

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.target === "offscreen") return false;

  const reply = (promise) => {
    promise.then(sendResponse).catch((error) => sendResponse({ error: error.message }));
    return true;
  };

  switch (message?.type) {
    case "recording:start":
      return reply(startRecording(message));

    case "recording:stop":
      return reply(stopRecording());

    case "recording:query":
      return reply(
        Promise.all([getState(), getArmed()]).then(([session, armed]) => ({
          recording: Boolean(session),
          startedAt: session?.startedAt ?? null,
          projectName: session?.projectName ?? null,
          tracksActions: session?.tracksActions ?? false,
          armed,
        })),
      );

    // The portal nominated a project. Flag it so the popup opens ready to go.
    case "recording:arm":
      return reply(
        (async () => {
          await setArmed({ projectId: message.projectId, projectName: message.projectName });
          const session = await getState();
          if (!session) await setBadge("armed");
          return { armed: true };
        })(),
      );

    // The page is unloading and is about to lose whatever it has captured.
    // Bank it against the session before the content script disappears.
    case "actions:partial":
      return reply(
        getState().then(async (session) => {
          if (!session || session.tabId !== sender.tab?.id) return { banked: 0 };
          const actions = [...(session.actions ?? []), ...(message.actions ?? [])];
          await setState({ ...session, actions });
          return { banked: actions.length };
        }),
      );

    default:
      return false;
  }
});

chrome.tabs.onUpdated.addListener((tabId, info) => {
  // A tab that once refused injection may be somewhere else now, so the popup
  // pinned to it is released the moment it goes anywhere. Releasing it costs
  // nothing if the new page is restricted too — the next click simply fails to
  // inject and pins it again — whereas leaving it pinned would mean one visit
  // to a chrome:// page cost that tab its in-page panel for as long as it
  // lived.
  if (info.status === "loading") {
    void chrome.action.setPopup({ tabId, popup: "" }).catch(() => {});
  }

  // Re-arm the content script after a navigation inside the recorded tab.
  if (info.status !== "complete") return;
  void getState().then((session) => {
    if (session?.tabId !== tabId || !session.tracksActions) return;
    chrome.tabs.sendMessage(tabId, { type: "recording:started", startedAt: session.startedAt }).catch(() => {});
  });
});

// If the recorded tab disappears, drop the recording rather than leaving a
// stuck badge and an orphaned offscreen document.
chrome.tabs.onRemoved.addListener((tabId) => {
  void getState().then(async (session) => {
    if (session?.tabId !== tabId) return;
    await chrome.offscreen.closeDocument().catch(() => {});
    await clearState();
    await setBadge(null);
  });
});

/**
 * Chrome's own popup, anchored under the toolbar button.
 *
 * Where the interface goes on pages nothing may be injected into: `chrome://`
 * pages, the Web Store, PDFs — and above all the New Tab page, which is a
 * `chrome://` page and so is the very first place anyone clicks the button
 * from. A separate window for those is the thing that made the button feel
 * broken; this is the same document in the place people expect it.
 *
 * Declared for one tab rather than globally, and that distinction is the whole
 * risk here: `setPopup` with no `tabId` sets the popup for the action itself,
 * `onClicked` then never fires again for any tab, and the in-page panel is gone
 * for good with nothing to put it back. Scoped to the tab it is also a small
 * win — a second click on the same restricted tab opens the popup directly,
 * with no failed injection first.
 *
 * The extension cannot see tab URLs (`activeTab` alone reports them as null, and
 * the `tabs` permission that would fix it costs a browsing-history warning at
 * install), so there is no deciding this up front. Trying and failing is the
 * only way to know, which is exactly what this is.
 */
async function openAnchoredPopup(tabId) {
  if (tabId === undefined) return false;
  await chrome.action.setPopup({ tabId, popup: "popup.html" });
  await chrome.action.openPopup();
  return true;
}

/**
 * The toolbar button draws the panel into the page.
 *
 * Injected on click rather than messaged. A content script is loaded when its
 * tab loads, so every tab already open when the extension is installed or
 * updated keeps running the previous one — which has no listener for a message
 * this version sends. Messaging it looked like "no panel here" and fell through
 * to the window, which is what made the button open a window instead of a
 * panel. Injecting means the code that runs is the code that shipped.
 *
 * `activeTab` is what makes that legal without access to every site: the click
 * grants this one tab, for this one moment.
 *
 * `default_popup` is still absent from the manifest, because a declared popup
 * means this event never fires — the two cannot both exist. The popup is
 * therefore attached a tab at a time, below, only once injection has actually
 * been refused.
 */
chrome.action.onClicked.addListener(async (tab) => {
  const tabId = tab?.id;

  // The tick said "signed in, and waiting for you". They are here, so it has
  // said it. Anything louder — a recording, an armed project — is restored by
  // the popup as it reads its state.
  if ((await chrome.action.getBadgeText({})) === "\u2713") await setBadge("");

  if (tabId !== undefined) {
    try {
      await chrome.scripting.executeScript({ target: { tabId }, files: ["panel.js"] });
      return;
    } catch {
      /* a page no script may touch — Chrome's own popup instead */
    }
  }

  try {
    if (await openAnchoredPopup(tabId)) return;
  } catch {
    /* `openPopup` wants a focused window and a live gesture; if it declines,
       a window is still better than a button that does nothing */
  }

  await chrome.windows.create({
    url: chrome.runtime.getURL("popup.html"),
    type: "popup",
    width: 320,
    height: 480,
  });
});

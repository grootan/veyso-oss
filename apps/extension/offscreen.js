/**
 * Holds the MediaRecorder and mixes the audio.
 *
 * An MV3 service worker has no DOM and is killed when idle, so it cannot own a
 * MediaStream. An offscreen document is the supported place for this: a hidden
 * page that lives exactly as long as the recording does.
 */

let recorder = null;
let chunks = [];
let tracked = [];
let audioContext = null;

/**
 * Opens the source the user picks, and mixes in what they say.
 *
 * `getDisplayMedia` rather than `chrome.desktopCapture`, and rather than
 * `tabCapture`. It is the one route that works from here, and "here" is not
 * negotiable: a captured stream can only be opened by the context that asked
 * for it, and the context that has to open it is this one, because an MV3
 * worker has no DOM and a popup is destroyed the moment it closes.
 *
 * `chrome.desktopCapture` is absent from an offscreen document — measured, not
 * assumed. `getDisplayMedia` is not: the `DISPLAY_MEDIA` reason this document
 * is created with exists for precisely this, the picker is shown, and no user
 * gesture is demanded of a document that has no way to receive one.
 *
 * The narration matters more than it looks: the pipeline transcribes this audio
 * and rewrites it into the script, so a recording with no voice gives the whole
 * thing nothing to work from.
 */
async function buildStream(micDeviceId) {
  // `audio: true` asks; Chrome grants it for a tab, sometimes for a screen, and
  // never for a window. A take with no system audio is still a take — the
  // narration is the part the pipeline needs.
  const display = await navigator.mediaDevices.getDisplayMedia({
    video: { frameRate: { ideal: 30 } },
    audio: true,
  });
  tracked.push(display);

  let micStream = null;
  if (micDeviceId && micDeviceId !== "none") {
    try {
      micStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          deviceId: micDeviceId === "default" ? undefined : { exact: micDeviceId },
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      tracked.push(micStream);
    } catch (error) {
      // A missing or unplugged microphone must not lose the recording; carry on
      // with whatever audio the source has and let the caller report it.
      console.warn("[offscreen] microphone unavailable:", error.message);
    }
  }

  audioContext = new AudioContext();
  const destination = audioContext.createMediaStreamDestination();

  const shared = display.getAudioTracks().length > 0;
  if (shared) {
    const source = audioContext.createMediaStreamSource(display);
    source.connect(destination);
    // Sharing a tab mutes it for the person recording, so it is handed back.
    // A window or a screen is still playing out loud, and routing it to the
    // speakers again would double every sound and feed it to the microphone.
    if (displaySurfaceOf(display) === "browser") source.connect(audioContext.destination);
  }

  if (micStream) audioContext.createMediaStreamSource(micStream).connect(destination);

  return {
    stream: new MediaStream([...display.getVideoTracks(), ...destination.stream.getAudioTracks()]),
    micActive: Boolean(micStream),
    displaySurface: displaySurfaceOf(display),
  };
}

/** "browser" for a tab, "window", or "monitor" for a whole screen. */
const displaySurfaceOf = (stream) => stream.getVideoTracks()[0]?.getSettings()?.displaySurface ?? null;

async function start(micDeviceId) {
  let built;
  try {
    built = await buildStream(micDeviceId);
  } catch (error) {
    // Dismissing the picker is an ordinary answer to the question, not a
    // failure, and must not surface as one.
    if (error.name === "NotAllowedError") return { cancelled: true };
    throw error;
  }
  const { stream, micActive, displaySurface } = built;

  const mimeType = MediaRecorder.isTypeSupported("video/webm;codecs=vp9,opus")
    ? "video/webm;codecs=vp9,opus"
    : "video/webm";

  chunks = [];
  recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 6_000_000 });
  recorder.ondataavailable = (event) => {
    if (event.data.size > 0) chunks.push(event.data);
  };
  recorder.start(1000);

  return { startedAt: Date.now(), micActive, displaySurface };
}

function cleanup() {
  for (const stream of tracked) stream.getTracks().forEach((track) => track.stop());
  tracked = [];
  void audioContext?.close();
  audioContext = null;
  recorder = null;
}

function stop() {
  return new Promise((resolve, reject) => {
    if (!recorder) {
      reject(new Error("No recording in progress"));
      return;
    }

    // Chrome's own "Stop sharing" bar ends the tracks, and a MediaRecorder
    // whose tracks have all ended has already stopped itself. Calling stop()
    // again throws, so the finished chunks are read directly instead — the
    // recording is complete either way and must not be lost to a race with a
    // button the browser drew.
    const finish = () => {
      const blob = new Blob(chunks, { type: "video/webm" });
      chunks = [];
      cleanup();

      // A blob URL, not a data URL.
      //
      // chrome.runtime.sendMessage caps one message at 64MiB, and base64 costs
      // four bytes for every three — so passing the recording itself put a hard
      // ceiling of roughly 48MB on a take. At the 6 Mbps this recorder asks for
      // that is about a minute of busy screen; static content compresses far
      // below the target and got several minutes, which is why it failed
      // unpredictably rather than always.
      //
      // The URL is a short string. The bytes stay in this document, and the
      // service worker reads them back with fetch() — same extension origin, so
      // the handle resolves there. It stays valid only while this document
      // lives, which is why the background script now closes it after the
      // upload rather than before.
      resolve({ blobUrl: URL.createObjectURL(blob), sizeBytes: blob.size });
    };

    if (recorder.state === "inactive") {
      finish();
      return;
    }
    recorder.onstop = finish;
    recorder.stop();
  });
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.target !== "offscreen") return false;

  if (message.type === "offscreen:start") {
    start(message.micDeviceId)
      .then(sendResponse)
      .catch((error) => {
        cleanup();
        sendResponse({ error: error.message });
      });
    return true;
  }

  if (message.type === "offscreen:stop") {
    stop()
      .then(sendResponse)
      .catch((error) => sendResponse({ error: error.message }));
    return true;
  }

  return false;
});

import { describe, expect, it, vi } from "vitest";
import {
  RECORDING_BITS_PER_SECOND,
  chooseRecordingFormat,
  describeSurface,
  recordingErrorMessage,
  recordingFileName,
  recordingStopBytes,
  startPageRecording,
  type RecorderDeps,
  type RecordingOutcome,
} from "../apps/web/src/lib/pageRecorder.js";

describe("choosing what the browser records in", () => {
  it("takes VP9 WebM where the browser has it", () => {
    expect(chooseRecordingFormat(() => true)).toEqual({
      recorderMimeType: "video/webm;codecs=vp9,opus",
      fileMimeType: "video/webm",
      extension: "webm",
    });
  });

  it("falls back to MP4, which is all Safari records", () => {
    expect(chooseRecordingFormat((type) => type === "video/mp4")).toEqual({
      recorderMimeType: "video/mp4",
      fileMimeType: "video/mp4",
      extension: "mp4",
    });
  });

  it("has no format when the browser records none we accept", () => {
    expect(chooseRecordingFormat(() => false)).toBeNull();
  });
});

describe("naming and sizing a recording", () => {
  it("names the file after when it was made, which becomes the project name", () => {
    expect(recordingFileName(new Date(2026, 10, 1, 14, 32), "webm")).toBe("Screen recording 1 Nov 14.32.webm");
    expect(recordingFileName(new Date(2026, 0, 9, 9, 5), "mp4")).toBe("Screen recording 9 Jan 09.05.mp4");
  });

  it("stops short of the upload limit, so a full recording is still accepted", () => {
    const limit = 500 * 1024 * 1024;
    expect(recordingStopBytes(limit)).toBeLessThan(limit);
    expect(recordingStopBytes(limit)).toBeGreaterThan(limit - 16 * 1024 * 1024);
    // About 25 minutes fit at the chosen rate.
    expect(recordingStopBytes(limit) / (RECORDING_BITS_PER_SECOND / 8) / 60).toBeGreaterThan(25);
  });

  it("says what is being shared in words", () => {
    expect(describeSurface("browser")).toBe("a tab");
    expect(describeSurface("window")).toBe("a window");
    expect(describeSurface("monitor")).toBe("your whole screen");
    expect(describeSurface(undefined)).toBe("your screen");
  });
});

describe("explaining a failure to start", () => {
  it("treats closing the share prompt as no error at all", () => {
    expect(recordingErrorMessage(new DOMException("denied", "NotAllowedError"))).toBeNull();
  });

  it("explains the rest plainly", () => {
    expect(recordingErrorMessage(new DOMException("busy", "NotReadableError"))).toMatch(/couldn't start/i);
    expect(recordingErrorMessage(new Error("odd"))).toMatch(/couldn't start/i);
  });
});

/* A stand-in for the browser's capture and MediaRecorder, so the session's own logic runs. */
class FakeTrack {
  kind: string;
  stopped = false;
  private listeners: Array<() => void> = [];
  constructor(
    kind: string,
    private surface = "browser",
  ) {
    this.kind = kind;
  }
  stop() {
    this.stopped = true;
  }
  getSettings() {
    return { displaySurface: this.surface };
  }
  addEventListener(_type: "ended", listener: () => void) {
    this.listeners.push(listener);
  }
  /** What happens when someone presses the browser's own "Stop sharing". */
  end() {
    this.listeners.forEach((listener) => listener());
  }
}

class FakeStream {
  constructor(public tracks: FakeTrack[]) {}
  getTracks() {
    return this.tracks;
  }
  getVideoTracks() {
    return this.tracks.filter((track) => track.kind === "video");
  }
  getAudioTracks() {
    return this.tracks.filter((track) => track.kind === "audio");
  }
}

class FakeRecorder {
  state: "inactive" | "recording" = "inactive";
  ondataavailable: ((event: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  constructor(
    public stream: FakeStream,
    public options: MediaRecorderOptions,
  ) {}
  start() {
    this.state = "recording";
  }
  stop() {
    if (this.state === "inactive") return;
    this.state = "inactive";
    this.onstop?.();
  }
  emit(bytes: number) {
    this.ondataavailable?.({ data: new Blob([new Uint8Array(bytes)]) });
  }
}

function harness(over: Partial<RecorderDeps> = {}) {
  const video = new FakeTrack("video");
  const tabAudio = new FakeTrack("audio");
  const mic = new FakeTrack("audio");
  let recorder: FakeRecorder | null = null;
  const outcomes: RecordingOutcome[] = [];
  const progress: Array<{ seconds: number; bytes: number }> = [];
  let clock = 0;
  const deps: RecorderDeps = {
    getDisplayMedia: vi.fn(async () => new FakeStream([video, tabAudio]) as unknown as MediaStream),
    getUserMedia: vi.fn(async () => new FakeStream([mic]) as unknown as MediaStream),
    isTypeSupported: () => true,
    createRecorder: (stream, options) => {
      recorder = new FakeRecorder(stream as unknown as FakeStream, options);
      return recorder as unknown as MediaRecorder;
    },
    combine: (tracks) => new FakeStream(tracks as unknown as FakeTrack[]) as unknown as MediaStream,
    mixAudio: (tracks) => ({ track: tracks[0]!, close: vi.fn() }),
    now: () => clock,
    ...over,
  };
  const start = (microphone: boolean, stopBytes = 1000) =>
    startPageRecording(
      {
        microphone,
        stopBytes,
        at: new Date(2026, 10, 1, 14, 32),
        onProgress: (p) => progress.push(p),
        onFinished: (outcome) => outcomes.push(outcome),
      },
      deps,
    );
  return {
    deps,
    video,
    tabAudio,
    mic,
    outcomes,
    progress,
    start,
    recorder: () => recorder!,
    tick: (ms: number) => (clock += ms),
  };
}

describe("a recording session", () => {
  it("makes a named file of what was recorded when stopped", async () => {
    const h = harness();
    const session = await h.start(false);
    expect(session.surface).toBe("a tab");
    expect(h.recorder().options).toMatchObject({
      mimeType: "video/webm;codecs=vp9,opus",
      videoBitsPerSecond: RECORDING_BITS_PER_SECOND,
    });
    h.tick(1500);
    h.recorder().emit(100);
    expect(h.progress.at(-1)).toEqual({ seconds: 1.5, bytes: 100 });
    session.stop();
    const [outcome] = h.outcomes;
    expect(outcome?.reason).toBe("stopped");
    expect(outcome?.file?.name).toBe("Screen recording 1 Nov 14.32.webm");
    // The plain type, which is what the upload form checks against.
    expect(outcome?.file?.type).toBe("video/webm");
    expect(outcome?.file?.size).toBe(100);
    expect(h.video.stopped && h.tabAudio.stopped).toBe(true);
  });

  it("finishes when the browser's own Stop sharing is pressed", async () => {
    const h = harness();
    await h.start(false);
    h.recorder().emit(50);
    h.video.end();
    expect(h.outcomes[0]?.reason).toBe("stopped");
    expect(h.outcomes[0]?.file?.size).toBe(50);
  });

  it("stops itself at the size cap and says why", async () => {
    const h = harness();
    await h.start(false, 120);
    h.recorder().emit(80);
    expect(h.outcomes).toHaveLength(0);
    h.recorder().emit(80);
    expect(h.outcomes[0]?.reason).toBe("limit");
    expect(h.outcomes[0]?.file?.size).toBe(160);
  });

  it("throws the recording away when cancelled", async () => {
    const h = harness();
    const session = await h.start(false);
    h.recorder().emit(50);
    session.cancel();
    expect(h.outcomes).toEqual([{ file: null, reason: "cancelled" }]);
    expect(h.video.stopped).toBe(true);
  });

  it("reports an empty recording rather than handing on a 0-byte file", async () => {
    const h = harness();
    const session = await h.start(false);
    session.stop();
    expect(h.outcomes).toEqual([{ file: null, reason: "empty" }]);
  });

  it("mixes in the microphone when asked, and lets go of it after", async () => {
    const mixAudio = vi.fn((tracks: MediaStreamTrack[]) => ({ track: tracks[0]!, close: vi.fn() }));
    const h = harness({ mixAudio });
    const session = await h.start(true);
    expect(session.microphone).toBe(true);
    expect(mixAudio).toHaveBeenCalledWith([h.tabAudio, h.mic]);
    session.stop();
    expect(h.mic.stopped).toBe(true);
    expect(mixAudio.mock.results[0]?.value.close).toHaveBeenCalled();
  });

  it("records without the microphone when it is refused", async () => {
    const h = harness({
      getUserMedia: vi.fn(async () => {
        throw new DOMException("no", "NotAllowedError");
      }),
    });
    const session = await h.start(true);
    expect(session.microphone).toBe(false);
  });

  it("lets go of the screen if recording cannot start", async () => {
    const h = harness({ isTypeSupported: () => false });
    await expect(h.start(false)).rejects.toThrow();
    expect(h.video.stopped).toBe(true);
  });
});

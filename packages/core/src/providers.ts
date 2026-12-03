import type { Alignment } from "./subtitles.js";
import type { Action } from "./action.js";
import type { AnalysedScene } from "./ai-providers.js";
import type { CutCandidate, Edl, EdlScene, Keyframe } from "./edl.js";
import type { GeneratedScript, Transcript, TranscriptSegment } from "./transcript.js";

/**
 * Every external capability sits behind one of these interfaces. The pipeline
 * only ever talks to the interface, so a provider can be swapped (or mocked in
 * CI) without touching the timeline engine or the renderer.
 */

export interface TranscriptionInput {
  /** Absolute path to an audio file already extracted from the recording. */
  audioPath: string;
  language?: string;
  signal?: AbortSignal;
}

export interface TranscriptionProvider {
  readonly name: string;
  transcribe(input: TranscriptionInput): Promise<Transcript>;
}

export interface ScriptInput {
  projectName: string;
  transcript: { text: string; segments: TranscriptSegment[] };
  tone?: string;
  audience?: string;
  instructions?: string;
  /**
   * Replaces the built-in narration prompt outright.
   *
   * Distinct from `instructions`, which is appended: someone who has rewritten
   * the whole thing means to replace it, and quietly keeping the original rules
   * underneath would make their edits behave unpredictably.
   */
  systemPrompt?: string;
  /**
   * What kind of video this is — see `videoPurposes`.
   *
   * Separate from tone and audience because it answers a different question:
   * not how it should sound or who it is for, but what the video is doing.
   */
  purpose?: string;
  /**
   * What the vision pass saw.
   *
   * Context beside a transcript, and the only source without one — a recording
   * nobody spoke over has nothing else to write from.
   */
  visualScenes?: AnalysedScene[];
  /**
   * Words said over footage a frame cut removed.
   *
   * Frame cuts take out waits the presenter talked over, and what they said
   * there — "you can close this page while it processes" — is often the advice
   * a viewer needs. Offered as background, never as lines tied to footage.
   */
  removedSpeech?: TranscriptSegment[];
  /** Boundaries ffmpeg found, when scene analysis has run. */
  sceneBoundaries?: number[];
  durationSeconds?: number;
  maxScenes?: number;
  signal?: AbortSignal;
}

export interface CutInput {
  durationSeconds: number;
  /**
   * The stretches that may be removed, worked out from the recording's timings.
   *
   * The model chooses from these and cannot name anything else. Before this it
   * was handed the transcript and asked for ranges, and on a real recording it
   * answered with the wrong side of every boundary — removing narration and
   * leaving the silences it was told to cut.
   */
  candidates: CutCandidate[];
  transcript: { segments: TranscriptSegment[] };
  /** What the vision pass saw, so a still picture can actually be judged. */
  visualScenes?: AnalysedScene[];
  /** Moments something was clicked or typed. Never inside a candidate. */
  actionTimestamps?: number[];
  /** What the script decided to show, when a script already exists. */
  scenes?: EdlScene[];
  /** Boundaries ffmpeg found, when scene analysis has run. */
  sceneBoundaries?: number[];
  /** Ranges the user has pinned, which the planner must not propose removing. */
  protectedRanges?: { start: number; end: number }[];
  /** Reserved for a vision model. Nothing produces these yet. */
  visualContext?: Keyframe[];
  signal?: AbortSignal;
}

/** One stretch the model chose to remove, named by its candidate id. */
export interface ChosenCut {
  id: string;
  /** Why, in a few words. Shown to the user; a cut nobody can explain is a bug. */
  reason: string;
}

/**
 * Everything the editor is given to decide what the video should be.
 *
 * Deliberately a superset of what any one provider needs. Adding a signal here
 * — recorder clicks, ffmpeg scene boundaries, later some keyframes — should not
 * change a single call site, which is the point of the model being handed one
 * object rather than a growing argument list.
 */
export interface EditorInput extends ScriptInput {
  durationSeconds?: number;
  actionTimestamps?: number[];
  sceneBoundaries?: number[];
  /** What a visual model saw, when one ran. Absent is the normal case. */
  visualScenes?: AnalysedScene[];
  /** Reserved for handing frames directly to a multimodal editor. */
  visualContext?: Keyframe[];
}

export interface ScriptProvider {
  readonly name: string;
  generateScript(input: ScriptInput): Promise<GeneratedScript>;
  /**
   * The same reasoning as `generateScript`, returning the richer document.
   *
   * Kept as a second method rather than a replacement so nothing that only
   * needs narration has to care: the CLI, the tests and every existing caller
   * still ask for a script and get one. Providers that cannot produce an EDL
   * simply do not implement it, and the caller falls back.
   */
  generateEditDecisionList?(input: EditorInput): Promise<Edl>;
  /**
   * Stretches of the recording worth removing.
   *
   * Optional, and the heuristic stands behind it. The arithmetic version only
   * knows whether someone was talking or clicking; it cannot tell that a
   * twenty-second "generating your report…" wait is dead air, that a fumbled
   * step was redone, or that the same sentence was said twice. A model reading
   * the transcript can.
   *
   * It chooses; it does not decide. Every id that comes back is looked up in
   * the list that was sent, and anything unrecognised is dropped — a model
   * naming a stretch it was not offered is describing a different recording.
   */
  planCuts?(input: CutInput): Promise<{ remove: ChosenCut[]; usage?: GeneratedScript["usage"] }>;

  /**
   * Which slice of each scene its narration should play over.
   *
   * For a recording nobody spoke over there is no silence to cut against, so
   * the cut is fitted to the script instead — each scene keeps about as much
   * footage as its line takes to read. Deciding that by arithmetic keeps the
   * front of every scene, which is how a cut ends up anchored on page loads: a
   * scene boundary is where the script decided one idea ends, not where the
   * thing it describes happens.
   *
   * Like `planCuts`, it chooses rather than decides. Each reply names a
   * candidate that was offered; anything unrecognised falls back to the
   * arithmetic window, so a bad answer is no worse than not asking.
   */
  chooseNarrationWindows?(
    input: NarrationWindowInput,
  ): Promise<{ windows: ChosenWindow[]; usage?: GeneratedScript["usage"] }>;
}

/** One scene, its line, and the windows that line could play over. */
export interface NarrationWindowScene {
  id: string;
  narration: string;
  narrationSeconds: number;
  sourceStart: number;
  sourceEnd: number;
  /** Moments worth looking at inside the span: clicks, and changes of picture. */
  moments: { at: number; kind: string; note?: string }[];
}

export interface NarrationWindowInput {
  durationSeconds: number;
  scenes: NarrationWindowScene[];
  /** What the vision pass saw, so a still picture can actually be judged. */
  visualScenes?: AnalysedScene[];
  signal?: AbortSignal;
}

/**
 * The window chosen for one scene.
 *
 * A range rather than the id of a pre-computed option. Choosing between fixed
 * options left the *length* to arithmetic — every window was its line plus
 * exactly 0.9s — so a busy stretch got no longer than a quiet one. The caller
 * validates the range against the scene and the line it carries, and falls back
 * to the arithmetic window when it cannot be used.
 */
export interface ChosenWindow {
  sceneId: string;
  start: number;
  end: number;
  /** Why this moment and not another. A choice nobody can explain is a bug. */
  reason: string;
  /** 0..1. Be honest; a low number is what sends a reviewer to that row first. */
  confidence: number;
}

export interface VoiceInput {
  text: string;
  voiceId?: string;
  signal?: AbortSignal;
}

export interface GeneratedAudio {
  audio: Uint8Array;
  contentType: string;
  /** File extension without a leading dot, e.g. `mp3`. */
  extension: string;
}

/** One spoken line with the time each character was said, when the provider reports it. */
export interface TimedSpeech {
  audio: Uint8Array;
  contentType: "audio/mpeg";
  extension: "mp3";
  alignment: Alignment | null;
}

export interface AvailableVoice {
  id: string;
  name: string;
  /** The provider's own grouping, e.g. "premade" or "professional". */
  category: string;
  /** True when any account can use it; false when it needs a paid plan. */
  freeTier: boolean;
}

export interface VoiceProvider {
  readonly name: string;
  generateSpeech(input: VoiceInput): Promise<GeneratedAudio>;
  /** Voices the configured account can pick from. Empty when it cannot say. */
  listVoices?(signal?: AbortSignal): Promise<AvailableVoice[]>;
}

export interface VisionInput {
  /** Absolute path to the BODY recording. */
  videoPath: string;
  durationSeconds: number;
  width: number;
  height: number;
  signal?: AbortSignal;
}

export interface VisionProvider {
  readonly name: string;
  analyzeVideo(input: VisionInput): Promise<Action[]>;
}

export interface UploadInput {
  /** Original filename; implementations must sanitise it before use. */
  filename: string;
  /** Absolute path to the file being ingested, or the bytes themselves. */
  source: string | Uint8Array;
  contentType?: string;
  prefix?: string;
}

export interface StoredAsset {
  key: string;
  sizeBytes: number;
  contentType: string;
}

/**
 * A place on disk to write an asset that does not exist yet, and the promise to
 * make it durable afterwards.
 *
 * ffmpeg and Remotion write files; they cannot be handed a bucket. So every
 * produced asset is written locally first and then committed. On local storage
 * the write already landed in the storage root and `commit` only measures it.
 * On object storage the path is scratch space and `commit` is the upload — which
 * is why it must be called, and why it returns the asset rather than the caller
 * assuming the key is live the moment the file is closed.
 */
export interface ReservedAsset {
  key: string;
  /** A real local path. Whatever writes here must finish before `commit`. */
  path: string;
  commit(): Promise<StoredAsset>;
}

export interface StorageProvider {
  readonly name: string;
  upload(input: UploadInput): Promise<StoredAsset>;
  download(key: string): Promise<NodeJS.ReadableStream>;
  /**
   * Absolute local path for a key, for tools like ffmpeg that need a real file.
   * Object storage has to fetch the bytes to answer this, so it is the
   * expensive call: prefer `getUrl` anywhere a URL will do.
   */
  resolvePath(key: string): Promise<string>;
  /** Somewhere to write a new asset, and the commit that publishes it. */
  reserve(filename: string, prefix?: string): Promise<ReservedAsset>;
  delete(key: string): Promise<void>;
  /**
   * Where a browser should fetch this from. Local storage answers with the
   * API's own `/assets/…` path; object storage answers with a presigned URL the
   * browser fetches directly, so a range request for one second of a 4K master
   * does not travel through the API.
   */
  /**
   * Where a browser can fetch this asset.
   *
   * `downloadAs` asks for a URL the browser will *save* under that name rather
   * than render. It has to be part of the URL because an `<a download>` is
   * ignored when the href is another origin, which a presigned bucket URL
   * always is — so the instruction has to come from the response, and the only
   * way to influence a bucket's response is to sign it into the request.
   */
  getUrl(key: string, downloadAs?: string): Promise<string>;
  exists(key: string): Promise<boolean>;
}

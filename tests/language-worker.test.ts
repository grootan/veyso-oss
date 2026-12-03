import { spawnSync } from "node:child_process";
import { copyFile, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  GENERIC_LANGUAGE_ERROR,
  ProviderError,
  REVOICE_ERROR,
  SUPERSEDED_SOURCE,
  UPDATE_ERROR,
  cuesFromLines,
  demoFingerprint,
  madeVersionOf,
  masterKeyPrefix,
  timedLines,
  timelineDuration,
  timelineSchema,
  type Alignment,
  type ScreenText,
} from "@veyso/core";
import { prisma, type Job } from "@veyso/database";
import { LocalStorageProvider, probeMedia } from "@veyso/media";
import {
  LANGUAGE_HEARTBEAT_MS,
  MISSING_TEXT_ERROR,
  PICTURE_KEPT_ENGLISH,
  customerError,
  fitAlignment,
  runLanguageVoiceJob,
  runTranslateJob,
  scriptText,
  voiceTracks,
  type LanguageDeps,
  type LanguageLine,
  type TimedVoice,
  type Translator,
} from "../apps/worker/src/languages.js";
import { failsTheProject } from "../apps/worker/src/failure.js";

const line = (over: Partial<LanguageLine>): LanguageLine => ({
  id: "l1",
  english: "Open the dashboard.",
  text: "Öffne das Dashboard.",
  budget: 6,
  startAt: 0,
  seconds: 4,
  runsLong: false,
  edited: false,
  ...over,
});

describe("fitting a voiced line to its time", () => {
  const alignment: Alignment = { characters: ["H", "i", "."], starts: [0, 1.15, 2.3], ends: [1.15, 2.3, 3.45] };

  it("plays the timings faster by the speed the clip was played at", () => {
    const fitted = fitAlignment(alignment, 1.15, null)!;
    expect(fitted.starts.map((t) => Number(t.toFixed(6)))).toEqual([0, 1, 2]);
    expect(fitted.ends.map((t) => Number(t.toFixed(6)))).toEqual([1, 2, 3]);
    expect(fitted.characters).toEqual(["H", "i", "."]);
  });

  it("clamps every timing to where a long clip was cut, keeping every character", () => {
    const fitted = fitAlignment(alignment, 1, 2)!;
    expect(fitted.characters).toHaveLength(3);
    expect(fitted.starts).toEqual([0, 1.15, 2]);
    expect(fitted.ends).toEqual([1.15, 2, 2]);
  });

  it("has nothing to fit when the voice gave no timings", () => {
    expect(fitAlignment(null, 1.1, null)).toBeNull();
    expect(fitAlignment({ characters: [], starts: [], ends: [] }, 1, null)).toBeNull();
  });

  it("shifts each line's cues to its place on the video's clock", () => {
    const lines = [
      line({
        id: "a",
        text: "Hi.",
        startAt: 10,
        clipKey: "k1",
        clipSeconds: 3,
        alignment: fitAlignment(alignment, 1.15, null),
      }),
      line({ id: "b", text: "Unvoiced.", startAt: 20 }),
    ];
    const timed = timedLines(lines);
    expect(timed).toHaveLength(1);
    const [cue] = cuesFromLines(timed);
    expect(cue.text).toBe("Hi.");
    expect(cue.start).toBeCloseTo(10, 6);
    expect(cue.end).toBeCloseTo(13, 6);
  });

  it("lays each voiced line on the mix at its start, at full volume", () => {
    const lines = [
      line({ id: "a", startAt: 1.5, clipKey: "k1", clipSeconds: 2.5 }),
      line({ id: "b", startAt: 6 }),
      line({ id: "c", startAt: 9, clipKey: "k3", clipSeconds: 1 }),
    ];
    expect(voiceTracks(lines, (key) => `/files/${key}`)).toEqual([
      { path: "/files/k1", startAt: 1.5, duration: 2.5, trimStart: 0, volume: 1, fadeIn: 0, fadeOut: 0 },
      { path: "/files/k3", startAt: 9, duration: 1, trimStart: 0, volume: 1, fadeIn: 0, fadeOut: 0 },
    ]);
  });

  it("writes the script one line per paragraph", () => {
    expect(scriptText([line({ text: "Eins." }), line({ text: "  " }), line({ text: "Zwei." })])).toBe(
      "Eins.\n\nZwei.\n",
    );
  });

  it("tells the customer when the translation left out a line or a text on screen, and nothing it was not meant to", () => {
    expect(customerError(new ProviderError("The translation did not keep every line"))).toBe(
      "The translation did not keep every line",
    );
    expect(customerError(new ProviderError("The translation did not keep every text"))).toBe(
      "The translation did not keep every text",
    );
    expect(customerError(new ProviderError("ELEVENLABS_API_KEY is not set"))).toBe(GENERIC_LANGUAGE_ERROR);
  });

  it("never fails the project over a language", () => {
    expect(failsTheProject("translate")).toBe(false);
    expect(failsTheProject("language_voice")).toBe(false);
    expect(failsTheProject("render")).toBe(true);
  });
});

const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;
const databaseReachable = await prisma.$queryRaw`SELECT 1`.then(
  () => true,
  () => false,
);

function ffmpeg(args: string[]): void {
  const result = spawnSync("ffmpeg", ["-y", "-loglevel", "error", ...args]);
  if (result.status !== 0) throw new Error(result.stderr.toString());
}

describe.skipIf(!databaseReachable || !hasFfmpeg)("the language jobs", () => {
  const tag = Math.random().toString(36).slice(2);
  const projectIds: string[] = [];
  let dir = "";
  let storage: LocalStorageProvider;
  let masterFile = "";
  let clip: Uint8Array;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "veyso-language-worker-"));
    storage = new LocalStorageProvider(join(dir, "storage"));
    masterFile = join(dir, "master.mp4");
    // Ten seconds of picture with a quiet sound of its own, as a product demo's master keeps.
    ffmpeg([
      "-f", "lavfi", "-i", "color=c=black:s=64x64:d=10",
      "-f", "lavfi", "-i", "sine=frequency=220:duration=10",
      "-shortest", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", masterFile,
    ]); // prettier-ignore
    const clipFile = join(dir, "clip.mp3");
    ffmpeg(["-f", "lavfi", "-i", "sine=frequency=440:duration=2", "-c:a", "libmp3lame", clipFile]);
    clip = new Uint8Array(await readFile(clipFile));
  });

  afterAll(async () => {
    await prisma.project.deleteMany({ where: { id: { in: projectIds } } });
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  /** Fakes that count what they were asked. */
  const fakes = (
    options: {
      voice?: (text: string) => Promise<void> | void;
      /** What the translator makes of a piece of screen text; `[de] <english>` by default. */
      screenText?: (piece: ScreenText) => { text: string; runsLong: boolean };
      /** Makes drawing the translated picture fail. */
      drawFails?: boolean;
    } = {},
  ) => {
    const drawn: Parameters<LanguageDeps["drawPicture"]>[0][] = [];
    const spoken: { text: string; voiceId?: string; languageCode: string; model: string }[] = [];
    const translated: string[][] = [];
    const translatedTexts: ScreenText[][] = [];
    const translator: Translator = {
      translate: async (input) => {
        translated.push(input.keepAsIs);
        translatedTexts.push(input.texts ?? []);
        input.onUsage?.({ model: "claude-test", inputTokens: 100, outputTokens: 40 });
        return {
          lines: input.lines.map((one) => ({ id: one.id, text: `[${input.language.code}] ${one.english}` })),
          texts: (input.texts ?? []).map((piece) => ({
            id: piece.id,
            ...(options.screenText?.(piece) ?? { text: `[${input.language.code}] ${piece.english}`, runsLong: false }),
          })),
        };
      },
    };
    const voice: TimedVoice = {
      generateTimedSpeech: async (input) => {
        await options.voice?.(input.text);
        spoken.push({ text: input.text, voiceId: input.voiceId, languageCode: input.languageCode, model: input.model });
        const characters = [...input.text];
        return {
          audio: clip,
          alignment: {
            characters,
            starts: characters.map((_, i) => (i * 2) / characters.length),
            ends: characters.map((_, i) => ((i + 1) * 2) / characters.length),
          },
        };
      },
    };
    const deps: LanguageDeps = {
      translator: async () => translator,
      voice: async () => voice,
      storage: () => storage,
      // Stands in for drawing the film again: the master's picture, where the render would put it.
      drawPicture: async (input) => {
        drawn.push(input);
        if (options.drawFails) throw new Error("A moment of the page throws");
        await copyFile(masterFile, input.outputPath);
      },
    };
    return { deps, spoken, translated, translatedTexts, drawn };
  };

  const report = async () => true;

  /**
   * A product demo with two narrated lines, a HEAD card and a callout with
   * words on them, a master for its timeline (part 1's, unless `master` is
   * false), and a language asked for at `depth`.
   */
  const demo = async (options: { review: boolean; depth?: "voice" | "video"; master?: boolean }) => {
    const project = await prisma.project.create({
      data: { name: "Acme demo", kind: "demo", status: "completed" },
    });
    projectIds.push(project.id);
    const script = await prisma.script.create({ data: { projectId: project.id, provider: "test" } });
    const scenes = await Promise.all(
      ["Open the dashboard.", "Send the invoice."].map((text, index) =>
        prisma.scene.create({ data: { projectId: project.id, scriptId: script.id, index, script: text } }),
      ),
    );
    const timeline = timelineSchema.parse({
      sections: {
        head: {
          id: "head",
          type: "head",
          duration: 2,
          content: { kind: "card", elements: [{ id: "t1", kind: "text", text: "Acme in two minutes" }] },
        },
        body: {
          id: "body",
          type: "body",
          assetKey: "recording.mp4",
          duration: 10,
          focus: [
            {
              id: "f1",
              mode: "callout",
              start: 2,
              duration: 2,
              label: "Click New invoice",
              target: { x: 0.1, y: 0.1, width: 0.2, height: 0.1 },
            },
          ],
        },
      },
      audio: scenes.map((scene, index) => ({
        id: `voice-${scene.id}`,
        role: "body-voice",
        assetKey: `voice-${tag}-${projectIds.length}-${index}.mp3`,
        startAt: 1 + index * 4,
        duration: 2,
      })),
    });
    await prisma.timeline.create({ data: { projectId: project.id, data: timeline } });
    // The first line's English was spoken by a narrator of its own.
    const clipAsset = await prisma.videoAsset.create({
      data: {
        projectId: project.id,
        key: timeline.audio[0].assetKey!,
        filename: "v.mp3",
        mimeType: "audio/mpeg",
        sizeBytes: 1n,
        kind: "voice",
      },
    });
    await prisma.voiceAsset.create({
      data: {
        projectId: project.id,
        sceneId: scenes[0].id,
        assetId: clipAsset.id,
        provider: "elevenlabs",
        voiceId: "narrator-1",
        text: "Open the dashboard.",
        textHash: "h",
      },
    });

    const fingerprint = demoFingerprint(timeline);
    if (options.master !== false) {
      // Part 1's narration-free master: still in storage for old projects, never read now.
      const stored = await storage.upload({
        filename: "Acme-demo-master.mp4",
        source: masterFile,
        prefix: masterKeyPrefix(fingerprint),
      });
      await prisma.videoAsset.create({
        data: {
          projectId: project.id,
          key: stored.key,
          filename: "Acme-demo-master.mp4",
          mimeType: "video/mp4",
          sizeBytes: BigInt(stored.sizeBytes),
          kind: "master",
        },
      });
    }

    // As the API leaves it: translating and its job.
    // The fingerprint is the one from when it was asked for, which the job re-stamps.
    const languageId = crypto.randomUUID();
    const job = await prisma.job.create({
      data: {
        projectId: project.id,
        type: "translate",
        payload: { languageId, review: options.review },
        maxAttempts: 1,
      },
    });
    await prisma.videoLanguage.create({
      data: {
        id: languageId,
        projectId: project.id,
        language: "de",
        status: "translating",
        jobId: job.id,
        sourceFingerprint: "as-asked",
        depth: options.depth ?? "voice",
      },
    });
    return { projectId: project.id, languageId, job, fingerprint, total: timelineDuration(timeline) };
  };

  /** A launch film's ready version, ten seconds of picture with two sentences, and a language asked for. */
  const launch = async (options: {
    review: boolean;
    depth?: "voice" | "video";
    /** The page the film was drawn from, kept with the version; none, as before it was kept. */
    page?: string;
    /** The words read off the kept page's screen; two, by default. */
    screenTexts?: string[];
    keepTerms?: string[];
  }) => {
    const project = await prisma.project.create({
      data: {
        name: "Acme launch",
        kind: "launch",
        status: "completed",
        ...(options.keepTerms ? { keepTerms: options.keepTerms } : {}),
      },
    });
    projectIds.push(project.id);
    const kept = options.page
      ? await storage.upload({
          filename: "launch-page.html",
          source: new TextEncoder().encode(options.page),
          prefix: `launch-pages/${project.id}`,
        })
      : null;
    const stored = await storage.upload({
      filename: "Acme-launch.mp4",
      source: masterFile,
      prefix: `renders/${project.id}`,
    });
    const version = await prisma.launchVersion.create({
      data: {
        projectId: project.id,
        number: 1,
        jobId: `launch-${project.id}`,
        request: "First version",
        script: "Meet Acme. Invoices in one click.",
        videoKey: stored.key,
        durationSeconds: 10,
        status: "ready",
        ...(kept
          ? {
              pageKey: kept.key,
              pageKind: "page",
              templateId: "neon",
              screenTexts: options.screenTexts ?? ["Meet Acme", "Invoices in one click"],
            }
          : {}),
      },
    });
    const languageId = crypto.randomUUID();
    const job = await prisma.job.create({
      data: {
        projectId: project.id,
        type: "translate",
        payload: { languageId, review: options.review },
        maxAttempts: 1,
      },
    });
    await prisma.videoLanguage.create({
      data: {
        id: languageId,
        projectId: project.id,
        launchVersionId: version.id,
        language: "de",
        status: "translating",
        jobId: job.id,
        sourceFingerprint: "as-asked",
        depth: options.depth ?? "voice",
      },
    });
    return { projectId: project.id, languageId, job, versionId: version.id };
  };

  const row = (id: string) => prisma.videoLanguage.findUnique({ where: { id } });
  const jobOf = (id: string) => prisma.job.findUniqueOrThrow({ where: { id } }) as Promise<Job>;

  /** Translates and voices a language through to ready. */
  const ready = async () => {
    const made = await demo({ review: false });
    const { deps } = fakes();
    await runTranslateJob(made.job, report, deps);
    const voicing = await row(made.languageId);
    await runLanguageVoiceJob(await jobOf(voicing!.jobId!), report, deps);
    return made;
  };

  it("stops at review with the lines translated and the fingerprint of the English it read", async () => {
    const made = await demo({ review: true });
    const { deps, translated } = fakes();
    await runTranslateJob(made.job, report, deps);

    const saved = await row(made.languageId);
    expect(saved?.status).toBe("review");
    expect(saved?.jobId).toBe(made.job.id);
    expect(saved?.sourceFingerprint).toBe(made.fingerprint);
    const lines = saved?.lines as LanguageLine[];
    expect(lines.map((one) => one.text)).toEqual(["[de] Open the dashboard.", "[de] Send the invoice."]);
    expect(lines.map((one) => [one.startAt, one.seconds])).toEqual([
      [1, 4],
      [5, made.total - 5],
    ]);
    expect(lines[0].voiceId).toBe("narrator-1");
    expect(lines[0].budget).toBeGreaterThan(0);
    expect(translated[0]).toContain("Acme demo");
    expect(await prisma.job.count({ where: { projectId: made.projectId, type: "language_voice" } })).toBe(0);
    const usage = await prisma.usageEvent.findMany({ where: { projectId: made.projectId, jobId: made.job.id } });
    expect(usage).toEqual([
      expect.objectContaining({ provider: "anthropic", operation: "translation", quantity: 140 }),
    ]);
  });

  it("goes straight on to voicing, then to ready with four files and no MP4", async () => {
    const made = await demo({ review: false });
    const { deps, spoken } = fakes();
    await runTranslateJob(made.job, report, deps);

    const voicing = await row(made.languageId);
    expect(voicing?.status).toBe("voicing");
    expect(voicing?.jobId).not.toBe(made.job.id);
    const voiceJob = await jobOf(voicing!.jobId!);
    expect(voiceJob).toMatchObject({
      type: "language_voice",
      maxAttempts: 1,
      payload: { languageId: made.languageId },
    });

    await runLanguageVoiceJob(voiceJob, report, deps);
    const saved = await row(made.languageId);
    expect(saved).toMatchObject({ status: "ready", error: null });
    // The demo's MP4 is the browser export's to make; the worker never writes one.
    expect(saved!.videoKey).toBeNull();
    const keys = [saved!.audioKey, saved!.vttKey, saved!.srtKey, saved!.scriptKey];
    expect(keys.every(Boolean)).toBe(true);
    for (const key of keys) expect(await storage.exists(key!)).toBe(true);
    expect(saved!.audioKey).toMatch(/Acme-demo-German\.mp3$/);

    // The voice track runs the length of the whole video, on its clock.
    const audio = await probeMedia(await storage.resolvePath(saved!.audioKey!));
    expect(audio.hasVideo).toBe(false);
    expect(audio.durationSeconds).toBeCloseTo(made.total, 0);
    const vtt = await readFile(await storage.resolvePath(saved!.vttKey!), "utf8");
    expect(vtt).toContain("WEBVTT");
    expect(vtt).toContain("00:00:01.000 --> ");
    expect(vtt).toContain("[de] Send the invoice.");
    const script = await readFile(await storage.resolvePath(saved!.scriptKey!), "utf8");
    expect(script).toBe("[de] Open the dashboard.\n\n[de] Send the invoice.\n");

    expect(spoken.map((one) => [one.voiceId, one.languageCode, one.model])).toEqual([
      ["narrator-1", "de", "eleven_multilingual_v2"],
      [undefined, "de", "eleven_multilingual_v2"],
    ]);
    const voiceUsage = await prisma.usageEvent.findMany({
      where: { projectId: made.projectId, jobId: voiceJob.id },
    });
    // A language's voice is accounted as translation, not as the English narration.
    expect(voiceUsage.map((one) => [one.provider, one.operation])).toEqual([
      ["elevenlabs", "translation"],
      ["elevenlabs", "translation"],
    ]);

    // Delivered again: the row is no longer waiting for it, so nothing is spoken.
    const before = spoken.length;
    await runLanguageVoiceJob(voiceJob, report, deps);
    expect(spoken).toHaveLength(before);
    expect((await row(made.languageId))?.status).toBe("ready");
  });

  it("voices a launch film over its version's MP4, with five files", async () => {
    const made = await launch({ review: false });
    const { deps } = fakes();
    await runTranslateJob(made.job, report, deps);
    const voicing = await row(made.languageId);
    await runLanguageVoiceJob(await jobOf(voicing!.jobId!), report, deps);
    const saved = await row(made.languageId);
    expect(saved).toMatchObject({ status: "ready", error: null });
    const keys = [saved!.videoKey, saved!.audioKey, saved!.vttKey, saved!.srtKey, saved!.scriptKey];
    expect(keys.every(Boolean)).toBe(true);
    for (const key of keys) expect(await storage.exists(key!)).toBe(true);
    expect(saved!.videoKey).toMatch(/Acme-launch-German\.mp4$/);
    const video = await probeMedia(await storage.resolvePath(saved!.videoKey!));
    expect(video.hasVideo && video.hasAudio).toBe(true);
    expect(video.durationSeconds).toBeCloseTo(10, 0);
  });

  const filmPage = `<html><body><h1>Meet Acme</h1><script>const lines = ["Invoices in one click"];</script></body></html>`;

  it("translates a launch film's page for a whole-video language, and draws the film again to its voice", async () => {
    const made = await launch({ review: false, depth: "video", page: filmPage });
    const { deps, translatedTexts, drawn, translated } = fakes();
    await runTranslateJob(made.job, report, deps);
    expect(translatedTexts[0]!.map((one) => [one.id, one.english])).toEqual([
      ["page:0", "Meet Acme"],
      ["page:1", "Invoices in one click"],
    ]);
    // The product's name is kept as written, in the voice and on screen.
    expect(translated[0]).toContain("Acme launch");
    const voicing = await row(made.languageId);
    expect(voicing).toMatchObject({ status: "voicing", depth: "video" });
    await runLanguageVoiceJob(await jobOf(voicing!.jobId!), report, deps);

    const saved = await row(made.languageId);
    expect(saved).toMatchObject({ status: "ready", depth: "video", error: null });
    expect(drawn).toHaveLength(1);
    expect(drawn[0]).toMatchObject({ kind: "page", templateId: "neon", narrationKey: saved!.audioKey });
    // The page as it was, and the words read off its screen to swap.
    expect(drawn[0]!.content).toBe(filmPage);
    expect(drawn[0]!.screenTexts).toEqual([
      { text: "Meet Acme", typed: false },
      { text: "Invoices in one click", typed: false },
    ]);
    expect([...drawn[0]!.texts.entries()]).toEqual([
      ["page:0", "[de] Meet Acme"],
      ["page:1", "[de] Invoices in one click"],
    ]);
    expect(await storage.exists(saved!.videoKey!)).toBe(true);
  });

  it("keeps the English picture under the voice when the film cannot be drawn again", async () => {
    const made = await launch({ review: false, depth: "video", page: filmPage });
    const { deps } = fakes({ drawFails: true });
    await runTranslateJob(made.job, report, deps);
    const voicing = await row(made.languageId);
    await runLanguageVoiceJob(await jobOf(voicing!.jobId!), report, deps);
    const saved = await row(made.languageId);
    expect(saved).toMatchObject({ status: "ready", depth: "voice", error: PICTURE_KEPT_ENGLISH });
    const video = await probeMedia(await storage.resolvePath(saved!.videoKey!));
    expect(video.hasVideo && video.hasAudio).toBe(true);
  });

  it("makes a launch film whose page shows no words voice and subtitles", async () => {
    const made = await launch({ review: false, depth: "video", page: filmPage, screenTexts: [] });
    const { deps, drawn } = fakes();
    await runTranslateJob(made.job, report, deps);
    const voicing = await row(made.languageId);
    expect(voicing).toMatchObject({ status: "voicing", depth: "voice" });
    await runLanguageVoiceJob(await jobOf(voicing!.jobId!), report, deps);
    expect(drawn).toHaveLength(0);
    expect(await row(made.languageId)).toMatchObject({ status: "ready", depth: "voice", error: null });
  });

  it("revoices a whole-video launch language free on the picture it has, drawing nothing again", async () => {
    const made = await launch({ review: false, depth: "video", page: filmPage });
    const first = fakes();
    await runTranslateJob(made.job, report, first.deps);
    await runLanguageVoiceJob(await jobOf((await row(made.languageId))!.jobId!), report, first.deps);
    const before = await row(made.languageId);
    const lines = (before!.lines as LanguageLine[]).map((one, index) =>
      index === 1 ? { ...one, text: "Rechnungen mit einem Klick.", edited: true } : one,
    );
    const revoiceJob = await prisma.job.create({
      data: {
        projectId: made.projectId,
        type: "language_voice",
        payload: { languageId: made.languageId, lineIds: [lines[1].id], revoice: true },
        maxAttempts: 1,
      },
    });
    await prisma.videoLanguage.update({
      where: { id: made.languageId },
      data: { status: "revoicing", jobId: revoiceJob.id, lines },
    });

    const again = fakes({ drawFails: true });
    await runLanguageVoiceJob(revoiceJob, report, again.deps);
    expect(again.drawn).toHaveLength(0);
    const saved = await row(made.languageId);
    expect(saved).toMatchObject({ status: "ready", depth: "video", error: null });
    expect(saved!.videoKey).not.toBe(before!.videoKey);
  });

  it("keeps the customer's own list of words as written, with the product's name", async () => {
    const made = await launch({ review: true, keepTerms: ["Invoices"] });
    const { deps, translated } = fakes();
    await runTranslateJob(made.job, report, deps);
    expect(translated[0]).toEqual(expect.arrayContaining(["Acme launch", "Invoices"]));
  });

  it("translates no screen text for a launch film whose page was not kept, whatever depth its row says", async () => {
    const made = await launch({ review: true, depth: "video" });
    const { deps, translatedTexts } = fakes();
    await runTranslateJob(made.job, report, deps);
    expect(translatedTexts[0]).toEqual([]);
    const saved = await row(made.languageId);
    expect(saved?.status).toBe("review");
    expect(saved!.texts).toEqual([]);
  });

  it("refuses a launch film whose video is not the one the language was made from", async () => {
    const made = await launch({ review: false });
    const { deps, spoken } = fakes();
    await runTranslateJob(made.job, report, deps);
    const voicing = await row(made.languageId);
    await prisma.launchVersion.update({ where: { id: made.versionId }, data: { script: "Meet Acme, again." } });

    await expect(runLanguageVoiceJob(await jobOf(voicing!.jobId!), report, deps)).rejects.toThrow(/changed/);
    const saved = await row(made.languageId);
    expect(saved?.status).toBe("failed");
    expect(saved?.error).toMatch(/The video changed since this language was translated/);
    expect(spoken).toHaveLength(0);
  });

  it("translates the words on screen for a whole-video language", async () => {
    const made = await demo({ review: true, depth: "video" });
    const { deps, translatedTexts } = fakes();
    await runTranslateJob(made.job, report, deps);
    const saved = await row(made.languageId);
    expect(translatedTexts[0]!.map((t) => t.id)).toEqual(["head:t1", "callout:f1"]);
    expect(saved!.texts).toEqual([
      {
        id: "head:t1",
        kind: "card",
        english: "Acme in two minutes",
        text: "[de] Acme in two minutes",
        edited: false,
        runsLong: false,
      },
      {
        id: "callout:f1",
        kind: "callout",
        english: "Click New invoice",
        text: "[de] Click New invoice",
        edited: false,
        runsLong: false,
      },
    ]);
  });

  it("sends no screen text for a voice language", async () => {
    const made = await demo({ review: true, depth: "voice" });
    const { deps, translatedTexts } = fakes();
    await runTranslateJob(made.job, report, deps);
    expect(translatedTexts[0]).toEqual([]);
    expect((await row(made.languageId))!.texts).toEqual([]);
  });

  it("keeps a long screen text whole and flags it, cutting only past what the field can hold", async () => {
    const made = await demo({ review: true, depth: "video" });
    const { deps } = fakes({
      screenText: (piece) =>
        piece.kind === "card"
          ? { text: "Lang ".repeat(30).trim(), runsLong: true }
          : { text: "x".repeat(400), runsLong: true },
    });
    await runTranslateJob(made.job, report, deps);
    const texts = (await row(made.languageId))!.texts as { id: string; text: string; runsLong: boolean }[];
    // Over its limit but within the field: kept as it is, flagged.
    expect(texts.find((t) => t.id === "head:t1")).toMatchObject({ text: "Lang ".repeat(30).trim(), runsLong: true });
    // Past what a callout label can hold (280): cut to it, still flagged.
    expect(texts.find((t) => t.id === "callout:f1")).toMatchObject({ text: "x".repeat(280), runsLong: true });
  });

  it("keeps a customer's edit to a text whose English did not change when the language is updated", async () => {
    const made = await demo({ review: true, depth: "video" });
    const { deps } = fakes();
    await runTranslateJob(made.job, report, deps);
    const before = (await row(made.languageId))!.texts as { id: string; text: string; edited: boolean }[];
    await prisma.videoLanguage.update({
      where: { id: made.languageId },
      data: {
        status: "translating",
        texts: before.map((t) => (t.id === "head:t1" ? { ...t, text: "Acme in zwei Minuten", edited: true } : t)),
        jobId: (
          await prisma.job.create({
            data: {
              projectId: made.projectId,
              type: "translate",
              payload: { languageId: made.languageId, review: true },
              maxAttempts: 1,
            },
          })
        ).id,
      },
    });
    await runTranslateJob(await jobOf((await row(made.languageId))!.jobId!), report, deps);
    const after = (await row(made.languageId))!.texts as { id: string; text: string; edited: boolean }[];
    expect(after.find((t) => t.id === "head:t1")).toMatchObject({ text: "Acme in zwei Minuten", edited: true });
  });

  it("translates an edited text again, unflagged, once its English changed", async () => {
    const made = await demo({ review: true, depth: "video" });
    const { deps } = fakes();
    await runTranslateJob(made.job, report, deps);
    const before = (await row(made.languageId))!.texts as { id: string; text: string; edited: boolean }[];
    // The customer edited the card's German; then the English card changed.
    const stored = await prisma.timeline.findUniqueOrThrow({ where: { projectId: made.projectId } });
    const data = stored.data as { sections: { head: { content: { elements: { text: string }[] } } } };
    data.sections.head.content.elements[0]!.text = "Acme in one minute";
    await prisma.timeline.update({ where: { projectId: made.projectId }, data: { data } });
    const again = await prisma.job.create({
      data: {
        projectId: made.projectId,
        type: "translate",
        payload: { languageId: made.languageId, review: true },
        maxAttempts: 1,
      },
    });
    await prisma.videoLanguage.update({
      where: { id: made.languageId },
      data: {
        status: "translating",
        jobId: again.id,
        texts: before.map((t) => (t.id === "head:t1" ? { ...t, text: "Acme in zwei Minuten", edited: true } : t)),
      },
    });
    await runTranslateJob(again, report, deps);
    const after = (await row(made.languageId))!.texts as {
      id: string;
      english: string;
      text: string;
      edited: boolean;
    }[];
    expect(after.find((t) => t.id === "head:t1")).toMatchObject({
      english: "Acme in one minute",
      text: "[de] Acme in one minute",
      edited: false,
    });
  });

  it("fails a translation that left out a piece of the text on screen, in words the customer can read", async () => {
    const made = await demo({ review: true, depth: "video" });
    const { deps } = fakes();
    deps.translator = async () => ({
      translate: async (input) => ({
        lines: input.lines.map((one) => ({ id: one.id, text: `[de] ${one.english}` })),
        texts: [{ id: "head:t1", text: "[de] Acme in two minutes", runsLong: false }],
      }),
    });
    await expect(runTranslateJob(made.job, report, deps)).rejects.toThrow(MISSING_TEXT_ERROR);
    const saved = await row(made.languageId);
    expect(saved).toMatchObject({ status: "failed", error: MISSING_TEXT_ERROR, texts: [] });
  });

  it("voices a product demo with no master at all, and leaves the MP4 to the export", async () => {
    const made = await demo({ review: false, master: false });
    const { deps } = fakes();
    await runTranslateJob(made.job, report, deps);
    await runLanguageVoiceJob(await jobOf((await row(made.languageId))!.jobId!), report, deps);
    const saved = await row(made.languageId);
    expect(saved).toMatchObject({ status: "ready", videoKey: null });
    expect(saved!.audioKey && saved!.vttKey && saved!.srtKey && saved!.scriptKey).toBeTruthy();
  });

  /** A ready demo language with an exported MP4 in its folder, as the browser export leaves it. */
  const exported = async (languageId: string, projectId: string) => {
    const old = await storage.upload({
      filename: "Acme-demo-German.mp4",
      source: masterFile,
      prefix: `lang-${languageId.replace(/-/g, "")}`,
    });
    await prisma.videoAsset.create({
      data: {
        projectId,
        key: old.key,
        filename: "Acme-demo-German.mp4",
        mimeType: "video/mp4",
        sizeBytes: BigInt(old.sizeBytes),
        kind: "render",
      },
    });
    return old.key;
  };

  it("clears a demo language's exported MP4 when an update's voice lands", async () => {
    const made = await ready();
    const old = await exported(made.languageId, made.projectId);
    // As the update route and its translation leave it: voicing, the old export still named.
    const voiceJob = await prisma.job.create({
      data: {
        projectId: made.projectId,
        type: "language_voice",
        payload: { languageId: made.languageId },
        maxAttempts: 1,
      },
    });
    await prisma.videoLanguage.update({
      where: { id: made.languageId },
      data: { status: "voicing", jobId: voiceJob.id, videoKey: old },
    });
    const { deps } = fakes();
    await runLanguageVoiceJob(voiceJob, report, deps);
    const saved = await row(made.languageId);
    expect(saved).toMatchObject({ status: "ready", videoKey: null });
    expect(saved!.audioKey).toBeTruthy();
    expect(await storage.exists(old)).toBe(false);
    expect(await prisma.videoAsset.count({ where: { key: old } })).toBe(0);
  });

  it("writes the depth an update asked for only when its translation lands", async () => {
    const made = await ready();
    const before = await row(made.languageId);
    expect(before!.depth).toBe("voice");
    const job = await prisma.job.create({
      data: {
        projectId: made.projectId,
        type: "translate",
        payload: { languageId: made.languageId, review: true, depth: "video" },
        maxAttempts: 1,
      },
    });
    await prisma.videoLanguage.update({
      where: { id: made.languageId },
      data: { status: "translating", jobId: job.id },
    });
    const { deps } = fakes();
    await runTranslateJob(job, report, deps);
    const saved = await row(made.languageId);
    expect(saved).toMatchObject({ status: "review", depth: "video" });
    expect((saved!.texts as { id: string }[]).map((t) => t.id)).toEqual(["head:t1", "callout:f1"]);
  });

  it("clears a demo language's exported MP4 when it is revoiced", async () => {
    const made = await ready();
    // As the browser export leaves it: the MP4 in the language's folder.
    const old = await storage.upload({
      filename: "Acme-demo-German.mp4",
      source: masterFile,
      prefix: `lang-${made.languageId.replace(/-/g, "")}`,
    });
    await prisma.videoAsset.create({
      data: {
        projectId: made.projectId,
        key: old.key,
        filename: "Acme-demo-German.mp4",
        mimeType: "video/mp4",
        sizeBytes: BigInt(old.sizeBytes),
        kind: "render",
      },
    });
    const before = await row(made.languageId);
    const lines = before!.lines as LanguageLine[];
    const revoiceJob = await prisma.job.create({
      data: {
        projectId: made.projectId,
        type: "language_voice",
        payload: { languageId: made.languageId, lineIds: [lines[0].id], revoice: true },
        maxAttempts: 1,
      },
    });
    await prisma.videoLanguage.update({
      where: { id: made.languageId },
      data: { status: "revoicing", jobId: revoiceJob.id, videoKey: old.key },
    });
    const { deps } = fakes();
    await runLanguageVoiceJob(revoiceJob, report, deps);
    const saved = await row(made.languageId);
    expect(saved).toMatchObject({ status: "ready", videoKey: null });
    expect(await storage.exists(old.key)).toBe(false);
    expect(await prisma.videoAsset.count({ where: { key: old.key } })).toBe(0);
  });

  it("revoices only the changed lines, free, clearing their flags and the old error", async () => {
    const made = await ready();
    const before = await row(made.languageId);
    const lines = (before!.lines as LanguageLine[]).map((one, index) =>
      index === 1 ? { ...one, text: "Rechnung senden.", edited: true, runsLong: true } : one,
    );
    const revoiceJob = await prisma.job.create({
      data: {
        projectId: made.projectId,
        type: "language_voice",
        payload: { languageId: made.languageId, lineIds: [lines[1].id], revoice: true },
        maxAttempts: 1,
      },
    });
    await prisma.videoLanguage.update({
      where: { id: made.languageId },
      data: { status: "revoicing", jobId: revoiceJob.id, lines, error: REVOICE_ERROR },
    });

    const { deps, spoken } = fakes();
    await runLanguageVoiceJob(revoiceJob, report, deps);

    expect(spoken.map((one) => one.text)).toEqual(["Rechnung senden."]);
    const saved = await row(made.languageId);
    expect(saved).toMatchObject({ status: "ready", error: null });
    const after = saved!.lines as LanguageLine[];
    expect(after.map((one) => one.edited)).toEqual([false, false]);
    expect(after[1]).toMatchObject({ text: "Rechnung senden.", runsLong: false });
    // The unchanged line keeps the voice it had; the changed one is new.
    expect(after[0].clipKey).toBe(lines[0].clipKey);
    expect(after[1].clipKey).not.toBe(lines[1].clipKey);
    expect(saved!.audioKey).not.toBe(before!.audioKey);
    expect(await storage.exists(before!.audioKey!)).toBe(false);
    expect(await storage.exists(lines[1].clipKey as string)).toBe(false);
    expect(await storage.exists(lines[0].clipKey as string)).toBe(true);
  });

  it("leaves a ready language ready, flags kept, when its free revoice fails", async () => {
    const made = await ready();
    const before = await row(made.languageId);
    const lines = (before!.lines as LanguageLine[]).map((one, index) =>
      index === 0 ? { ...one, text: "Öffnen.", edited: true } : one,
    );
    const revoiceJob = await prisma.job.create({
      data: {
        projectId: made.projectId,
        type: "language_voice",
        payload: { languageId: made.languageId, lineIds: [lines[0].id], revoice: true },
        maxAttempts: 1,
      },
    });
    await prisma.videoLanguage.update({
      where: { id: made.languageId },
      data: { status: "revoicing", jobId: revoiceJob.id, lines },
    });

    const { deps } = fakes({
      voice: () => {
        throw new ProviderError("ElevenLabs is busy");
      },
    });
    await expect(runLanguageVoiceJob(revoiceJob, report, deps)).rejects.toThrow("ElevenLabs is busy");
    const saved = await row(made.languageId);
    expect(saved).toMatchObject({ status: "ready", error: REVOICE_ERROR, audioKey: before!.audioKey });
    expect((saved!.lines as LanguageLine[])[0].edited).toBe(true);
    expect(await storage.exists(before!.audioKey!)).toBe(true);
  });

  it("keeps nothing for a language removed while it was voiced", async () => {
    const made = await demo({ review: false });
    const { deps: translating } = fakes();
    await runTranslateJob(made.job, report, translating);
    const voicing = await row(made.languageId);

    const { deps } = fakes({
      voice: async () => {
        await prisma.videoLanguage.deleteMany({ where: { id: made.languageId } });
      },
    });
    await expect(runLanguageVoiceJob(await jobOf(voicing!.jobId!), report, deps)).resolves.toMatch(/moved on/);
    expect(await row(made.languageId)).toBeNull();
    const left = await prisma.videoAsset.count({
      where: { projectId: made.projectId, key: { startsWith: `lang-${made.languageId.replace(/-/g, "")}/` } },
    });
    expect(left).toBe(0);
  });

  it("does nothing for a translation whose language was asked for again meanwhile", async () => {
    const made = await demo({ review: false });
    await prisma.videoLanguage.update({ where: { id: made.languageId }, data: { jobId: crypto.randomUUID() } });
    const { deps, translated } = fakes();
    await runTranslateJob(made.job, report, deps);
    expect(translated).toHaveLength(0);
    expect((await row(made.languageId))?.status).toBe("translating");
  });

  it("never shows the customer a path or a setting: a failing ffmpeg and a missing key", async () => {
    for (const fails of [
      { audio: new TextEncoder().encode("not audio"), thrown: null, expected: "The audio could not be put together." },
      {
        audio: null,
        thrown: new ProviderError("ELEVENLABS_API_KEY is not configured"),
        expected: "Something went wrong while making this language.",
      },
      {
        audio: null,
        thrown: new ProviderError("ffmpeg exited with code 1: /var/data/work/x.mp3: Invalid data"),
        expected: "Something went wrong while making this language.",
      },
    ]) {
      const made = await demo({ review: false });
      const { deps: translating } = fakes();
      await runTranslateJob(made.job, report, translating);
      const voicing = await row(made.languageId);
      const { deps } = fakes();
      deps.voice = async () => ({
        generateTimedSpeech: async () => {
          if (fails.thrown) throw fails.thrown;
          return { audio: fails.audio!, alignment: null };
        },
      });
      await expect(runLanguageVoiceJob(await jobOf(voicing!.jobId!), report, deps)).rejects.toThrow();
      const saved = await row(made.languageId);
      expect(saved?.status).toBe("failed");
      expect(saved?.error).toBe(fails.expected);
      expect(saved?.error).not.toMatch(/\/|_KEY/);
    }
  });

  it("never speaks, subtitles or writes an inline pause marker, from the translation or an edit", async () => {
    const made = await demo({ review: true });
    const { deps, spoken } = fakes();
    deps.translator = async () => ({
      translate: async (input) => ({
        lines: input.lines.map((one) => ({ id: one.id, text: `Los [1.5s] ${one.english}` })),
        texts: [],
      }),
    });
    await runTranslateJob(made.job, report, deps);
    const reviewed = await row(made.languageId);
    const lines = reviewed!.lines as LanguageLine[];
    expect(lines.map((one) => one.text)).toEqual(["Los Open the dashboard.", "Los Send the invoice."]);

    // The customer types a pause into the script in review, then approves it.
    const edited = lines.map((one, index) => (index === 0 ? { ...one, text: "Öffne [2s] das Dashboard." } : one));
    const voiceJob = await prisma.job.create({
      data: {
        projectId: made.projectId,
        type: "language_voice",
        payload: { languageId: made.languageId },
        maxAttempts: 1,
      },
    });
    await prisma.videoLanguage.update({
      where: { id: made.languageId },
      data: { status: "voicing", jobId: voiceJob.id, lines: edited },
    });
    await runLanguageVoiceJob(voiceJob, report, deps);

    expect(spoken.map((one) => one.text)).toEqual(["Öffne das Dashboard.", "Los Send the invoice."]);
    const saved = await row(made.languageId);
    expect(saved?.status).toBe("ready");
    const vtt = await readFile(await storage.resolvePath(saved!.vttKey!), "utf8");
    const srt = await readFile(await storage.resolvePath(saved!.srtKey!), "utf8");
    const script = await readFile(await storage.resolvePath(saved!.scriptKey!), "utf8");
    for (const text of [vtt, srt, script]) {
      expect(text).not.toContain("[2s]");
      expect(text).toContain("Öffne das Dashboard.");
    }
    const usage = await prisma.usageEvent.findMany({ where: { jobId: voiceJob.id }, orderBy: { quantity: "asc" } });
    expect(usage.map((one) => one.quantity).sort()).toEqual(
      ["Öffne das Dashboard.".length, "Los Send the invoice.".length].sort(),
    );
  });

  /**
   * As the update route leaves a made language it raises to the whole video:
   * translating, a new job, the version it had kept (`made`).
   */
  const raise = async (made: { projectId: string; languageId: string; fingerprint: string }) => {
    const before = (await row(made.languageId))!;
    const job = await prisma.job.create({
      data: {
        projectId: made.projectId,
        type: "translate",
        payload: { languageId: made.languageId, review: false, depth: "video" },
        maxAttempts: 1,
      },
    });
    await prisma.videoLanguage.update({
      where: { id: made.languageId },
      data: {
        status: "translating",
        jobId: job.id,
        lines: [],
        sourceFingerprint: made.fingerprint,
        made: madeVersionOf(before) as never,
      },
    });
    return { before, job };
  };

  it("puts a made language back as the version it had when its remake fails, at translating or voicing", async () => {
    for (const failsAt of ["translating", "voicing"] as const) {
      const made = await ready();
      const { before, job } = await raise(made);
      const clips = (before.lines as LanguageLine[]).map((one) => one.clipKey);
      expect(clips.every(Boolean)).toBe(true);
      const { deps } = fakes({
        voice: () => {
          throw new ProviderError("Could not reach ElevenLabs");
        },
      });
      if (failsAt === "translating") {
        deps.translator = async () => ({
          translate: async () => {
            throw new ProviderError("Could not reach the Anthropic API");
          },
        });
        await expect(runTranslateJob(job, report, deps)).rejects.toThrow();
      } else {
        await runTranslateJob(job, report, deps);
        const voicing = await row(made.languageId);
        // Translated as the whole video: new lines, texts and depth over the version it had.
        expect(voicing).toMatchObject({ status: "voicing", depth: "video" });
        await expect(runLanguageVoiceJob(await jobOf(voicing!.jobId!), report, deps)).rejects.toThrow();
      }

      const saved = (await row(made.languageId))!;
      expect([failsAt, saved.status]).toEqual([failsAt, "ready"]);
      expect(saved).toMatchObject({
        error: UPDATE_ERROR,
        depth: "voice",
        texts: [],
        made: null,
        // Its own fingerprint: it was current, so it is current again.
        sourceFingerprint: made.fingerprint,
        audioKey: before.audioKey,
        vttKey: before.vttKey,
      });
      expect((saved.lines as LanguageLine[]).map((one) => one.clipKey)).toEqual(clips);
      for (const key of clips) expect(await storage.exists(key!)).toBe(true);
    }
  });

  it("lets the kept version go when a remake's voice lands", async () => {
    const made = await ready();
    const { job } = await raise(made);
    const { deps } = fakes();
    await runTranslateJob(job, report, deps);
    const voicing = await row(made.languageId);
    expect(voicing!.made).not.toBeNull();
    await runLanguageVoiceJob(await jobOf(voicing!.jobId!), report, deps);
    const saved = (await row(made.languageId))!;
    expect(saved).toMatchObject({ status: "ready", depth: "video", made: null, error: null });
    expect((saved.texts as unknown[]).length).toBe(2);
  });

  it("keeps a made language with no kept version ready with its files when its update fails, out of date", async () => {
    for (const failsAt of ["translating", "voicing"] as const) {
      const made = await ready();
      const before = await row(made.languageId);
      // As the update route leaves it: translating, a new job, the new fingerprint, the old files.
      const updateJob = await prisma.job.create({
        data: {
          projectId: made.projectId,
          type: "translate",
          payload: { languageId: made.languageId, review: false },
          maxAttempts: 1,
        },
      });
      await prisma.videoLanguage.update({
        where: { id: made.languageId },
        data: { status: "translating", jobId: updateJob.id, lines: [], sourceFingerprint: made.fingerprint },
      });
      const { deps } = fakes({
        voice: () => {
          throw new ProviderError("Could not reach ElevenLabs");
        },
      });
      if (failsAt === "translating") {
        deps.translator = async () => ({
          translate: async () => {
            throw new ProviderError("Could not reach the Anthropic API");
          },
        });
        await expect(runTranslateJob(updateJob, report, deps)).rejects.toThrow();
      } else {
        await runTranslateJob(updateJob, report, deps);
        const voicing = await row(made.languageId);
        expect(voicing?.status).toBe("voicing");
        await expect(runLanguageVoiceJob(await jobOf(voicing!.jobId!), report, deps)).rejects.toThrow();
      }

      const saved = await row(made.languageId);
      expect([failsAt, saved?.status]).toEqual([failsAt, "ready"]);
      expect(saved?.error).toBe(UPDATE_ERROR);
      // Out of date: the files are from the English before, whatever the update wrote.
      expect(saved?.sourceFingerprint).toBe(SUPERSEDED_SOURCE);
      expect(saved?.audioKey).toBe(before!.audioKey);
      expect(await storage.exists(before!.audioKey!)).toBe(true);
    }
  });

  it("says it is still alive while a step runs long, so a slow translation is not settled as dead", async () => {
    const made = await demo({ review: true });
    const { deps } = fakes();
    const heard: string[] = [];
    const listening = async (step: string) => {
      heard.push(step);
      return true;
    };
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      deps.translator = async () => ({
        translate: async (input) => {
          // Two heartbeats' worth of silence inside one model call.
          await vi.advanceTimersByTimeAsync(LANGUAGE_HEARTBEAT_MS * 2);
          return { lines: input.lines.map((one) => ({ id: one.id, text: `[de] ${one.english}` })), texts: [] };
        },
      });
      await runTranslateJob(made.job, listening, deps);
    } finally {
      vi.useRealTimers();
    }
    expect(heard.filter((step) => step === "translating").length).toBeGreaterThanOrEqual(3);
    expect((await row(made.languageId))?.status).toBe("review");
  });

  it("marks a translation that fails as failed, in words the customer can read", async () => {
    const made = await demo({ review: false });
    const { deps } = fakes();
    deps.translator = async () => ({
      translate: async () => {
        throw new Error("socket hang up at 10.0.0.3");
      },
    });
    await expect(runTranslateJob(made.job, report, deps)).rejects.toThrow();
    const saved = await row(made.languageId);
    expect(saved).toMatchObject({ status: "failed", error: "Something went wrong while making this language." });
  });
});

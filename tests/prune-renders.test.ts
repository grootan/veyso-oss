import { describe, expect, it } from "vitest";
import { languageKeyPrefix } from "@veyso/core";
import { isLanguageKey, languageRowKeys, pruneKeep } from "../apps/api/src/prune-renders.js";

/**
 * The launch render cleanup deletes files no version names. A language's
 * video is stored as a render too, and no version names it: these are the
 * checks that keep it.
 */
describe("which launch renders the cleanup may delete", () => {
  const old = new Date("2026-01-01T00:00:00Z");
  const cutoff = new Date("2026-10-01T00:00:00Z");
  const languageId = "3f2b8c1e-1d2a-4b5c-9e8f-0a1b2c3d4e5f";
  const context = (languageKeys: string[] = []) => ({
    versionKeys: new Set(["renders/p/v2.mp4"]),
    languageKeys: new Set(languageKeys),
    withVersions: new Set(["p", "busy"]),
    making: new Set(["busy"]),
    cutoff,
  });
  const asset = (key: string, projectId = "p", createdAt = old) => ({ key, projectId, createdAt });

  it("deletes a render nothing names, and keeps what a version names", () => {
    expect(pruneKeep(asset("renders/p/v1.mp4"), context())).toBeNull();
    expect(pruneKeep(asset("renders/p/v2.mp4"), context())).toBe("version");
  });

  it("never deletes a language's video, named by its row or only by its folder", () => {
    const video = `${languageKeyPrefix(languageId)}/abc-Acme-German.mp4`;
    expect(isLanguageKey(video)).toBe(true);
    // In its folder, even with no row naming it (a job that did not finish).
    expect(pruneKeep(asset(video), context())).toBe("language");
    // Named by a language row wherever it is stored.
    const named = "languages/p/old-German.mp4";
    expect(pruneKeep(asset(named), context([named]))).toBe("language");
    expect(pruneKeep(asset(named), context())).toBeNull();
  });

  it("reads every key a language row names", () => {
    const keys = languageRowKeys([
      { videoKey: "a.mp4", audioKey: "a.mp3", vttKey: "a.vtt", srtKey: "a.srt", scriptKey: "a.txt" },
      { videoKey: null, audioKey: null, vttKey: null, srtKey: null, scriptKey: null },
    ]);
    expect([...keys].sort()).toEqual(["a.mp3", "a.mp4", "a.srt", "a.txt", "a.vtt"]);
  });

  it("keeps the cautious skips: no versions, a version being made, made in the last hour", () => {
    expect(pruneKeep(asset("renders/q/x.mp4", "q"), context())).toBe("no_versions");
    expect(pruneKeep(asset("renders/busy/x.mp4", "busy"), context())).toBe("making");
    expect(pruneKeep(asset("renders/p/new.mp4", "p", new Date("2026-10-02T00:00:00Z")), context())).toBe("recent");
  });

  it("does not mistake a render whose name merely mentions lang- for a language file", () => {
    expect(isLanguageKey("renders/p/slang-video.mp4")).toBe(false);
  });
});

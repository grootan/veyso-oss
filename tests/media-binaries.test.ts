import { describe, expect, it } from "vitest";
import { toolPath } from "@veyso/media";

/**
 * Which binary the media tools actually spawn.
 *
 * `.env.example` ships `FFMPEG_PATH=` and `FFPROBE_PATH=` blank, meaning "find
 * them on PATH". Neither docker-compose's `env_file` nor a plain `.env`
 * delivers a blank line as unset, though — both deliver an empty string, and
 * `??` keeps an empty string. Every probe then ran `spawn("")` and failed with
 * `The argument 'file' cannot be empty`, which names neither ffmpeg nor the
 * setting that caused it.
 */
describe("media tool paths", () => {
  it("falls back to PATH when the setting is blank, not only when it is unset", () => {
    expect(toolPath("", "ffprobe")).toBe("ffprobe");
    expect(toolPath(undefined, "ffprobe")).toBe("ffprobe");
  });

  it("treats whitespace as blank, because a trailing space in an .env is invisible", () => {
    expect(toolPath("   ", "ffmpeg")).toBe("ffmpeg");
  });

  it("honours a real path, and trims what the file may have left on it", () => {
    expect(toolPath("/opt/homebrew/bin/ffmpeg", "ffmpeg")).toBe("/opt/homebrew/bin/ffmpeg");
    expect(toolPath(" /usr/bin/ffprobe ", "ffprobe")).toBe("/usr/bin/ffprobe");
  });
});

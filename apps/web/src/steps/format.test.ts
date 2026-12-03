import { describe, expect, it } from "vitest";
import type { StepRunSummary } from "../api.js";
import { formatBytes, formatDuration, formatKey, formatValue, formatWhen, groupRunsByJob } from "./format.js";

describe("formatDuration", () => {
  it("keeps sub-second steps visible rather than rounding them to zero", () => {
    expect(formatDuration(7)).toBe("7ms");
    expect(formatDuration(999)).toBe("999ms");
  });

  it("switches to seconds and then to minutes", () => {
    expect(formatDuration(1000)).toBe("1.0s");
    expect(formatDuration(59_400)).toBe("59.4s");
    expect(formatDuration(65_000)).toBe("1m 5s");
  });

  it("never rounds into a sixtieth second", () => {
    expect(formatDuration(119_600)).toBe("2m 0s");
  });

  it("renders a run that never finished as unknown, not as instant", () => {
    expect(formatDuration(null)).toBe("—");
  });
});

describe("formatBytes", () => {
  it("scales through the units", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(2048)).toBe("2.0 KB");
    expect(formatBytes(1024 * 1024 * 3)).toBe("3.0 MB");
  });
});

describe("formatKey", () => {
  it("unpicks the camelCase the worker writes", () => {
    expect(formatKey("durationSeconds")).toBe("Duration seconds");
    expect(formatKey("byType")).toBe("By type");
    expect(formatKey("words")).toBe("Words");
  });

  it("leaves a key it cannot improve alone", () => {
    expect(formatKey("model")).toBe("Model");
    expect(formatKey("")).toBe("");
  });
});

describe("formatValue", () => {
  it("says nothing rather than null", () => {
    expect(formatValue("language", null)).toBe("—");
    expect(formatValue("language", undefined)).toBe("—");
    expect(formatValue("model", "")).toBe("—");
  });

  it("reads booleans as answers", () => {
    expect(formatValue("degraded", true)).toBe("yes");
    expect(formatValue("degraded", false)).toBe("no");
  });

  it("gives byte counts a unit", () => {
    expect(formatValue("bytes", 2048)).toBe("2.0 KB");
    expect(formatValue("snapshotBytes", 2048)).toBe("2.0 KB");
  });

  it("holds fractional seconds to two places", () => {
    expect(formatValue("removedSeconds", 12.3456)).toBe("12.35");
    expect(formatValue("scenes", 12)).toBe("12");
  });

  it("falls back to JSON for the nested summaries", () => {
    expect(formatValue("byType", { click: 2 })).toBe('{"click":2}');
  });
});

describe("formatWhen", () => {
  // Built in local time, not from a Z-suffixed literal: "same day" is a local
  // question, and a UTC literal lands on a different date either side of the
  // world.
  const now = new Date(2026, 7, 27, 12, 0, 0);

  it("distinguishes today from an earlier day", () => {
    const today = formatWhen(new Date(2026, 7, 27, 9, 30, 0).toISOString(), now);
    const earlier = formatWhen(new Date(2026, 7, 20, 9, 30, 0).toISOString(), now);
    expect(today).not.toBe(earlier);
    // Only the older one carries a date; today's is a clock time alone.
    expect(/\d/.test(today)).toBe(true);
    expect(earlier.length).toBeGreaterThan(today.length);
  });

  it("survives a timestamp it cannot parse", () => {
    expect(formatWhen("not a date", now)).toBe("—");
  });
});

describe("groupRunsByJob", () => {
  // The API's shape, minus the fields grouping does not look at.
  const run = (id: string, jobId: string, jobType: string, startedAt: string) =>
    ({ id, jobId, jobType, step: id, startedAt }) as unknown as StepRunSummary;

  it("gathers a job's steps into one group, oldest step first", () => {
    // As the API serves it: newest run first.
    const groups = groupRunsByJob([
      run("timeline-built", "job-1", "process", "2026-08-27T10:00:20Z"),
      run("transcribed", "job-1", "process", "2026-08-27T10:00:10Z"),
      run("uploaded", "job-1", "process", "2026-08-27T10:00:00Z"),
    ]);

    expect(groups).toHaveLength(1);
    expect(groups[0].jobType).toBe("process");
    expect(groups[0].runs.map((entry) => entry.step)).toEqual(["uploaded", "transcribed", "timeline-built"]);
  });

  it("keeps jobs newest first", () => {
    const groups = groupRunsByJob([
      run("voice-generated", "job-2", "voice", "2026-08-27T12:00:00Z"),
      run("timeline-built", "job-1", "process", "2026-08-27T10:00:10Z"),
      run("uploaded", "job-1", "process", "2026-08-27T10:00:00Z"),
    ]);

    expect(groups.map((group) => group.jobId)).toEqual(["job-2", "job-1"]);
    expect(groups[1].runs[0].step).toBe("uploaded");
  });

  it("dates a group by its newest run, so a retry cannot sit above a later job", () => {
    // A job that retried hours later is still one job, and one group; dating it
    // from its first run would put an older time above a newer group's.
    const groups = groupRunsByJob([
      run("voice-generated", "job-1", "voice", "2026-08-27T16:46:00Z"),
      run("timeline-built", "job-2", "render", "2026-08-27T16:45:00Z"),
      run("voice-generated", "job-1", "voice", "2026-08-27T16:40:00Z"),
    ]);

    expect(groups.map((group) => group.jobId)).toEqual(["job-1", "job-2"]);
    expect(groups[0].latestAt).toBe("2026-08-27T16:46:00Z");
    expect(groups[0].runs).toHaveLength(2);
  });

  it("does not merge two jobs that ran the same step", () => {
    const groups = groupRunsByJob([
      run("voice-generated", "job-2", "voice", "2026-08-27T12:00:00Z"),
      run("voice-generated", "job-1", "process", "2026-08-27T10:00:00Z"),
    ]);

    expect(groups).toHaveLength(2);
    expect(groups.map((group) => group.jobType)).toEqual(["voice", "process"]);
  });

  it("groups nothing out of nothing", () => {
    expect(groupRunsByJob([])).toEqual([]);
  });
});

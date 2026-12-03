import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { etaLabel, type Eta } from "@veyso/core";
import {
  BROWSER_NOTE,
  countdown,
  foldEta,
  serverRenderLabel,
  smooth,
  smoothedEta,
  type Held,
} from "../apps/web/src/lib/eta.js";
import { useEta, useEtas } from "../apps/web/src/lib/useEta.js";
import { ProgressLine } from "../apps/web/src/components/ProgressLine.js";

describe("smoothing time left", () => {
  it("counts down between polls", () => {
    expect(countdown({ seconds: 300, at: 0 }, 60_000)).toBe(240);
    expect(countdown({ seconds: 30, at: 0 }, 60_000)).toBe(0);
  });

  it("starts at the first estimate", () => {
    expect(smooth(undefined, 300, 0)).toEqual({ seconds: 300, at: 0 });
  });

  it("moves at most 30% toward a new estimate", () => {
    expect(smooth({ seconds: 300, at: 0 }, 600, 0)).toEqual({ seconds: 390, at: 0 });
    expect(smooth({ seconds: 300, at: 0 }, 100, 0)).toEqual({ seconds: 210, at: 0 });
  });

  it("moves freely within the 30%", () => {
    expect(smooth({ seconds: 300, at: 0 }, 320, 0)).toEqual({ seconds: 320, at: 0 });
  });

  it("can still move ten seconds when little is left", () => {
    expect(smooth({ seconds: 5, at: 0 }, 60, 0)).toEqual({ seconds: 15, at: 0 });
  });

  it("smooths only real estimates", () => {
    const passed = smoothedEta({ seconds: 300, at: 0 }, { kind: "slow" }, 0);
    expect(passed).toEqual({ shown: undefined, eta: { kind: "slow" } });
    const smoothed = smoothedEta({ seconds: 300, at: 0 }, { kind: "estimate", seconds: 600 }, 0);
    expect(smoothed.eta).toEqual({ kind: "estimate", seconds: 390 });
  });
});

describe("folding an estimate into the shared memory", () => {
  it("folds each estimate once, however many places show it", () => {
    const memory = new Map<string, Held>();
    foldEta(memory, "j", { kind: "estimate", seconds: 300 }, 0);
    const poll = { kind: "estimate", seconds: 600 } as const;
    foldEta(memory, "j", poll, 0);
    expect(memory.get("j")?.shown.seconds).toBe(390);
    foldEta(memory, "j", poll, 0);
    expect(memory.get("j")?.shown.seconds).toBe(390);
    foldEta(memory, "j", { kind: "estimate", seconds: 600 }, 0);
    expect(memory.get("j")?.shown.seconds).toBe(507);
  });

  it("keeps counting down while two places show the same job from different polls", () => {
    const memory = new Map<string, Held>();
    const page = { kind: "estimate", seconds: 300 } as const;
    const feed = { kind: "estimate", seconds: 300 } as const;
    // Every 5 s tick re-renders both: each poll's object is folded once, not once per tick.
    for (let at = 0; at <= 60_000; at += 5_000) {
      foldEta(memory, "j", page, at);
      foldEta(memory, "j", feed, at);
    }
    const held = memory.get("j")!;
    expect(countdown(held.shown, 60_000)).toBe(240);
  });

  it("is not wiped by a place that has no estimate yet", () => {
    const memory = new Map<string, Held>();
    foldEta(memory, "j", { kind: "estimate", seconds: 300 }, 0);
    foldEta(memory, "j", null, 0);
    foldEta(memory, "j", undefined, 0);
    expect(memory.get("j")?.shown.seconds).toBe(300);
  });

  it("forgets a job not heard from in ten minutes", () => {
    const memory = new Map<string, Held>();
    foldEta(memory, "old", { kind: "estimate", seconds: 300 }, 0);
    foldEta(memory, "recent", { kind: "estimate", seconds: 300 }, 2 * 60_000);
    foldEta(memory, "new", { kind: "estimate", seconds: 300 }, 11 * 60_000);
    expect([...memory.keys()]).toEqual(["recent", "new"]);
  });

  it("forgets a job whose estimate is no longer a real one", () => {
    const memory = new Map<string, Held>();
    foldEta(memory, "j", { kind: "estimate", seconds: 300 }, 0);
    foldEta(memory, "j", { kind: "slow" }, 0);
    expect(memory.has("j")).toBe(false);
  });
});

describe("the browser export note", () => {
  it("tells a browser export to keep the tab open", () => {
    expect(BROWSER_NOTE).toContain("Keep this tab open");
  });
});

describe("the progress line", () => {
  it("shows the step, percent, bar and time left", () => {
    const html = renderToStaticMarkup(
      <ProgressLine
        id="j1"
        label="Writing the script"
        progress={0.54}
        eta={{ kind: "estimate", seconds: 170 }}
        note="We'll email you."
      />,
    );
    expect(html).toContain("Writing the script");
    expect(html).toContain("54%");
    expect(html).toContain('aria-valuenow="54"');
    expect(html).toContain("About 3 minutes left");
    expect(html).toContain("We&#x27;ll email you.");
  });

  it("leaves out time left it does not know", () => {
    const html = renderToStaticMarkup(
      <ProgressLine id="j2" label="Rendering" progress={0.1} eta={{ kind: "unknown" }} />,
    );
    expect(html).not.toContain("left");
  });
});

describe("one job, one number", () => {
  const Both: React.FC<{ eta: Eta }> = ({ eta }) => {
    const [chip] = useEtas([{ key: "shared-job", eta }]);
    const row = useEta("shared-job", eta);
    return (
      <span>
        {etaLabel(chip)}|{etaLabel(row)}
      </span>
    );
  };

  it("gives the chip and the menu row the same smoothed value", () => {
    renderToStaticMarkup(<Both eta={{ kind: "estimate", seconds: 300 }} />);
    // The next poll says ten minutes; both move 30% of the way, to 390 s.
    const html = renderToStaticMarkup(<Both eta={{ kind: "estimate", seconds: 600 }} />);
    expect(html).toBe("<span>About 7 minutes left|About 7 minutes left</span>");
  });

  it("shows nothing for a place whose job has no estimate, whatever another place remembers", () => {
    const One: React.FC<{ eta: Eta | null }> = ({ eta }) => <span>{etaLabel(useEta("finished-job", eta))}</span>;
    renderToStaticMarkup(<One eta={{ kind: "estimate", seconds: 300 }} />);
    expect(renderToStaticMarkup(<One eta={null} />)).toBe("<span></span>");
    expect(renderToStaticMarkup(<One eta={{ kind: "slow" }} />)).toBe("<span>Taking longer than usual</span>");
  });
});

describe("a server export's line", () => {
  it("says what it is doing while it runs, and how it ended after", () => {
    expect(serverRenderLabel("processing", "rendering")).toBe("Rendering the video");
    expect(serverRenderLabel("queued", null)).toBe("Rendering the video");
    expect(serverRenderLabel("completed", "rendering")).toBe("Finished");
    expect(serverRenderLabel("cancelled", "rendering")).toBe("Cancelled");
  });
});

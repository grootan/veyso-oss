import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { LanguageView, LanguagesView } from "../apps/web/src/api.js";
import { languageStepLabel, languageSteps } from "../apps/web/src/languages/languageSteps.js";
import { switchOptions } from "../apps/web/src/editor/languageView.js";
import { LanguageSwitch } from "../apps/web/src/editor/LanguageSwitch.js";
import { LanguageProgress } from "../apps/web/src/editor/LanguageProgress.js";

const language = (over: Partial<LanguageView>): LanguageView =>
  ({
    code: "de",
    name: "German",
    nativeName: "Deutsch",
    direction: "ltr",
    status: "voicing",
    depth: "voice",
    wholeVideo: false,
    outOfDate: false,
    progress: 0.62,
    step: "voicing",
    eta: { kind: "estimate", seconds: 120 },
    downloads: {},
    ...over,
  }) as LanguageView;

describe("the steps of a language", () => {
  it("marks where a voicing language is", () => {
    expect(languageSteps(language({}))).toEqual([
      { label: "Translated", state: "done" },
      { label: "Voicing the script", state: "current" },
      { label: "Finishing", state: "todo" },
    ]);
  });

  it("adds the redraw for the whole video", () => {
    const steps = languageSteps(language({ wholeVideo: true, step: "drawing" }));
    expect(steps.map((s) => s.label)).toEqual([
      "Translated",
      "Voicing the script",
      "Redrawing every word on screen",
      "Finishing",
    ]);
    expect(steps[2].state).toBe("current");
  });

  it("starts at translating", () => {
    expect(languageSteps(language({ status: "translating", step: "translating" }))[0]).toEqual({
      label: "Translating",
      state: "current",
    });
  });

  it("names the step in plain words", () => {
    expect(languageStepLabel(language({}))).toBe("Voicing the script");
    expect(languageStepLabel(language({ status: "translating", step: null }))).toBe("Translating");
  });
});

describe("the switch", () => {
  const view = (languages: LanguageView[]) => ({ source: "en", languages }) as unknown as LanguagesView;

  it("lists a language as soon as it is being made", () => {
    const options = switchOptions(
      view([language({ status: "translating", code: "fr" }), language({ status: "ready", code: "es" })]),
      null,
    );
    expect(options.map((one) => one.code)).toEqual(["fr", "es"]);
  });

  it("does not list one that failed", () => {
    expect(switchOptions(view([language({ status: "failed" })]), null)).toEqual([]);
  });

  it("shows a spinner and the percent on a language being made", () => {
    const html = renderToStaticMarkup(
      <LanguageSwitch view={view([language({})])} current={null} onSwitch={() => undefined} />,
    );
    expect(html).toContain("DE");
    expect(html).toContain("62%");
    expect(html).toContain('aria-expanded="false"');
  });
});

describe("a language's progress", () => {
  const open = (over: Partial<LanguageView>) =>
    renderToStaticMarkup(<LanguageProgress language={language(over)} onClose={() => undefined} />);

  it("names the language and the steps, and promises nothing about email", () => {
    const html = open({});
    expect(html).toContain("German progress");
    expect(html).not.toContain("email");
  });
});

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  applyLaunchLogo,
  buildLaunchPagePrompt,
  generatedPageRules,
  launchLogoPlaceholder,
  launchPageSeconds,
  launchPageSystemPrompt,
  launchRetryMessage,
  launchTemplates,
  type LaunchLogo,
  type LaunchPromptInput,
} from "@veyso/core";
import { LAUNCH_PAGE_MODEL, stripFence } from "@veyso/providers";

const IMAGE_LOGO: LaunchLogo = { kind: "image", dataUri: "data:image/png;base64,AAAA" };
const MATCHED: LaunchLogo = { kind: "wordmark", text: "Acme", family: "Figtree", matched: true, wanted: "Figtree" };
const SUBSTITUTED: LaunchLogo = { kind: "wordmark", text: "Acme", family: "Lora", matched: false, wanted: "Canela" };

const input = (logo: LaunchLogo = IMAGE_LOGO): LaunchPromptInput => ({
  product: { name: "Acme", url: "acme.test", description: "turns invoices into paid invoices" },
  template: launchTemplates[0],
  logo,
  fonts: [],
});

describe("the contract the model is given", () => {
  /**
   * The reason the prompt is built in core from the validator's own constants
   * rather than written out in the provider.
   *
   * A rule the validator enforces and the prompt never mentions is a page
   * rejected for a reason nobody stated — a retry the model cannot act on, and
   * a whole generation thrown away. The two drifting apart would take a long
   * time to notice, because everything would still work, just worse and more
   * expensively.
   */
  it("states every rule the validator will enforce", () => {
    const prompt = launchPageSystemPrompt();
    for (const rule of generatedPageRules) {
      expect(prompt, String(rule.pattern)).toContain(rule.reason);
    }
  });

  it("names the one function it will call", () => {
    expect(launchPageSystemPrompt()).toContain("window.render(t)");
  });

  it("asks for the bare page, because anything else is parsed as markup", () => {
    expect(launchPageSystemPrompt()).toContain("no markdown fence");
  });
});

describe("the brief", () => {
  it("carries the template's art direction verbatim", () => {
    // The style block is the whole of what varies between one film and the
    // next. Paraphrasing it here would make the templates decorative.
    for (const template of launchTemplates) {
      const prompt = buildLaunchPagePrompt({ ...input(), template });
      expect(prompt, template.id).toContain(template.style);
    }
  });

  it("lists the typefaces, and only ones that are loaded", () => {
    const template = launchTemplates[2];
    const prompt = buildLaunchPagePrompt({ ...input(), template });
    for (const family of Object.values(template.fonts)) {
      expect(prompt, family).toContain(`"${family}"`);
    }
    // The consequence is stated, because a silent fallback is the failure the
    // model cannot see and we cannot either until somebody watches it.
    expect(prompt).toContain("There is no network.");
  });

  it("does not repeat a family that fills two roles", () => {
    // Terminal uses JetBrains Mono for both display and mono. Listing it twice
    // reads as a mistake in a prompt that is otherwise precise.
    const prompt = buildLaunchPagePrompt({ ...input(), template: launchTemplates[2] });
    const listed = prompt.slice(prompt.indexOf("only faces available"));
    expect(listed.split('"JetBrains Mono"').length - 1).toBe(1);
  });

  it("forbids invented numbers in the words the video will say", () => {
    // The one failure here that reaches somebody else's customers.
    expect(buildLaunchPagePrompt(input())).toContain("Do not invent statistics");
  });

  it("covers the whole duration with no gap between sections", () => {
    const prompt = buildLaunchPagePrompt(input());
    expect(prompt).toContain("Hook (0-6s)");
    expect(prompt).toContain(`Close (46-${launchPageSeconds}s)`);
  });

  /**
   * The beats are proportions, not seconds.
   *
   * Written as fixed times they described one film length, so a template
   * asking to be shorter produced "Close (46-16s)" — not a tight brief but a
   * contradiction, and a model handed one either ignores the timings or obeys
   * them and makes a mess.
   */
  it("scales the structure to a template that asks to be shorter", () => {
    const short = { ...launchTemplates[0], seconds: 16 };
    const prompt = buildLaunchPagePrompt({ ...input(), template: short });

    const beats = [...prompt.matchAll(/^[1-6]\. \w+ \((\d+)-(\d+)s\)/gm)].map(([, from, to]) => [
      Number(from),
      Number(to),
    ]);
    expect(beats).toHaveLength(6);
    expect(beats[0][0]).toBe(0);
    expect(beats[5][1]).toBe(16);

    // Tiling and forward-moving: a section that starts before the last one
    // ended, or ends before it starts, is a brief nobody can follow.
    for (const [index, [from, to]] of beats.entries()) {
      expect(to, `beat ${index + 1}`).toBeGreaterThan(from);
      if (index > 0) expect(from, `beat ${index + 1}`).toBe(beats[index - 1][1]);
    }
  });

  it("leaves the usual length exactly as it was", () => {
    // The proportions were derived from this cut, so the common case must come
    // out byte-identical — otherwise every existing look quietly changed.
    const prompt = buildLaunchPagePrompt(input());
    for (const beat of ["Hook (0-6s)", "Problem (6-15s)", "Turn (15-21s)", "Product (21-40s)", "Proof (40-46s)"]) {
      expect(prompt, beat).toContain(beat);
    }
  });

  it("gives every template a structure that tiles its own length", () => {
    for (const template of launchTemplates) {
      const prompt = buildLaunchPagePrompt({ ...input(), template });
      const beats = [...prompt.matchAll(/^[1-6]\. \w+ \((\d+)-(\d+)s\)/gm)].map(([, from, to]) => [
        Number(from),
        Number(to),
      ]);
      expect(beats, template.id).toHaveLength(6);
      for (const [index, [from, to]] of beats.entries()) {
        expect(to, `${template.id} beat ${index + 1}`).toBeGreaterThan(from);
      }
    }
  });
});

describe("how the mark is described", () => {
  it("gives the page a placeholder rather than the image", () => {
    // Several kilobytes of base64 in the prompt would be paid for on every
    // call, and a model asked to reproduce it will eventually get a character
    // wrong and produce an image that does not decode.
    const prompt = buildLaunchPagePrompt(input(IMAGE_LOGO));
    expect(prompt).toContain(launchLogoPlaceholder);
    expect(prompt).not.toContain("data:image/png;base64,AAAA");
  });

  it("asks for a wordmark when there is no image, and forbids inventing one", () => {
    const prompt = buildLaunchPagePrompt(input(MATCHED));
    expect(prompt).toContain("Acme");
    expect(prompt).toContain("Figtree");
    expect(prompt).not.toContain(launchLogoPlaceholder);
    expect(prompt).toContain("Do not invent a symbol");
  });

  it("admits a substituted typeface instead of passing it off", () => {
    // A wordmark in the wrong face is somebody else's brand. Telling the model
    // it is a substitute stops it leaning on a face it does not have.
    const prompt = buildLaunchPagePrompt(input(SUBSTITUTED));
    expect(prompt).toContain("Canela");
    expect(prompt).toContain("nearest match");
  });
});

describe("putting the real image in", () => {
  it("replaces every occurrence, not the first", () => {
    // A page may use the mark in the opening and the close. Doing only the
    // first leaves a broken image on the final frame — the one most looked at.
    const html = `<img src="${launchLogoPlaceholder}"><img src="${launchLogoPlaceholder}">`;
    const applied = applyLaunchLogo(html, IMAGE_LOGO);
    expect(applied).not.toContain(launchLogoPlaceholder);
    expect(applied.split("data:image/png;base64,AAAA").length - 1).toBe(2);
  });

  it("leaves a wordmark page alone", () => {
    const html = "<div>Acme</div>";
    expect(applyLaunchLogo(html, MATCHED)).toBe(html);
  });
});

describe("the retry", () => {
  it("says what was wrong, so the retry is a correction and not a re-roll", () => {
    const message = launchRetryMessage([
      { rule: "a", reason: "First thing that was wrong." },
      { rule: "b", reason: "Second thing that was wrong." },
    ]);
    expect(message).toContain("First thing that was wrong.");
    expect(message).toContain("Second thing that was wrong.");
    expect(message).toContain("this is a correction, not a rewrite");
  });
});

describe("the model", () => {
  it("is Opus 5.5", () => {
    expect(LAUNCH_PAGE_MODEL).toBe("claude-opus-5-5");
  });

  /**
   * Pinned means pinned. Every other provider takes its model from the
   * environment and should; this one must not, because a workspace that set
   * ANTHROPIC_MODEL to something small would quietly start producing duller
   * launch videos with nothing in the output to say why.
   */
  it("cannot be moved by the environment", () => {
    const source = readFileSync(
      join(import.meta.dirname, "..", "packages", "providers", "src", "llm", "launch.ts"),
      "utf8",
    )
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/(^|[^:])\/\/.*$/gm, "$1");
    expect(source).not.toContain("process.env");
    // And no constructor or call-site parameter to route around it either.
    expect(source).toMatch(/model:\s*LAUNCH_PAGE_MODEL/);
  });
});

describe("unwrapping the reply", () => {
  it("takes a fenced page out of its fence", () => {
    expect(stripFence("```html\n<body>x</body>\n```")).toBe("<body>x</body>");
    expect(stripFence("```\n<body>x</body>\n```")).toBe("<body>x</body>");
  });

  it("leaves a bare page alone", () => {
    expect(stripFence("<body>x</body>")).toBe("<body>x</body>");
  });

  it("does not mistake a fence inside the page for the wrapper", () => {
    // A page whose copy contains backticks is unusual and not impossible.
    const html = "<body>```</body>";
    expect(stripFence(html)).toBe(html);
  });
});

describe("a length somebody asked for", () => {
  /**
   * Three levels, and the order matters: what was asked for, then what the
   * look wants, then the default. A teaser style asking for sixteen seconds
   * must not override somebody who deliberately asked for thirty.
   */
  it("beats the template's own opinion", () => {
    const teaser = launchTemplates.find((one) => one.seconds !== undefined);
    expect(teaser, "a template with its own length").toBeDefined();

    const asDesigned = buildLaunchPagePrompt({ ...input(), template: teaser! });
    expect(asDesigned).toContain(`-${teaser!.seconds}s)`);

    const asAsked = buildLaunchPagePrompt({ ...input(), template: teaser!, seconds: 30 });
    expect(asAsked).toContain("-30s)");
    expect(asAsked).not.toContain(`-${teaser!.seconds}s)`);
  });

  it("keeps the six beats in proportion at any length", () => {
    for (const seconds of [16, 30, 52, 70]) {
      const prompt = buildLaunchPagePrompt({ ...input(), seconds });
      const beats = [...prompt.matchAll(/^[1-6]\. \w+ \((\d+)-(\d+)s\)/gm)].map(([, from, to]) => [
        Number(from),
        Number(to),
      ]);
      expect(beats, `${seconds}s`).toHaveLength(6);
      expect(beats[0][0], `${seconds}s`).toBe(0);
      expect(beats[5][1], `${seconds}s`).toBe(seconds);
      for (const [index, [from, to]] of beats.entries()) {
        expect(to, `${seconds}s beat ${index + 1}`).toBeGreaterThan(from);
      }
    }
  });
});

describe("the customer's own colours", () => {
  /**
   * Four of the ten looks are written around "the accent colour" rather than a
   * fixed palette — a brand colour sweeping behind the interface, flooding the
   * frame, leaking in from a corner. Nothing supplied one, so the model
   * invented it and those films came back in a palette that was nobody's
   * brand.
   */
  const brand = { accent: "#5B45FF", background: "#0B0B0D", text: "#F4F4F6" };

  const accentStyles = launchTemplates.filter((one) => /accent colour/i.test(one.style));

  it("there really are styles that need one", () => {
    // If this ever hits zero the section below is dead weight; if it grows,
    // the fix already covers the new ones.
    expect(accentStyles.length).toBeGreaterThanOrEqual(4);
  });

  it("names the accent for the styles that ask for it", () => {
    for (const template of accentStyles) {
      const prompt = buildLaunchPagePrompt({ ...input(), template, brand });
      expect(prompt, template.id).toContain("#5B45FF");
      expect(prompt, template.id).toContain("BRAND COLOURS");
    }
  });

  it("says that a style naming its own colours wins", () => {
    // Substituting a brand orange into a lime-on-black film does not make it
    // on-brand, it makes it wrong.
    const prompt = buildLaunchPagePrompt({ ...input(), brand });
    expect(prompt).toContain("the style wins");
  });

  it("ties the phrase to the value, so the instruction is actionable", () => {
    const prompt = buildLaunchPagePrompt({ ...input(), brand });
    expect(prompt).toContain('says "the accent colour", it means the accent named here');
  });

  it("says nothing at all when there are no colours to give", () => {
    // A job queued before this existed carries none, and a film without them
    // is the behaviour that shipped — not an empty heading implying a palette
    // nobody supplied.
    const prompt = buildLaunchPagePrompt(input());
    expect(prompt).not.toContain("BRAND COLOURS");
  });
});

describe("an accent that cannot be seen", () => {
  /**
   * Found by running it: the kit this was checked against had an accent of
   * #0f0f0f. "A light leak in the accent colour" on a near-black ground is an
   * invisible light leak, and five of the ten looks are built on exactly that
   * kind of instruction.
   *
   * Not validated away, because a near-black accent is a legitimate brand
   * choice and refusing to make a film over it is worse than making one that
   * reads. The model is told to keep the hue and move the lightness.
   */
  it("tells the model to make it readable rather than use it blindly", () => {
    const prompt = buildLaunchPagePrompt({
      ...input(),
      brand: { accent: "#0f0f0f", background: "#0b1020", text: "#f8fafc" },
    });
    expect(prompt).toContain("lighten or darken it until it reads, keeping its hue");
  });
});

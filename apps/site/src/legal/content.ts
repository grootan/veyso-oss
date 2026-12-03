/**
 * The three policies, as data.
 *
 * Every factual claim here is taken from what the code does rather than from a
 * template: the sub-processor list is the providers in `.env.example`, the
 * recorder section restates `apps/extension/store/PRIVACY.md`, and the
 * retention wording matches how assets are actually stored. A policy that
 * describes a different product is worse than none, because it is the version
 * somebody will hold us to.
 *
 * It has not been reviewed by a lawyer. Anything that depends on the company's
 * own particulars — registered address, company number, the supervisory
 * authority — is marked TO CONFIRM rather than guessed at, and those must be
 * filled in before this is relied on.
 */

export const COMPANY = "EZTO TECHNOLOGIES Pte. Ltd.";
export const SUPPORT_EMAIL = "support@veyso.io";

/**
 * Shown in the footer beside the copyright. Not read from package.json: that
 * number is the workspace's own and moves with every release of anything,
 * whereas this is the version of the product a visitor is looking at.
 */
export const SITE_VERSION = "1.6.1";

/** The date the wording below last changed. Update it when the wording does. */
export const LAST_UPDATED = "15 October 2026";

export interface Clause {
  heading: string;
  /** Paragraphs. */
  body: string[];
  /** An optional list under the paragraphs. */
  list?: string[];
  /** An optional table: a header pair, then rows. */
  table?: { head: [string, string]; rows: Array<[string, string]> };
}

export interface Policy {
  slug: string;
  title: string;
  /** One sentence, shown under the title and used as the meta description. */
  summary: string;
  clauses: Clause[];
}

const CONTACT: Clause = {
  heading: "Getting in touch",
  body: [
    `Questions about any of this, requests to see or delete your data, and complaints all go to ${SUPPORT_EMAIL}. A person reads it.`,
    `${COMPANY} is the controller of the personal data described here. Registered office and company number: TO CONFIRM.`,
  ],
};

export const PRIVACY: Policy = {
  slug: "privacy",
  title: "Privacy Policy",
  summary: "What Veyso collects, who else sees it, and how long any of it lasts.",
  clauses: [
    {
      heading: "The short version",
      body: [
        "Veyso turns a screen recording — or your website, for a launch film — into a finished video. To do that it has to hold the recording, and it has to send parts of it to the AI providers that transcribe, describe, translate and narrate it. Those are the two things worth knowing.",
        'If you publish a video, the people who watch it are a third party to this: what we record about them is set out under "Videos you publish" below.',
        "We do not sell anything to anybody, we do not run advertising, and we do not build profiles of the people in your recordings.",
      ],
    },
    {
      heading: "What we hold",
      body: ["Three kinds of thing, for three different reasons."],
      table: {
        head: ["What", "Why we have it"],
        rows: [
          [
            "Your account: email address, and name if your sign-in provider supplies one",
            "To know whose projects are whose. Sign-in is handled by PropelAuth; we never see your password.",
          ],
          [
            "Your recordings, and everything derived from them — transcript, script, narration audio, the finished video",
            "They are the product. They stay until you delete the project.",
          ],
          [
            "Interaction events from the recorder: clicks, scrolls and typing events, with a timestamp and the position on screen",
            "So the finished video can zoom to what you actually clicked. The recorder captures a control's visible label, never what you typed into it.",
          ],
          ["Usage and cost figures per project", "So the app can show what a project cost to make."],
          [
            "For a launch film: the website address you give, the text of that page, and its logo, colours and typeface",
            "So the film is about your product and looks like it. Only the public page you point at is read.",
          ],
        ],
      },
    },
    {
      heading: "What the recording itself contains is your call",
      body: [
        "The video captures whatever was on screen. If a customer's name, an invoice number or a staging banner was visible, it is in the file. Veyso can blur regions on request, but it cannot know what is sensitive unless you tell it.",
        "The recorder deliberately does not read what you type. Labels come from a control's visible caption, aria-label, placeholder, title, alt or name — never from a field's contents, which is what keeps passwords out of the capture. This is enforced by an automated check that runs before every release.",
      ],
    },
    {
      heading: "Who else sees it",
      body: [
        "Making a video means sending parts of the recording to providers who do the specialised work. Each receives only what its job needs, and none of them is given your account details.",
      ],
      table: {
        head: ["Provider", "What it receives"],
        rows: [
          ["OpenAI (Whisper)", "The audio track, to transcribe it."],
          [
            "OpenAI",
            "For a narrated video, still frames sampled once a second, to decide which waits to cut. The video itself is never uploaded.",
          ],
          [
            "Anthropic",
            "The transcript and the scene descriptions, to write the script; a launch film's website text or description, to write the film; and the script and on-screen words, to translate them into the languages you add.",
          ],
          [
            "Google (Gemini)",
            "Still frames sampled at scene changes, to describe what is on screen. The video itself is never uploaded.",
          ],
          ["ElevenLabs", "The script text, in each language you add, to speak it."],
          ["PropelAuth", "Your email address, to sign you in."],
          ["Fly.io, Tigris", "Hosting and object storage. They hold the files but do not process them."],
          [
            "Stripe",
            "Your payment details, when you add credit. They go to Stripe directly and never reach our servers — we are told only that a payment succeeded and for how much.",
          ],
        ],
      },
    },
    {
      heading: "Videos you publish",
      body: [
        "Publishing a video gives it a public page and an embed code. Anyone with the link can watch it until you unpublish it, and a new link stops the old one and every embed of it.",
        "For each video you publish we count views: an anonymous identifier for the viewer kept in their browser, which language they watched in, whether they came through the page or an embed, and how far through they got. You see those totals; we do not use them for anything else.",
        "If you ask viewers for their email before the video plays, the addresses they give are collected for you, and that viewer's views are linked to the address. You can download them, and they are kept until you delete the project. You are responsible for having a reason to ask for them and for what you do with them afterwards.",
      ],
    },
    {
      heading: "If you run it yourself",
      body: [
        "Self-hosted Veyso sends us nothing at all. You supply your own provider keys, the footage stays on your machine, and this policy does not apply to it — the providers' own terms do.",
      ],
    },
    {
      heading: "How long",
      body: [
        "Projects and their assets stay until you delete them. Deleting a project removes the recording and everything derived from it.",
        "Account records are kept while the account exists and for a short period afterwards so that billing and abuse questions can still be answered. Anything we are required to keep for accounting purposes is kept for as long as that requires and no longer.",
      ],
    },
    {
      heading: "Your rights",
      body: [
        `You can ask for a copy of what we hold, ask us to correct it, or ask us to delete it. Write to ${SUPPORT_EMAIL} and we will answer within 30 days.`,
        "Where you are in a jurisdiction that grants a right to complain to a supervisory authority, you can do that instead of, or as well as, writing to us. Supervisory authority: TO CONFIRM.",
      ],
    },
    {
      heading: "Analytics",
      body: [
        "We use PostHog to count how the site and the app are used — which pages are read, which buttons are pressed, where people give up. It is set up to record product usage, not to identify individuals to third parties, and it is not loaded at all until you accept analytics cookies.",
        "See the Cookie Policy for what that means in practice and how to change your mind.",
      ],
    },
    CONTACT,
  ],
};

export const TERMS: Policy = {
  slug: "terms",
  title: "Terms and Conditions",
  summary: "The agreement between you and EZTO Technologies for the use of Veyso.",
  clauses: [
    {
      heading: "Who this is between",
      body: [
        `These terms are between you and ${COMPANY} ("we", "us"). Using Veyso means accepting them. If you are agreeing on behalf of an organisation, you are confirming you may bind it.`,
      ],
    },
    {
      heading: "What you may do with it",
      body: [
        "Record your own screen, process it through Veyso, and use the resulting video for anything you like. You own your recordings and you own what comes out.",
        "We claim no rights over your footage or your finished videos beyond what is needed to produce them for you — storing them, sending the necessary parts to the providers listed in the Privacy Policy, and showing them back to you.",
      ],
    },
    {
      heading: "What you may not do with it",
      body: ["The account is yours to use for your own work. It is not for:"],
      list: [
        "Recording anybody who has not agreed to be recorded, where their agreement is required.",
        "Content that is unlawful, or that you do not hold the rights to.",
        "Reselling Veyso's output as a video production service without telling us first.",
        "Attempting to extract the provider keys, circumvent the credit system, or automate the service beyond ordinary use.",
      ],
    },
    {
      heading: "Credit, and what it is not",
      body: [
        "Cloud accounts run on credit. Your first three videos are on us, up to five minutes of footage each. After that you top up, and each video draws from the balance once when it is processed. Re-cuts and voice swaps do not draw again.",
        "Credit is not a subscription. Nothing renews and nothing lapses. Credit does not expire, and it has no cash value — it can be spent on exports and cannot be transferred or refunded once spent.",
        "Rendering is charged separately from the video, because it is a separate cost. A render that runs in your own browser is free — it uses your machine, not ours. A render on our servers draws the machine time it takes, and is shown to you before it starts.",
        "Processing that fails does not draw from your balance, and neither does a failed render. The cost of a video is shown before it is processed.",
      ],
    },
    {
      heading: "Availability",
      body: [
        "We do not promise the service will be uninterrupted. It depends on third-party AI providers, and when one of them is down or rejects a request, the affected step fails.",
        "We will not delete your projects without warning. If we ever have to stop running the service, you will be given reasonable notice and a way to get your files out.",
      ],
    },
    {
      heading: "What we are responsible for",
      body: [
        "Veyso writes scripts with a language model and speaks them with a synthetic voice. Neither is guaranteed to be accurate. Check what it produced before you publish it — you are responsible for what you ship.",
        "To the extent the law allows, our liability to you is limited to the credit you have spent with us in the twelve months before the claim. Nothing here limits liability that cannot lawfully be limited.",
      ],
    },
    {
      heading: "Ending it",
      body: [
        `You can stop using Veyso whenever you like and delete your account by writing to ${SUPPORT_EMAIL}. We may suspend an account that breaches these terms, and will say why.`,
      ],
    },
    {
      heading: "Changes, and the law that applies",
      body: [
        "If these terms change materially, the date at the top changes and account holders are told. Continuing to use the service after that is acceptance.",
        "Governing law and jurisdiction: TO CONFIRM.",
      ],
    },
    CONTACT,
  ],
};

export const COOKIES: Policy = {
  slug: "cookies",
  title: "Cookie Policy",
  summary: "Two kinds of cookie, one of which you can turn off.",
  clauses: [
    {
      heading: "The short version",
      body: [
        "This site sets nothing until you choose. The app sets what it needs to keep you signed in, and nothing else unless you accept analytics. A published video's player keeps one random identifier so its views can be counted.",
      ],
    },
    {
      heading: "What is set",
      body: [],
      table: {
        head: ["Kind", "What it does"],
        rows: [
          [
            "Necessary",
            "Keeps you signed in and remembers this cookie choice. Cannot be turned off, because without it the app cannot tell who you are. Set by PropelAuth and by Veyso itself.",
          ],
          [
            "Analytics",
            "PostHog, which counts page views and interactions so we can see which parts of the product are used and which are abandoned. Off until you accept, and not loaded at all before then.",
          ],
          [
            "Published video player",
            "Not a cookie, but stored in the same place: a random identifier, so a viewer who watches twice is counted once, and a note that this browser has already given its email to a video that asked for one. Neither says who the viewer is. Kept in the browser's local storage for the player's address.",
          ],
        ],
      },
    },
    {
      heading: "Changing your mind",
      body: [
        "Your choice is stored in this browser and is remembered across visits. Clearing your browser's site data for veyso.io forgets it, and you will be asked again on your next visit.",
        "Declining analytics does not limit anything on the site or in the app.",
      ],
    },
    {
      heading: "What we do not do",
      body: [
        "There is no advertising on Veyso, no advertising cookies, and no cross-site tracking. Nothing here is shared with an ad network, because we do not use one.",
      ],
    },
    CONTACT,
  ],
};

export const POLICIES: Policy[] = [PRIVACY, TERMS, COOKIES];

/**
 * The policy for a path, or null when the path is not one of ours.
 *
 * Here rather than beside the component that renders it: this is the whole of
 * the site's routing, it is a pure function of a string, and keeping it out of
 * a .tsx is what lets it be tested without a DOM.
 *
 * Slashes are stripped from both ends so that /privacy, /privacy/ and the bare
 * privacy all answer the same — nginx will serve index.html for all three, and
 * a trailing slash arriving from a link or a search result should not be the
 * difference between a document and the marketing page.
 */
export function policyForPath(pathname: string): Policy | null {
  const slug = pathname.replace(/^\/+|\/+$/g, "");
  return POLICIES.find((policy) => policy.slug === slug) ?? null;
}

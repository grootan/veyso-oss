import { AsyncLocalStorage } from "node:async_hooks";
import { PostHog } from "posthog-node";

/**
 * What each AI call cost, how long it took, and whether it worked.
 *
 * Grouped so PostHog's AI Observability can read it: one Veyso project is a
 * session, one worker job is a trace, and every provider call inside that job
 * is a generation on it. The grouping is carried in async storage rather than
 * threaded through every provider signature, because a provider has no business
 * knowing which job asked.
 *
 * ## What is deliberately not sent
 *
 * Prompts and completions. They are the obvious thing to capture — PostHog's
 * own schema has fields for them and the UI is built around reading them — but
 * for this product the prompt *is* the customer's recording: their transcript,
 * the scene descriptions Gemini wrote from their screen, the script it produced.
 *
 * The Privacy Policy published at veyso.io/privacy names every provider that
 * receives recording content and what each one gets. PostHog is not among them;
 * it appears under Analytics, described as recording "product usage, not to
 * identify individuals to third parties". Sending prompts would make both of
 * those statements false, and they are statements customers were shown.
 *
 * So content is off unless somebody turns it on deliberately, and turning it on
 * means updating that policy first. Everything else — which model, how many
 * tokens, how long, what failed — is what the observability is actually for and
 * carries none of the recording.
 */
export interface AiObservabilityContext {
  /** One Veyso project is one multi-turn AI session. */
  sessionId: string;
  /** One worker job is one turn within that project session. */
  traceId: string;
  /** Omit when the caller has no authenticated user in scope. */
  distinctId?: string;
}

interface AiGeneration {
  provider: string;
  model: string;
  input: unknown;
  output?: unknown;
  inputTokens?: number;
  outputTokens?: number;
  latencySeconds: number;
  error?: string;
}

const context = new AsyncLocalStorage<AiObservabilityContext>();
let client: PostHog | null | undefined;

/** Preserves project and job grouping across the provider calls made by one worker job. */
export function withAiObservabilityContext<T>(value: AiObservabilityContext, operation: () => T): T {
  return context.run(value, operation);
}

/**
 * Whether prompts and completions may be sent.
 *
 * Read per call rather than cached, so a deployment can turn it off without a
 * restart — and so a test can reason about one call at a time.
 */
export function capturesContent(): boolean {
  return /^(1|true|yes)$/i.test(process.env.POSTHOG_AI_CAPTURE_CONTENT?.trim() ?? "");
}

function posthogClient(): PostHog | null {
  if (client !== undefined) return client;

  // Reuse the deployment variables already used by the browser analytics setup,
  // while allowing server-specific names for deployments that prefer them.
  const key = process.env.POSTHOG_API_KEY?.trim() || process.env.VEYSO_POSTHOG_KEY?.trim();
  const host = process.env.POSTHOG_HOST?.trim() || process.env.VEYSO_POSTHOG_HOST?.trim();

  // No key is not an error. `docker compose up` with nothing configured is a
  // supported way to run this, every other provider here degrades quietly when
  // it is not set up, and analytics is the last thing that should be the
  // exception. The generated version threw in development, which would have
  // stopped the worker dead on a laptop that has never had a PostHog project.
  client = key && host ? new PostHog(key, { host }) : null;
  return client;
}

/**
 * Sends one completed provider request as a PostHog AI generation.
 *
 * AI inputs and outputs intentionally use the $ai_* schema so they are shown
 * together in AI Observability rather than as general product analytics data.
 */
export function captureAiGeneration(generation: AiGeneration): void {
  const trace = context.getStore();
  if (!trace) return;

  const posthog = posthogClient();
  if (!posthog) return;

  const content = capturesContent();

  posthog.capture({
    distinctId: trace.distinctId ?? trace.sessionId,
    event: "$ai_generation",
    properties: {
      $ai_trace_id: trace.traceId,
      $ai_session_id: trace.sessionId,
      $ai_model: generation.model,
      $ai_provider: generation.provider,
      // The shape is kept either way so the UI has a generation to show rather
      // than an empty row; what is removed is the text.
      $ai_input: content ? generation.input : redact(generation.input),
      ...(generation.output === undefined
        ? {}
        : { $ai_output_choices: content ? generation.output : redact(generation.output) }),
      ...(generation.inputTokens === undefined ? {} : { $ai_input_tokens: generation.inputTokens }),
      ...(generation.outputTokens === undefined ? {} : { $ai_output_tokens: generation.outputTokens }),
      $ai_latency: generation.latencySeconds,
      ...(generation.error === undefined ? {} : { $ai_is_error: true, $ai_error: generation.error }),
      /**
       * No person profile per project.
       *
       * Without a signed-in user the distinct id falls back to the project, so
       * every project PostHog had never seen became a new person — thousands of
       * profiles that are not people, in the product whose whole model is
       * people. This is PostHog's own answer for backend events.
       */
      ...(trace.distinctId === undefined ? { $process_person_profile: false } : {}),
      // So a chart can tell "we are not capturing this" from "the model said
      // nothing", which otherwise look identical.
      $ai_content_captured: content,
    },
  });
}

/**
 * Message shapes with the words taken out.
 *
 * The roles and the number of turns stay, because they say something about the
 * request and nothing about the recording — and a generation with no structure
 * at all is harder to read than one with its text removed.
 */
function redact(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === "object") {
    const message = value as Record<string, unknown>;
    if (typeof message.content === "string") {
      return { ...message, content: `[${message.content.length} characters, not captured]` };
    }
    return Object.fromEntries(Object.entries(message).map(([key, item]) => [key, redact(item)]));
  }
  if (typeof value === "string") return `[${value.length} characters, not captured]`;
  return value;
}

/** Flushes queued events before a worker process exits. */
export async function shutdownAiObservability(): Promise<void> {
  await client?.shutdown();
}

/** Test seam: forgets the cached client so environment changes are picked up. */
export function resetAiObservability(): void {
  client = undefined;
}

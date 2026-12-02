import { brandKitSchema, defaultBrandKit, type BrandKit } from "@veyso/core";
import { prisma } from "./client.js";
import type { ProviderMode } from "@veyso/core";
import { decryptSecret, encryptSecret, maskSecret } from "./secrets.js";

/**
 * Where a value in effect came from.
 *
 * Shown in the interface next to every field. Without it a settings page is
 * guesswork: a key inherited from the environment and a key someone typed in
 * look identical, and the only way to find out which is in play is to change
 * one and see what breaks.
 */
export type SettingSource = "saved" | "environment" | "unset";

export interface ProviderSettings {
  /** Individual keys per vendor, or OpenRouter for the language work. */
  providerMode: ProviderMode;
  openaiApiKey?: string;
  elevenLabsApiKey?: string;
  elevenLabsVoiceId?: string;
  elevenLabsModel?: string;
  elevenLabsFormat?: string;
  anthropicApiKey?: string;
  anthropicModel?: string;
  geminiApiKey?: string;
  geminiModel?: string;
  openrouterApiKey?: string;
  openrouterVideoModel?: string;
  openrouterScriptModel?: string;
  scriptModel?: string;
  /** Falls back to the script model. Environment-only for now; see CUT_MODEL. */
  cutModel?: string;
  transcriptionModel?: string;
}

const SINGLETON = "singleton";

const env = (name: string): string | undefined => {
  const value = process.env[name]?.trim();
  return value ? value : undefined;
};

/** The stored row, or an empty one. Never creates rows as a side effect of reading. */
async function storedSettings() {
  return prisma.setting.findUnique({ where: { id: SINGLETON } });
}

/**
 * The configuration the providers should actually run with.
 *
 * Saved values beat environment ones. That ordering is the whole point of the
 * settings page: a key typed into a field that is then ignored because a stale
 * variable exists in a shell somewhere is worse than having no page at all.
 * Deployments that want the environment to be authoritative simply never save
 * anything, and every field keeps reporting `environment`.
 *
 * `projectId` narrows the script model only. Nothing else is per-project: keys
 * are an account-level fact, and the transcription model is chosen before a
 * project exists to carry an opinion.
 */
/** What `mergeProviderSettings` reads out of the stored row. */
type StoredProviderSettings = {
  providerMode?: string | null;
  openaiApiKey?: string | null;
  geminiApiKey?: string | null;
  geminiModel?: string | null;
  anthropicApiKey?: string | null;
  anthropicModel?: string | null;
  openrouterApiKey?: string | null;
  openrouterVideoModel?: string | null;
  openrouterScriptModel?: string | null;
  elevenLabsApiKey?: string | null;
  elevenLabsModel?: string | null;
  elevenLabsFormat?: string | null;
  elevenLabsVoiceId?: string | null;
  transcriptionModel?: string | null;
};

/**
 * The configuration the providers should actually run with.
 *
 * The environment wins. It used to be the other way round, because keys were
 * typed into a settings page and a stale variable in some shell quietly
 * ignoring one was the worse failure. That page is gone: keys and models are
 * set in the environment, and a variable that is silently overruled by a row in
 * a database nobody can reach any more is worse than either arrangement alone.
 *
 * Stored values still apply where the environment is silent, so a deployment
 * that upgrades without moving its keys into `.env` keeps working — and moving
 * one there is what takes it over.
 *
 * Pure, and separate from the reading, so the precedence can be tested without
 * a database to seed or a process to configure.
 */
export function mergeProviderSettings(
  stored: StoredProviderSettings | null,
  project: { scriptModel?: string | null } | null,
  environment: Record<string, string | undefined>,
): ProviderSettings {
  /** Blank means "not filled in", not "deliberately empty". */
  const fromEnv = (name: string): string | undefined => {
    const value = environment[name]?.trim();
    return value ? value : undefined;
  };
  const saved = (value: string | null | undefined): string | undefined => {
    const trimmed = value?.trim();
    return trimmed ? trimmed : undefined;
  };
  const secret = (value: string | null | undefined): string | undefined => decryptSecret(value) ?? undefined;

  const mode = fromEnv("PROVIDER_MODE") ?? saved(stored?.providerMode);

  return {
    providerMode: mode === "openrouter" ? "openrouter" : "individual",
    openaiApiKey: fromEnv("OPENAI_API_KEY") ?? secret(stored?.openaiApiKey),
    geminiApiKey: fromEnv("GEMINI_API_KEY") ?? fromEnv("GOOGLE_API_KEY") ?? secret(stored?.geminiApiKey),
    geminiModel: fromEnv("GEMINI_MODEL") ?? saved(stored?.geminiModel),
    anthropicApiKey: fromEnv("ANTHROPIC_API_KEY") ?? secret(stored?.anthropicApiKey),
    anthropicModel: fromEnv("ANTHROPIC_MODEL") ?? saved(stored?.anthropicModel),
    openrouterApiKey: fromEnv("OPENROUTER_API_KEY") ?? secret(stored?.openrouterApiKey),
    openrouterVideoModel: fromEnv("OPENROUTER_VIDEO_MODEL") ?? saved(stored?.openrouterVideoModel),
    openrouterScriptModel: fromEnv("OPENROUTER_SCRIPT_MODEL") ?? saved(stored?.openrouterScriptModel),
    elevenLabsApiKey: fromEnv("ELEVENLABS_API_KEY") ?? secret(stored?.elevenLabsApiKey),
    elevenLabsModel: fromEnv("ELEVENLABS_MODEL_ID") ?? saved(stored?.elevenLabsModel),
    elevenLabsFormat: fromEnv("ELEVENLABS_OUTPUT_FORMAT") ?? saved(stored?.elevenLabsFormat),
    elevenLabsVoiceId: fromEnv("ELEVENLABS_VOICE_ID") ?? saved(stored?.elevenLabsVoiceId),
    /**
     * One answer for the deployment, which is what removing the per-project
     * picker meant. A project override left behind by that picker still applies
     * where nothing else says otherwise, so an existing project keeps rendering
     * as it did rather than changing model the day this ships.
     *
     * `OPENAI_MODEL` is deliberately absent: it names a GPT id, and Anthropic is
     * the only thing that writes a script — a leftover "gpt-4o-mini" here would
     * 404 partway through somebody's upload.
     */
    scriptModel:
      fromEnv("SCRIPT_MODEL") ??
      fromEnv("ANTHROPIC_MODEL") ??
      saved(project?.scriptModel) ??
      saved(stored?.anthropicModel),
    cutModel: fromEnv("CUT_MODEL"),
    transcriptionModel:
      fromEnv("TRANSCRIPTION_MODEL") ?? fromEnv("OPENAI_TRANSCRIPTION_MODEL") ?? saved(stored?.transcriptionModel),
  };
}

export async function resolveProviderSettings(projectId?: string): Promise<ProviderSettings> {
  const [stored, project] = await Promise.all([
    storedSettings(),
    projectId
      ? prisma.project.findUnique({ where: { id: projectId }, select: { scriptModel: true } })
      : Promise.resolve(null),
  ]);

  return mergeProviderSettings(stored, project, process.env);
}

export interface MaskedKey {
  masked: string | null;
  source: SettingSource;
}
export interface SettingValue {
  value: string | null;
  source: SettingSource;
}

export interface SettingsView {
  providerMode: ProviderMode;
  /**
   * The workspace's look and voice. Unlike everything else here it is returned
   * whole rather than masked — none of it is a credential, and a palette you
   * cannot read back is a palette you cannot edit.
   */
  brandKit: BrandKit;
  openaiApiKey: MaskedKey;
  elevenLabsApiKey: MaskedKey;
  elevenLabsVoiceId: SettingValue;
  elevenLabsModel: SettingValue;
  elevenLabsFormat: SettingValue;
  geminiApiKey: MaskedKey;
  geminiModel: SettingValue;
  anthropicApiKey: MaskedKey;
  anthropicModel: SettingValue;
  openrouterApiKey: MaskedKey;
  openrouterVideoModel: SettingValue;
  openrouterScriptModel: SettingValue;
  transcriptionModel: SettingValue;
  updatedAt: string | null;
}

/**
 * The settings as the browser is allowed to see them.
 *
 * Key values never appear here in any form that could be used — only a mask and
 * a provenance. An endpoint that can return a secret is one bug away from
 * handing it to anyone who can reach the port, and this application has no
 * authentication in front of it.
 */
/**
 * The workspace's brand kit, on its own.
 *
 * Separate from `describeSettings` because the pipeline wants a palette, not a
 * key: that one decrypts every credential to describe it, and code that does
 * not need a secret should not be the code that handles one.
 */
/** The brand kit lives on the singleton row. `null` sends somebody to onboarding. */
async function storedBrandKit(): Promise<unknown> {
  return (await storedSettings())?.brandKit ?? null;
}

export async function readBrandKit(): Promise<BrandKit> {
  return brandKitSchema.catch(defaultBrandKit).parse((await storedBrandKit()) ?? {});
}

export async function describeSettings(): Promise<SettingsView> {
  const stored = await storedSettings();
  const brandKit = await storedBrandKit();

  const describeKey = (saved: string | null | undefined, envName: string) => {
    const decrypted = decryptSecret(saved);
    if (decrypted) return { masked: maskSecret(decrypted), source: "saved" as const };
    const fromEnv = env(envName);
    if (fromEnv) return { masked: maskSecret(fromEnv), source: "environment" as const };
    return { masked: null, source: "unset" as const };
  };

  const describeValue = (saved: string | null | undefined, envName: string) => {
    if (saved) return { value: saved, source: "saved" as const };
    const fromEnv = env(envName);
    if (fromEnv) return { value: fromEnv, source: "environment" as const };
    return { value: null, source: "unset" as const };
  };

  return {
    providerMode: stored?.providerMode === "openrouter" ? "openrouter" : "individual",
    // Parsed rather than cast: this column is JSON, so it is whatever was last
    // written to it, and a kit half-filled by an older release should come back
    // complete rather than with holes the editor has to guess at.
    brandKit: brandKitSchema.catch(defaultBrandKit).parse(brandKit ?? {}),
    openaiApiKey: describeKey(stored?.openaiApiKey, "OPENAI_API_KEY"),
    elevenLabsApiKey: describeKey(stored?.elevenLabsApiKey, "ELEVENLABS_API_KEY"),
    elevenLabsVoiceId: describeValue(stored?.elevenLabsVoiceId, "ELEVENLABS_VOICE_ID"),
    elevenLabsModel: describeValue(stored?.elevenLabsModel, "ELEVENLABS_MODEL_ID"),
    elevenLabsFormat: describeValue(stored?.elevenLabsFormat, "ELEVENLABS_OUTPUT_FORMAT"),
    geminiApiKey: describeKey(stored?.geminiApiKey, "GEMINI_API_KEY"),
    geminiModel: describeValue(stored?.geminiModel, "GEMINI_MODEL"),
    anthropicApiKey: describeKey(stored?.anthropicApiKey, "ANTHROPIC_API_KEY"),
    anthropicModel: describeValue(stored?.anthropicModel, "ANTHROPIC_MODEL"),
    openrouterApiKey: describeKey(stored?.openrouterApiKey, "OPENROUTER_API_KEY"),
    openrouterVideoModel: describeValue(stored?.openrouterVideoModel, "OPENROUTER_VIDEO_MODEL"),
    openrouterScriptModel: describeValue(stored?.openrouterScriptModel, "OPENROUTER_SCRIPT_MODEL"),
    transcriptionModel: describeValue(stored?.transcriptionModel, "OPENAI_TRANSCRIPTION_MODEL"),
    updatedAt: stored?.updatedAt?.toISOString() ?? null,
  };
}

export interface SettingsUpdate {
  /** Undefined leaves it alone; null clears it back to the environment. */
  providerMode?: ProviderMode;
  /** Sent whole or not at all — there is no half of a brand kit worth storing. */
  brandKit?: unknown;
  openaiApiKey?: string | null;
  elevenLabsApiKey?: string | null;
  elevenLabsVoiceId?: string | null;
  elevenLabsModel?: string | null;
  elevenLabsFormat?: string | null;
  geminiApiKey?: string | null;
  geminiModel?: string | null;
  anthropicApiKey?: string | null;
  anthropicModel?: string | null;
  openrouterApiKey?: string | null;
  openrouterVideoModel?: string | null;
  openrouterScriptModel?: string | null;
  transcriptionModel?: string | null;
}

/**
 * Writes settings.
 *
 * Three states per field, and they must stay distinguishable: absent means
 * "leave this as it is", null means "forget what I saved and go back to the
 * environment", and a string means "use this". Collapsing null and absent into
 * one — the obvious simplification — would make a saved key impossible to
 * remove through the interface.
 */
export async function saveSettings(update: SettingsUpdate): Promise<SettingsView> {
  const data: Record<string, string | null> = {};

  if (update.openaiApiKey !== undefined) {
    data.openaiApiKey = update.openaiApiKey === null ? null : encryptSecret(update.openaiApiKey);
  }
  if (update.elevenLabsApiKey !== undefined) {
    data.elevenLabsApiKey = update.elevenLabsApiKey === null ? null : encryptSecret(update.elevenLabsApiKey);
  }
  // Keys are encrypted; models and ids are catalogue names, not credentials.
  for (const field of ["geminiApiKey", "anthropicApiKey", "openrouterApiKey"] as const) {
    const value = update[field];
    if (value !== undefined) data[field] = value === null ? null : encryptSecret(value);
  }
  for (const field of [
    "elevenLabsVoiceId",
    "elevenLabsModel",
    "elevenLabsFormat",
    "geminiModel",
    "anthropicModel",
    "openrouterVideoModel",
    "openrouterScriptModel",
    "transcriptionModel",
  ] as const) {
    const value = update[field];
    if (value !== undefined) data[field] = value;
  }
  if (update.providerMode !== undefined) data.providerMode = update.providerMode;

  // The kit is a document: validated here so a malformed write cannot land, and
  // written whole because that is how the editor edits it.
  const brand = update.brandKit === undefined ? undefined : brandKitSchema.parse(update.brandKit);

  const write = { ...data, ...(brand !== undefined ? { brandKit: brand } : {}) };
  if (Object.keys(write).length > 0) {
    await prisma.setting.upsert({ where: { id: SINGLETON }, create: { id: SINGLETON, ...write }, update: write });
  }

  return describeSettings();
}

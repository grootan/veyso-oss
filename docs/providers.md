# Adding a provider

Every external capability is an interface in `packages/core/src/providers.ts`.
Adding a vendor is one file plus a branch in the factory; nothing else in the
system needs to know.

## The interfaces

```ts
interface TranscriptionProvider { transcribe(input): Promise<Transcript> }
interface ScriptProvider        { generateScript(input): Promise<GeneratedScript> }
interface VoiceProvider         { generateSpeech(input): Promise<GeneratedAudio> }
interface VisionProvider        { analyzeVideo(input): Promise<Action[]> }
interface StorageProvider       { upload/download/resolvePath/delete/getUrl/exists }
```

## Writing one

1. Add `packages/providers/src/<capability>/<vendor>.ts` implementing the
   interface. Give it a `name` — it appears in `/ready` and is recorded against
   generated assets.
2. **Validate whatever comes back.** Model output is untrusted input:

   ```ts
   const result = generatedScriptSchema.safeParse(parsed);
   if (!result.success) throw new ProviderError("…failed validation", false, result.error.flatten());
   ```

3. **Classify failures.** `new ProviderError(message, retryable)` — `true` for
   timeouts, rate limits and 5xx; `false` for anything that will fail
   identically next time. The worker's retry policy reads this.
4. **Never let a key escape.** Read it from the environment, keep it in the
   instance, and keep it out of error messages and logs.
5. Add a branch to `createProviders()` in `packages/providers/src/factory.ts`,
   keeping the mock fallback for when the key is absent.
6. Document the environment variables in `.env.example`.

## Mocks are not optional

Every provider needs a deterministic mock, because CI has no keys and neither
does a first-time contributor. Mocks should be plausible, not empty: the voice
mock emits a real silent WAV whose length matches the reading time of the text,
so timeline maths stays honest in tests.

## Action detection

`VisionProvider` is the one place an implementation is genuinely optional.
Two modes exist:

- **Interaction metadata** — `POST /api/projects/:id/actions`. Preferred, and
  used verbatim: a recorder knows _what_ was clicked, which no analysis can
  recover.
- **Video analysis** — the built-in detector uses FFmpeg's scene filter to find
  moments the picture changes sharply. It reports _when_ but not _where_, so
  those actions carry no target and the editor asks the user to place one.

A vision model can be dropped in as a third implementation, but nothing in the
core is allowed to depend on one.

## Storage

`LocalStorageProvider` is the implementation. `S3StorageProvider` is a
placeholder that throws at construction — selecting `STORAGE_PROVIDER=s3` fails
at startup rather than halfway through a render. To implement it, satisfy the
same interface; `resolvePath` is the awkward one, since FFmpeg and Remotion need
a real file, so it will need to fetch to a temp path.

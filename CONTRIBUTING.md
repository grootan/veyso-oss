# Contributing

Thanks for taking a look. Issues and pull requests are both welcome.

## Getting set up

```bash
pnpm install
pnpm db:up
pnpm db:migrate
pnpm dev
```

You need Node 22, pnpm 9, FFmpeg and Docker. See the README for the full local
development notes.

## Before you open a pull request

```bash
pnpm typecheck
pnpm lint
pnpm test
pnpm build
```

CI runs the same four commands with mock providers, so nothing needs an API key.
If your change touches the pipeline, run the end-to-end example too:

```bash
pnpm example
```

## What good looks like here

- **Validate at the boundary.** Anything arriving from a user, a file or a model
  gets a Zod schema. If you add a field to the timeline, add it to the schema in
  `packages/core` first.
- **Keep providers behind their interface.** Nothing outside
  `packages/providers` should know which vendor is in use, and every provider
  needs a mock so tests and CI stay offline.
- **Never call a provider from a Remotion component.** Renders must be
  deterministic. If the renderer needs something, the pipeline puts it in the
  timeline.
- **One timing implementation.** The editor and the renderer both use
  `computeLayout`. If you need frame maths, put it there rather than
  reimplementing it on one side.
- **Comment the why.** The code says what it does; a comment should say why it
  is that way, especially when the obvious approach was rejected for a reason.

## Commits

Conventional commits (`feat:`, `fix:`, `docs:`, `refactor:`, `test:`, `chore:`)
are used to generate release notes. Keep the subject in the imperative mood.

## Adding a provider

See [`docs/providers.md`](docs/providers.md). It is usually one file plus a
branch in the factory.

## Code of conduct

By participating you agree to the [Code of Conduct](CODE_OF_CONDUCT.md).

# Contributing

## Before you start

- For a bug, open an issue with a reproduction first, unless the fix is a one-line change.
- For a new feature or a behaviour change, open an issue to agree on the shape before writing code.
- Report security problems privately, as described in [SECURITY.md](SECURITY.md). Do not open a public issue.

## Local setup

You need Node.js 24 (24.11.1 or later) and pnpm. The repository pins Node 24 in `.nvmrc`.

```sh
nvm use
pnpm install
pnpm quick:test
```

## Checks

| Script                    | What it does                                                                 |
| ------------------------- | ---------------------------------------------------------------------------- |
| `pnpm format:check`       | Checks formatting on tracked files                                           |
| `pnpm lint`               | Runs ESLint with the AdonisJS config (`--max-warnings 0`)                    |
| `pnpm typecheck`          | Runs TypeScript without emitting                                             |
| `pnpm quick:test`         | Runs the Japa test suite                                                     |
| `pnpm test`               | Runs `pnpm quick:test` with coverage thresholds                              |
| `pnpm check`              | Checks formatting, types, lint and Japa coverage                             |
| `pnpm build`              | Compiles to `build/` with declarations                                       |
| `pnpm test:built-exports` | After `pnpm build`, checks every built entry point and packed files          |
| `pnpm test:consumer`      | Packs the package and runs it in a fresh ESM consumer                        |
| `pnpm docs:build`         | Generates the API reference with TypeDoc and builds the Astro Starlight site |
| `pnpm docs:preview`       | Serves the built site locally with search enabled.                           |

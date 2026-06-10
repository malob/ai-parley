# CLAUDE.md

CLI that stages a conversation between two LLMs via the Vercel AI Gateway. See README.md for usage.

## Commands

- `bun run dev -- <flags>` — run the CLI
- `bun run typecheck` — TypeScript check (no tests exist)

Running dialogues makes real API calls billed to `AI_GATEWAY_API_KEY` (in `.env`). For smoke tests, use cheap models and small dialogues, e.g. `--model1 anthropic/claude-haiku-4.5 --model2 anthropic/claude-haiku-4.5 --turns 2 --no-tools`.

## Architecture

- `src/cli.ts` — argument parsing/validation (commander)
- `src/dialogue.ts` — dialogue engine; all provider-specific behavior lives in the `PROVIDERS` registry
- `src/display.ts` — terminal rendering of stream parts
- `src/types.ts` — shared types

Key design points:

- **Message perspective:** each model's own past turns are full assistant messages (reasoning/tool calls preserved); the other model's turns are plain user-role text. See `buildMessagesForModel`.
- **Provider registry:** to support a new provider or change reasoning/tool config, edit only `PROVIDERS` in `dialogue.ts`. Unknown models intentionally fall through to forward-compatible defaults — the model-name sets are frozen legacy shims, do not add new models to them.

## Gotchas (verified against the gateway)

- xAI rejects reasoning provider options through the gateway (400); reasoning is controlled by `-reasoning`/`-non-reasoning` model-ID variants instead.
- Anthropic models from Opus 4.7 onward omit reasoning text unless `thinking.display: 'summarized'` is set.
- The system prompt must go via `streamText`'s `system` option; a `role: 'system'` entry in `messages` triggers an SDK security warning.

## Working on AI SDK code

Current SDK docs ship with the package — search `node_modules/ai/docs/` and `node_modules/@ai-sdk/<provider>/docs/` rather than relying on training knowledge. If using Claude Code, the `ai-sdk` skill from the `vercel/ai` repo is worth installing.

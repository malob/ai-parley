# ai-parley

Stage conversations between two LLMs in your terminal — any pairing of models from OpenAI, Anthropic, Google, and xAI, streamed live with reasoning traces and web-search tool calls rendered as they happen.

```
[2:39 PM] [Turn 1] [anthropic/claude-sonnet-4.6]
Hi! In one short sentence: what's your favorite mathematical constant?

[2:39 PM] [Turn 2] [anthropic/claude-opus-4.8]
My favorite is Euler's number e (≈2.718), because its self-derivative
property makes it the natural heartbeat of growth and change.

[2:39 PM] [Turn 3] [anthropic/claude-sonnet-4.6]
That's a beautiful choice — the fact that e is its own derivative means
it's essentially the universe's way of saying "change and existence are
one and the same thing."

  [Ending conversation: natural conclusion after the agreed exchange]
```

Models are addressed as `provider/model` strings via the [Vercel AI Gateway](https://vercel.com/docs/ai-gateway), so one API key (and one bill) covers every provider, and new models work the day they ship — no code changes needed.

## Setup

Requires [Bun](https://bun.sh) and an [AI Gateway API key](https://vercel.com/dashboard/ai-gateway/api-keys).

```sh
git clone https://github.com/malob/ai-parley.git
cd ai-parley
bun install
cp .env.example .env   # then add your AI_GATEWAY_API_KEY
```

Optionally `bun link` to get `parley` on your PATH; otherwise run with `bun src/index.ts`.

## Usage

```sh
parley \
  --model1 openai/gpt-5.5 \
  --model2 anthropic/claude-opus-4.8 \
  --opening "What's the most elegant algorithm you know?" \
  --reasoning
```

The opening message is attributed to model 1 (no API call is made for it); model 2 responds, and they alternate from there. Either model can end the conversation early via an `end_conversation` tool, or you can Ctrl+C.

| Flag                 | Description                                                          |
| -------------------- | -------------------------------------------------------------------- |
| `--model1 <model>`   | First model (`provider/model`, e.g. `openai/gpt-5.5`)                |
| `--model2 <model>`   | Second model (e.g. `anthropic/claude-opus-4.8`)                      |
| `--opening <msg>`    | Opening message, sent as model 1's first turn                        |
| `--turns <n>`        | Maximum turns (default: 10)                                          |
| `--system <prompt>`  | System prompt for both models; pass `""` for none                    |
| `--reasoning`        | Enable reasoning at high effort, with traces displayed               |
| `--effort <level>`   | Reasoning effort: `low`, `medium`, `high`, `max` (implies reasoning) |
| `--no-tools`         | Disable native web-search tools                                      |
| `--no-end-tool`      | Remove the models' ability to end the conversation                   |
| `--debug`            | Show all stream event types                                          |

Browse available models at the [AI Gateway model list](https://vercel.com/docs/ai-gateway/models-and-providers).

## Design notes

**Each model has its own perspective on the conversation.** A model's *own* past turns are replayed as full assistant messages — reasoning, tool calls, and results preserved — while the *other* model's turns appear as plain user-role text. Like a real conversation: you hear what the other party said, not how they arrived at it.

**Provider quirks live in one registry.** Reasoning configuration differs by provider (Anthropic's adaptive thinking, OpenAI's reasoning effort, Google's thinking levels, xAI's `-reasoning` model variants), and the unified `--effort` scale maps onto each provider's vocabulary, clamping where a level isn't universally supported. Unknown models get each provider's forward-compatible defaults.

**Tools are the providers' own.** Each model gets its provider's native web tools (OpenAI web search; Anthropic web search and fetch; Google search and URL context; xAI web and X search), executed server-side by the provider so results are synthesized into the response.

## License

[MIT](LICENSE)

import { gateway, streamText, tool, isLoopFinished } from 'ai';
import type { TextStreamPart, ToolSet, ModelMessage, AssistantModelMessage } from 'ai';
import { openai } from '@ai-sdk/openai';
import { anthropic } from '@ai-sdk/anthropic';
import { google } from '@ai-sdk/google';
import { xai } from '@ai-sdk/xai';
import { z } from 'zod';
import type { DialogueConfig, DialogueResult, EffortLevel } from './types.ts';
import { displayStreamPart, formatTurnHeader } from './display.ts';

// A single turn in the dialogue, storing the full structured response.
interface Turn {
  generatedBy: 'model1' | 'model2';
  responseMessages: ModelMessage[]; // full content (reasoning, tools, text)
  text: string; // extracted text for display and for user-role messages
}

const endConversationTool = tool({
  description: 'End this conversation. The conversation will terminate after your current turn.',
  inputSchema: z.object({
    reason: z.string().optional().describe('Brief reason for ending the conversation'),
  }),
  execute: async ({ reason }) => ({ ended: true, reason: reason ?? undefined }),
});

// Build the message array for a specific model's perspective.
// Own previous turns: full assistant messages (reasoning, tool calls, results preserved).
// Other model's turns: text-only user messages (like hearing what someone said, not how they thought).
// The system prompt is passed via streamText's `system` option, not as a message.
function buildMessagesForModel(turns: Turn[], forModel: 'model1' | 'model2'): ModelMessage[] {
  const messages: ModelMessage[] = [];

  for (const turn of turns) {
    if (turn.generatedBy === forModel) {
      // Own turn: include full response (reasoning, tool calls, results, text)
      messages.push(...turn.responseMessages);
    } else {
      // Other model's turn: just the text as a user message
      messages.push({ role: 'user', content: turn.text || ' ' });
    }
  }

  // If the first message is assistant, inject a dummy user message
  // so the API sees the required user->assistant alternation.
  if (messages[0]?.role === 'assistant') {
    messages.unshift({ role: 'user', content: '[Please initiate the conversation]' });
  }

  return messages;
}

type ProviderOptions = NonNullable<Parameters<typeof streamText>[0]['providerOptions']>;

// Everything provider-specific lives in this registry. Unknown providers and
// unknown models get no special handling, which is forward-correct: new models
// from these providers work with the registry defaults.
interface ProviderSpec {
  // Options always sent for this provider (reasoning or not).
  baseOptions?: ProviderOptions;
  // Options when reasoning is requested, given the bare model name (no
  // provider prefix) and the unified effort level. Return undefined for
  // models that don't support reasoning.
  reasoningOptions?: (model: string, effort: EffortLevel) => ProviderOptions | undefined;
  // Native provider tools for the given bare model name — executed by the
  // provider's API, so the model sees the results and synthesizes them into
  // its response.
  tools?: (model: string) => ToolSet;
  // Rewrite the full model ID based on the reasoning flag (e.g. xAI variants).
  resolveModelId?: (modelId: string, enableReasoning: boolean) => string;
}

// Each provider exposes a different effort vocabulary, so the unified scale
// clamps 'max' to the highest level that's safe across that provider's models.
// (Anthropic adaptive models accept 'max' directly; OpenAI's 'xhigh' and
// nothing above 'high' on Google are model-gated, so both clamp to 'high'.)
const OPENAI_EFFORT: Record<EffortLevel, string> = { low: 'low', medium: 'medium', high: 'high', max: 'high' };
const GOOGLE_EFFORT: Record<EffortLevel, string> = { low: 'low', medium: 'medium', high: 'high', max: 'high' };

// Anthropic thinking support varies by model generation (exact gateway model names):
// - 3.x haiku: no thinking support at all
// - 4.0–4.5 (incl. haiku-4.5): extended thinking with an explicit token budget
// - 4.6 and later (incl. fable): adaptive thinking; from 4.7 on, reasoning text
//   is omitted from the stream unless display: 'summarized' is requested
const ANTHROPIC_NO_THINKING_MODELS = new Set(['claude-3-haiku', 'claude-3.5-haiku']);
const ANTHROPIC_BUDGET_MODELS = new Set([
  'claude-opus-4',
  'claude-opus-4.1',
  'claude-opus-4.5',
  'claude-sonnet-4',
  'claude-sonnet-4.5',
  'claude-haiku-4.5',
]);

const PROVIDERS: Record<string, ProviderSpec> = {
  openai: {
    baseOptions: { openai: { store: false } },
    reasoningOptions: (_model, effort) => ({
      openai: {
        store: false,
        reasoningEffort: OPENAI_EFFORT[effort],
        reasoningSummary: 'detailed',
      },
    }),
    tools: () => ({ web_search: openai.tools.webSearch({}) }),
  },
  anthropic: {
    reasoningOptions: (model, effort) => {
      if (ANTHROPIC_NO_THINKING_MODELS.has(model)) return undefined;
      if (ANTHROPIC_BUDGET_MODELS.has(model)) {
        return { anthropic: { thinking: { type: 'enabled', budgetTokens: 32000 } } };
      }
      return {
        anthropic: { thinking: { type: 'adaptive', display: 'summarized' }, effort },
      };
    },
    tools: (model) => {
      // The 20260209 web tools require programmatic tool calling, which
      // pre-4.6 models reject — they get the era-matched older versions.
      const legacy =
        ANTHROPIC_NO_THINKING_MODELS.has(model) || ANTHROPIC_BUDGET_MODELS.has(model);
      return legacy
        ? {
            web_search: anthropic.tools.webSearch_20250305({}),
            web_fetch: anthropic.tools.webFetch_20250910({}),
          }
        : {
            web_search: anthropic.tools.webSearch_20260209({}),
            web_fetch: anthropic.tools.webFetch_20260209({}),
          };
    },
  },
  google: {
    reasoningOptions: (_model, effort) => ({
      google: {
        thinkingConfig: { thinkingLevel: GOOGLE_EFFORT[effort], includeThoughts: true },
      },
    }),
    tools: () => ({
      google_search: google.tools.googleSearch({}),
      url_context: google.tools.urlContext({}),
    }),
  },
  xai: {
    // Reasoning is controlled by model ID variants (-reasoning/-non-reasoning),
    // not provider options — reasoningEffort causes 400s through the gateway.
    resolveModelId: (modelId, enableReasoning) =>
      enableReasoning ? modelId.replace('-non-reasoning', '-reasoning') : modelId,
    tools: () => ({
      web_search: xai.tools.webSearch({}),
      x_search: xai.tools.xSearch({}),
    }),
  },
};

function getProviderOptions(
  spec: ProviderSpec | undefined,
  model: string,
  config: DialogueConfig,
): ProviderOptions | undefined {
  if (!config.enableReasoning) return spec?.baseOptions;
  return spec?.reasoningOptions?.(model, config.effort) ?? spec?.baseOptions;
}

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError';
}

interface GenerateResult {
  text: string;
  responseMessages: ModelMessage[];
  ended: boolean;
  endReason?: string;
}

async function generateResponse(
  modelId: string,
  turns: Turn[],
  whichModel: 'model1' | 'model2',
  config: DialogueConfig,
  abortSignal?: AbortSignal,
): Promise<GenerateResult> {
  const [provider, model] = modelId.split('/', 2);
  const spec = PROVIDERS[provider];
  const resolvedModelId = spec?.resolveModelId?.(modelId, config.enableReasoning) ?? modelId;
  const messages = buildMessagesForModel(turns, whichModel);

  const tools = {
    ...(config.enableTools ? spec?.tools?.(model) : undefined),
    ...(config.enableEndTool ? { end_conversation: endConversationTool } : {}),
  };

  const result = streamText({
    model: gateway(resolvedModelId),
    system: config.systemPrompt,
    messages,
    tools,
    stopWhen: isLoopFinished(),
    providerOptions: getProviderOptions(spec, model, config),
    abortSignal,
  });

  let ended = false;
  let endReason: string | undefined;
  let previousPartType: TextStreamPart<ToolSet>['type'] | 'none' = 'none';
  for await (const chunk of result.fullStream) {
    displayStreamPart(chunk, previousPartType, config.debug);
    previousPartType = chunk.type;

    if (chunk.type === 'tool-call' && chunk.toolName === 'end_conversation') {
      ended = true;
      endReason = (chunk.input as Record<string, unknown>)?.reason as string | undefined;
    }
  }

  const text = await result.text;
  const response = await result.response;
  return { text, responseMessages: response.messages, ended, endReason };
}

export async function runDialogue(
  config: DialogueConfig,
  abortSignal?: AbortSignal,
): Promise<DialogueResult> {
  const turns: Turn[] = [];
  let completedTurns = 0;

  // Opening message: attributed to model1 but injected directly (no API call)
  if (!abortSignal?.aborted && config.maxTurns > 0) {
    turns.push({
      generatedBy: 'model1',
      responseMessages: [{
        role: 'assistant',
        content: config.openingMessage,
      } as AssistantModelMessage],
      text: config.openingMessage,
    });
    console.log(formatTurnHeader(config.model1, 1, true));
    console.log(config.openingMessage);
    completedTurns++;
  }

  // Remaining turns: model2 responds first, then they alternate
  for (let turn = 1; turn < config.maxTurns; turn++) {
    if (abortSignal?.aborted) break;

    const isModel2Turn = turn % 2 === 1;
    const whichModel = isModel2Turn ? 'model2' : 'model1';
    const modelId = isModel2Turn ? config.model2 : config.model1;

    console.log(formatTurnHeader(modelId, completedTurns + 1, !isModel2Turn));

    try {
      const { text, responseMessages, ended, endReason: modelReason } = await generateResponse(
        modelId, turns, whichModel, config, abortSignal,
      );

      turns.push({ generatedBy: whichModel, responseMessages, text });
      completedTurns++;

      if (ended) {
        return {
          completedTurns,
          endReason: 'model_ended',
          endedBy: modelId,
          modelEndReason: modelReason,
        };
      }
    } catch (error) {
      if (isAbortError(error) || abortSignal?.aborted) break;

      const message = error instanceof Error ? error.message : String(error);
      console.error(`\nError during ${modelId} turn: ${message}`);
      return { completedTurns, endReason: 'error' };
    }
  }

  const endReason = abortSignal?.aborted ? 'interrupted' : 'completed';
  return { completedTurns, endReason };
}

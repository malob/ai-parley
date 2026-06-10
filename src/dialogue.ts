import { gateway, streamText, tool, isLoopFinished } from 'ai';
import type { TextStreamPart, ToolSet, ModelMessage, AssistantModelMessage } from 'ai';
import { openai } from '@ai-sdk/openai';
import { anthropic } from '@ai-sdk/anthropic';
import { google } from '@ai-sdk/google';
import { xai } from '@ai-sdk/xai';
import { z } from 'zod';
import type { DialogueConfig, DialogueResult } from './types.ts';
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

// Anthropic thinking support varies by model generation (exact gateway model names):
// - 3.x haiku: no thinking support at all
// - 4.0–4.5 (incl. haiku-4.5): extended thinking with an explicit token budget
// - 4.6 and later (incl. fable): adaptive thinking; from 4.7 on, reasoning text
//   is omitted from the stream unless display: 'summarized' is requested
// Unknown/future models default to the adaptive config.
const ANTHROPIC_NO_THINKING_MODELS = new Set(['claude-3-haiku', 'claude-3.5-haiku']);
const ANTHROPIC_BUDGET_MODELS = new Set([
  'claude-opus-4',
  'claude-opus-4.1',
  'claude-opus-4.5',
  'claude-sonnet-4',
  'claude-sonnet-4.5',
  'claude-haiku-4.5',
]);

const OPENAI_BASE = { openai: { store: false } };
const OPENAI_REASONING = { openai: { store: false, reasoningEffort: 'high', reasoningSummary: 'detailed' } };
const ANTHROPIC_ADAPTIVE = {
  anthropic: { thinking: { type: 'adaptive', display: 'summarized' }, effort: 'high' },
};
const ANTHROPIC_ENABLED = { anthropic: { thinking: { type: 'enabled', budgetTokens: 32000 } } };
const GOOGLE_THINKING = { google: { thinkingConfig: { thinkingLevel: 'high', includeThoughts: true } } };

function anthropicReasoningOptions(modelId: string) {
  const model = modelId.replace('anthropic/', '');
  if (ANTHROPIC_NO_THINKING_MODELS.has(model)) return undefined;
  if (ANTHROPIC_BUDGET_MODELS.has(model)) return ANTHROPIC_ENABLED;
  return ANTHROPIC_ADAPTIVE;
}


// For xAI models with explicit reasoning/non-reasoning variants,
// swap the model ID to match the --reasoning flag.
function resolveXaiModelId(modelId: string, enableReasoning: boolean): string {
  if (!modelId.startsWith('xai/')) return modelId;
  if (enableReasoning) {
    return modelId.replace('-non-reasoning', '-reasoning');
  }
  return modelId;
}

function getProviderOptions(modelId: string, enableReasoning: boolean) {
  // OpenAI: always disable storage, add reasoning if requested
  if (modelId.startsWith('openai/'))
    return enableReasoning ? OPENAI_REASONING : OPENAI_BASE;

  if (!enableReasoning) return undefined;

  if (modelId.startsWith('anthropic/')) return anthropicReasoningOptions(modelId);
  if (modelId.startsWith('google/')) return GOOGLE_THINKING;
  // xAI: reasoning is controlled by model ID variants (-reasoning/-non-reasoning),
  // not provider options. reasoningEffort causes 400s through the gateway.
  // Model ID swapping is handled by resolveXaiModelId() in generateResponse.
  return undefined;
}

// Native provider tools — executed by the provider's API, so the model
// sees the results and synthesizes them into its response.
function getTools(modelId: string): Record<string, any> | undefined {
  if (modelId.startsWith('openai/')) {
    return { web_search: openai.tools.webSearch({}) };
  }
  if (modelId.startsWith('anthropic/')) {
    return {
      web_search: anthropic.tools.webSearch_20260209({}),
      web_fetch: anthropic.tools.webFetch_20260209({}),
    };
  }
  if (modelId.startsWith('google/')) {
    return {
      google_search: google.tools.googleSearch({}),
      url_context: google.tools.urlContext({}),
    };
  }
  if (modelId.startsWith('xai/')) {
    return {
      web_search: xai.tools.webSearch({}),
      x_search: xai.tools.xSearch({}),
    };
  }
  return undefined;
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
  const resolvedModelId = resolveXaiModelId(modelId, config.enableReasoning);
  const messages = buildMessagesForModel(turns, whichModel);

  const providerTools = config.enableTools ? getTools(modelId) : undefined;
  const tools = {
    ...providerTools,
    ...(config.enableEndTool ? { end_conversation: endConversationTool } : {}),
  };

  const result = streamText({
    model: gateway(resolvedModelId),
    system: config.systemPrompt,
    messages,
    tools,
    stopWhen: isLoopFinished(),
    providerOptions: getProviderOptions(resolvedModelId, config.enableReasoning),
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

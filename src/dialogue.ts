import { gateway, streamText, isLoopFinished, convertToModelMessages } from 'ai';
import type { TextStreamPart, ToolSet } from 'ai';
import { openai } from '@ai-sdk/openai';
import { anthropic } from '@ai-sdk/anthropic';
import { google } from '@ai-sdk/google';
import { xai } from '@ai-sdk/xai';
import type { DialogueConfig, DialogueResult, DialogueMessage } from './types.ts';
import { displayStreamPart, formatTurnHeader } from './display.ts';

function createSystemMessage(systemPrompt: string): DialogueMessage {
  return {
    id: crypto.randomUUID(),
    role: 'system',
    parts: [{ type: 'text', text: systemPrompt }],
  };
}

// Transform messages so each model sees the conversation from its own perspective:
// its own previous outputs stay as "assistant", the other model's outputs become "user".
function transformMessagesForModel(
  messages: DialogueMessage[],
  forModel: 'model1' | 'model2',
): DialogueMessage[] {
  const transformed = messages.map((msg) => {
    if (msg.role === 'system') return msg;

    if (msg.role === 'assistant' && msg.metadata?.generatedBy) {
      const role = msg.metadata.generatedBy === forModel ? 'assistant' : 'user';
      const flipped = { ...msg, role } as DialogueMessage;

      // The API rejects empty user messages. A model may produce only reasoning
      // or tool calls with no text — use "..." to preserve alternation.
      if (role === 'user') {
        const text = flipped.parts?.find((p) => p.type === 'text');
        if (!text || !('text' in text) || !text.text) {
          return { ...flipped, parts: [{ type: 'text' as const, text: ' ' }] };
        }
      }

      return flipped;
    }

    return msg;
  });

  // If the first non-system message is assistant, inject a dummy user message
  // so the API sees the required user->assistant alternation.
  const firstNonSystem = transformed.findIndex((m) => m.role !== 'system');
  if (firstNonSystem !== -1 && transformed[firstNonSystem].role === 'assistant') {
    transformed.splice(firstNonSystem, 0, {
      id: 'dummy-user-message',
      role: 'user',
      parts: [{ type: 'text', text: '[Please initiate the conversation]' }],
    });
  }

  return transformed;
}

// Anthropic 4.6+ models use adaptive thinking (no budget needed).
// Older models need an explicit budget.
const ANTHROPIC_4_6_MODELS = ['claude-opus-4-6', 'claude-sonnet-4-6'];

function isAdaptiveAnthropicModel(modelId: string): boolean {
  const model = modelId.replace('anthropic/', '');
  return ANTHROPIC_4_6_MODELS.some((m) => model.startsWith(m));
}

const OPENAI_BASE = { openai: { store: false } };
const OPENAI_REASONING = { openai: { store: false, reasoningEffort: 'high', reasoningSummary: 'detailed' } };
const ANTHROPIC_ADAPTIVE = { anthropic: { thinking: { type: 'adaptive' } } };
const ANTHROPIC_ENABLED = { anthropic: { thinking: { type: 'enabled', budgetTokens: 32000 } } };
const GOOGLE_THINKING = { google: { thinkingConfig: { thinkingLevel: 'high', includeThoughts: true } } };
const XAI_REASONING = { xai: { reasoningEffort: 'high' } };

function getProviderOptions(modelId: string, enableReasoning: boolean) {
  // OpenAI: always disable storage, add reasoning if requested
  if (modelId.startsWith('openai/'))
    return enableReasoning ? OPENAI_REASONING : OPENAI_BASE;

  if (!enableReasoning) return undefined;

  if (modelId.startsWith('anthropic/'))
    return isAdaptiveAnthropicModel(modelId) ? ANTHROPIC_ADAPTIVE : ANTHROPIC_ENABLED;
  if (modelId.startsWith('google/')) return GOOGLE_THINKING;
  if (modelId.startsWith('xai/')) return XAI_REASONING;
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

async function generateResponse(
  modelId: string,
  messages: DialogueMessage[],
  whichModel: 'model1' | 'model2',
  config: DialogueConfig,
  abortSignal?: AbortSignal,
): Promise<string> {
  const transformedMessages = transformMessagesForModel(messages, whichModel);
  const modelMessages = await convertToModelMessages(transformedMessages);

  const tools = config.enableTools ? getTools(modelId) : undefined;

  const result = streamText({
    model: gateway(modelId),
    messages: modelMessages,
    ...(tools && { tools, stopWhen: isLoopFinished() }),
    providerOptions: getProviderOptions(modelId, config.enableReasoning),
    abortSignal,
  });

  let previousPartType: TextStreamPart<ToolSet>['type'] | 'none' = 'none';
  for await (const chunk of result.fullStream) {
    displayStreamPart(chunk, previousPartType, config.debug);
    previousPartType = chunk.type;
  }

  return result.text;
}

export async function runDialogue(
  config: DialogueConfig,
  abortSignal?: AbortSignal,
): Promise<DialogueResult> {
  const messages: DialogueMessage[] = [];
  let completedTurns = 0;

  if (config.systemPrompt) {
    messages.push(createSystemMessage(config.systemPrompt));
  }

  // Opening message: attributed to model1 but injected directly (no API call)
  if (!abortSignal?.aborted && config.maxTurns > 0) {
    messages.push({
      id: crypto.randomUUID(),
      role: 'assistant',
      parts: [{ type: 'text', text: config.openingMessage }],
      metadata: { generatedBy: 'model1' },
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
      const response = await generateResponse(modelId, messages, whichModel, config, abortSignal);

      messages.push({
        id: crypto.randomUUID(),
        role: 'assistant',
        parts: [{ type: 'text', text: response }],
        metadata: { generatedBy: whichModel },
      });
      completedTurns++;
    } catch (error) {
      if (isAbortError(error) || abortSignal?.aborted) break;

      const message = error instanceof Error ? error.message : String(error);
      console.error(`\nError during ${modelId} turn: ${message}`);
      return { messages, completedTurns, endReason: 'error' };
    }
  }

  const endReason = abortSignal?.aborted ? 'interrupted' : 'completed';
  return { messages, completedTurns, endReason };
}

import { Command } from 'commander';
import type { DialogueConfig } from './types.ts';

function validateModelId(id: string, flag: string): void {
  if (!id.includes('/')) {
    console.error(
      `Error: ${flag} must be in "provider/model" format (e.g., "openai/gpt-5.5"), got "${id}"`,
    );
    process.exit(1);
  }
}

export function parseArguments(argv: string[]): DialogueConfig {
  const program = new Command();

  program
    .name('llm-dialogue')
    .description(
      'Run a dialogue between two language models.\n\n' +
        'Available models: https://vercel.com/docs/ai-gateway/models-and-providers',
    )
    .version('1.0.0')
    .requiredOption(
      '--model1 <model>',
      'First model (format: provider/model, e.g., openai/gpt-5.5)',
    )
    .requiredOption(
      '--model2 <model>',
      'Second model (format: provider/model, e.g., anthropic/claude-opus-4.8)',
    )
    .requiredOption('--opening <message>', 'Opening message for the first model to send')
    .option('--turns <number>', 'Maximum number of turns in the dialogue', '10')
    .option(
      '--system <prompt>',
      'System prompt for both models',
      'You are in dialogue with another language model.',
    )
    .option('--no-tools', 'Disable tool usage (web search) for all models')
    .option('--no-end-tool', 'Disable the end_conversation tool (models cannot end the dialogue)')
    .option('--reasoning', 'Enable reasoning for models that support it')
    .option('--debug', 'Enable debug logging to show all stream event types');

  program.parse(argv);
  const opts = program.opts();

  validateModelId(opts.model1, '--model1');
  validateModelId(opts.model2, '--model2');

  const maxTurns = parseInt(opts.turns, 10);
  if (isNaN(maxTurns) || maxTurns < 1) {
    program.error(`Invalid --turns value: "${opts.turns}" (must be a positive integer)`);
  }

  return {
    model1: opts.model1,
    model2: opts.model2,
    openingMessage: opts.opening,
    maxTurns,
    systemPrompt: opts.system,
    enableTools: opts.tools,
    enableEndTool: opts.endTool,
    enableReasoning: opts.reasoning || false,
    debug: opts.debug || false,
  };
}

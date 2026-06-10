import { Command } from 'commander';
import packageJson from '../package.json';
import { EFFORT_LEVELS } from './types.ts';
import type { DialogueConfig, EffortLevel } from './types.ts';

function validateModelId(program: Command, id: string, flag: string): void {
  if (!id.includes('/')) {
    program.error(
      `Invalid ${flag} value: "${id}" (must be in "provider/model" format, e.g. "openai/gpt-5.5")`,
    );
  }
}

export function parseArguments(argv: string[]): DialogueConfig {
  const program = new Command();

  program
    .name('parley')
    .description(
      'Run a dialogue between two language models.\n\n' +
        'Available models: https://vercel.com/docs/ai-gateway/models-and-providers',
    )
    .version(packageJson.version)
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
      'System prompt for both models (pass "" for no system prompt)',
      'You are in dialogue with another language model.',
    )
    .option('--no-tools', 'Disable tool usage (web search) for all models')
    .option('--no-end-tool', 'Disable the end_conversation tool (models cannot end the dialogue)')
    .option('--reasoning', 'Enable reasoning for models that support it (effort: high)')
    .option(
      '--effort <level>',
      `Reasoning effort: ${EFFORT_LEVELS.join(' | ')} (implies --reasoning)`,
    )
    .option('--debug', 'Enable debug logging to show all stream event types');

  program.parse(argv);
  const opts = program.opts();

  validateModelId(program, opts.model1, '--model1');
  validateModelId(program, opts.model2, '--model2');

  const maxTurns = parseInt(opts.turns, 10);
  if (isNaN(maxTurns) || maxTurns < 1) {
    program.error(`Invalid --turns value: "${opts.turns}" (must be a positive integer)`);
  }

  const effort = opts.effort as EffortLevel | undefined;
  if (effort !== undefined && !EFFORT_LEVELS.includes(effort)) {
    program.error(
      `Invalid --effort value: "${opts.effort}" (must be one of: ${EFFORT_LEVELS.join(', ')})`,
    );
  }

  return {
    model1: opts.model1,
    model2: opts.model2,
    openingMessage: opts.opening,
    maxTurns,
    systemPrompt: opts.system || undefined,
    enableTools: opts.tools,
    enableEndTool: opts.endTool,
    enableReasoning: Boolean(opts.reasoning) || effort !== undefined,
    effort: effort ?? 'high',
    debug: opts.debug || false,
  };
}

import chalk from 'chalk';
import type { TextStreamPart, ToolSet } from 'ai';

const MODEL_COLORS = {
  model1: chalk.blue,
  model2: chalk.green,
} as const;

export function formatTurnHeader(
  modelName: string,
  turnNumber: number,
  isModel1: boolean,
): string {
  const timestamp = new Date().toLocaleTimeString();
  const timeStr = chalk.dim(`[${timestamp}]`);
  const color = isModel1 ? MODEL_COLORS.model1 : MODEL_COLORS.model2;
  const formattedName = color.bold(`[${modelName}]`);
  const turnStr = chalk.dim(`[Turn ${turnNumber}]`);
  return `\n${chalk.inverse(`${timeStr} ${turnStr} ${formattedName}`)}`;
}

export function displayHeader(model1: string, model2: string, maxTurns: number): void {
  console.clear();
  console.log(chalk.bold('\nLLM Dialogue Session\n'));
  console.log(`${MODEL_COLORS.model1('*')} Model 1: ${model1}`);
  console.log(`${MODEL_COLORS.model2('*')} Model 2: ${model2}`);
  console.log(`${chalk.gray('*')} Max turns: ${maxTurns}`);
  console.log(`${chalk.gray('*')} Press Ctrl+C to stop\n`);
  console.log(chalk.gray('-'.repeat(60)));
}

export function displaySummary(
  completedTurns: number,
  duration: number,
  endReason: 'completed' | 'interrupted' | 'error' | 'model_ended',
  endedBy?: string,
): void {
  console.log(chalk.gray('\n' + '-'.repeat(60)));
  console.log('\n' + chalk.bold('Summary:'));
  console.log(`  Total turns: ${completedTurns}`);
  console.log(`  Duration: ${(duration / 1000).toFixed(1)}s`);

  const statusMap = {
    completed: chalk.green('Completed (turn limit)'),
    interrupted: chalk.yellow('Interrupted'),
    error: chalk.red('Failed'),
    model_ended: chalk.cyan(`Ended by ${endedBy ?? 'model'}`),
  } as const;
  console.log(`  Status: ${statusMap[endReason]}`);
}

export function displayStreamPart(
  part: TextStreamPart<ToolSet>,
  previousPartType: TextStreamPart<ToolSet>['type'] | 'none',
  debug: boolean = false,
): void {
  if (debug) {
    process.stderr.write(chalk.red(`<${part.type}>`));
  }

  switch (part.type) {
    case 'reasoning-start':
      console.log(chalk.dim('-'.repeat(40)));
      console.log(chalk.dim('Thinking...'));
      console.log();
      break;

    case 'reasoning-delta':
      process.stdout.write(chalk.dim(part.text));
      break;

    case 'reasoning-end':
      console.log();
      console.log(chalk.dim('-'.repeat(40)));
      console.log();
      break;

    case 'text-delta':
      process.stdout.write(part.text);
      break;

    case 'tool-input-start':
      if (previousPartType === 'text-end') console.log('\n');
      break;

    case 'tool-call': {
      const input = part.input as Record<string, unknown>;
      if (part.toolName === 'end_conversation') {
        const reason = input?.reason as string | undefined;
        const label = reason
          ? chalk.yellow(`[Ending conversation: ${reason}]`)
          : chalk.yellow('[Ending conversation]');
        console.log(`\n  ${label}`);
        break;
      }
      const searchTools = ['web_search', 'google_search', 'x_search', 'perplexity_search'];
      let label: string;
      if (searchTools.includes(part.toolName)) {
        label = chalk.cyan(`Searching: "${input?.query ?? '...'}"`)
      } else if (part.toolName === 'web_fetch') {
        label = chalk.cyan(`Fetching: ${input?.url ?? '...'}`);
      } else {
        label = chalk.gray(`Tool: ${part.toolName}`);
      }
      console.log(`  ${label}`);
      break;
    }

    case 'tool-result':
      if (part.toolName === 'end_conversation') break;
      console.log(`  ${chalk.green(`Done: ${part.toolName}`)}`);
      console.log();
      break;

    case 'tool-error':
      console.log(`  ${chalk.red(`Tool failed: ${part.toolName}: ${part.error}`)}`);
      break;

    case 'text-start':
      if (previousPartType === 'tool-result') console.log();
      break;

    case 'source':
      if (debug) {
        const label = part.sourceType === 'url' ? part.url : part.title;
        console.log(chalk.dim(`  [source: ${label}]`));
      }
      break;

    case 'finish':
      console.log();
      break;

    case 'error':
      console.error(chalk.red(`Stream error: ${part.error}`));
      break;

    // Silently ignore lifecycle/internal events
    case 'start':
    case 'start-step':
    case 'finish-step':
    case 'text-end':
    case 'tool-input-delta':
    case 'tool-input-end':
    case 'abort':
    case 'file':
    case 'raw':
      break;

    default:
      if (debug) {
        process.stderr.write(chalk.red(`<unknown:${(part as any).type}>`));
      }
  }
}

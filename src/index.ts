#!/usr/bin/env bun

import chalk from 'chalk';
import { parseArguments } from './cli.ts';
import { runDialogue } from './dialogue.ts';
import { displayHeader, displaySummary } from './display.ts';

async function main(): Promise<void> {
  if (!process.env.AI_GATEWAY_API_KEY) {
    console.error('Error: AI_GATEWAY_API_KEY environment variable is required.');
    console.error('Get one at: https://vercel.com/dashboard/ai-gateway/api-keys');
    process.exit(1);
  }

  const config = parseArguments(process.argv);

  const abortController = new AbortController();
  let hasInterrupted = false;
  process.on('SIGINT', () => {
    if (!hasInterrupted) {
      hasInterrupted = true;
      console.log(chalk.yellow('\n\nInterrupting dialogue...'));
      abortController.abort();
    } else {
      process.exit(130);
    }
  });

  displayHeader(config.model1, config.model2, config.maxTurns);

  if (config.systemPrompt) {
    console.log(`\n[System]: ${config.systemPrompt}\n`);
  }

  const startTime = Date.now();
  const result = await runDialogue(config, abortController.signal);
  displaySummary(result.completedTurns, Date.now() - startTime, result.endReason, result.endedBy);
}

main().catch((error) => {
  const message =
    error instanceof Error
      ? error.message
      : typeof error === 'string'
        ? error
        : JSON.stringify(error, null, 2);
  console.error(chalk.red('Error:'), message);
  process.exit(1);
});

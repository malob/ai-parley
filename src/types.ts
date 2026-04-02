import type { UIMessage } from 'ai';

export type MessageMetadata = {
  generatedBy?: 'model1' | 'model2';
};

export type DialogueMessage = UIMessage<MessageMetadata>;

export interface DialogueConfig {
  model1: string;
  model2: string;
  openingMessage: string;
  maxTurns: number;
  systemPrompt?: string;
  enableTools: boolean;
  enableReasoning: boolean;
  debug: boolean;
}

export interface DialogueResult {
  messages: DialogueMessage[];
  completedTurns: number;
  endReason: 'completed' | 'interrupted' | 'error';
}

export interface DialogueConfig {
  model1: string;
  model2: string;
  openingMessage: string;
  maxTurns: number;
  systemPrompt?: string;
  enableTools: boolean;
  enableEndTool: boolean;
  enableReasoning: boolean;
  debug: boolean;
}

export interface DialogueResult {
  completedTurns: number;
  endReason: 'completed' | 'interrupted' | 'error' | 'model_ended';
  endedBy?: string;
  modelEndReason?: string;
}

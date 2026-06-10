export const EFFORT_LEVELS = ['low', 'medium', 'high', 'max'] as const;
export type EffortLevel = (typeof EFFORT_LEVELS)[number];

export interface DialogueConfig {
  model1: string;
  model2: string;
  openingMessage: string;
  maxTurns: number;
  systemPrompt?: string;
  enableTools: boolean;
  enableEndTool: boolean;
  enableReasoning: boolean;
  effort: EffortLevel;
  debug: boolean;
}

export interface DialogueResult {
  completedTurns: number;
  endReason: 'completed' | 'interrupted' | 'error' | 'model_ended';
  endedBy?: string;
  modelEndReason?: string;
}

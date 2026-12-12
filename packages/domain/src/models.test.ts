import { describe, expect, it } from 'vitest';
import {
  ModelChoice,
  MODEL_OPTIONS,
  PROVIDERS,
  listedModels,
  modelOption,
  modelWithProvider,
} from './models.js';

describe('model options', () => {
  it('has exactly one option per model choice', () => {
    for (const id of ModelChoice.options) {
      expect(MODEL_OPTIONS.filter((o) => o.id === id)).toHaveLength(1);
    }
    expect(MODEL_OPTIONS).toHaveLength(ModelChoice.options.length);
  });

  it('maps gpt-sol to OpenAI gpt-6.1-sol', () => {
    expect(modelOption('gpt-sol').provider).toBe('openai');
    expect(modelOption('gpt-sol').model).toBe('gpt-6.1-sol');
  });

  it('lists providers in order and only uses known ones', () => {
    expect(PROVIDERS).toEqual(['anthropic', 'openai', 'google']);
    for (const o of MODEL_OPTIONS) expect(PROVIDERS).toContain(o.provider);
  });

  it('lists only models with a benchmark', () => {
    expect(listedModels().map((o) => o.id)).toEqual(['haiku', 'sonnet', 'gpt-sol', 'gemini-argon']);
  });

  it('sends info findings and a lead turn only for GPT Luna (follow-up 3 passed twice)', () => {
    expect(MODEL_OPTIONS.filter((o) => o.repairInfoRules?.length).map((o) => o.id)).toEqual([
      'gpt-luna',
    ]);
    expect(MODEL_OPTIONS.filter((o) => o.repairLeadRules?.length).map((o) => o.id)).toEqual([
      'gpt-luna',
    ]);
    expect(modelOption('gpt-luna').repairLeadRules).toEqual(['VR-018']);
  });
});

describe('modelWithProvider', () => {
  it('adds the provider only when the model name does not already say it', () => {
    expect(modelWithProvider({ label: 'GPT-6.1 Sol', provider: 'openai' })).toBe(
      'GPT-6.1 Sol · OpenAI',
    );
    expect(modelWithProvider({ label: 'Claude Haiku 5.5', provider: 'anthropic' })).toBe(
      'Claude Haiku 5.5',
    );
    expect(modelWithProvider({ label: 'Gemini 4 Argon', provider: 'google' })).toBe(
      'Gemini 4 Argon',
    );
  });
});

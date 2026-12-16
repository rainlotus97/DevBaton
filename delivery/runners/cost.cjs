'use strict';

// Approximate USD per 1M tokens [input, output, cached] for common CLI models
const MODEL_RATES = {
  'claude-opus': [15, 75, 1.5],
  'claude-sonnet': [3, 15, 0.3],
  'claude-haiku': [0.8, 4, 0.08],
  'gpt-5': [1.25, 10, 0.125],
  'o3': [2, 8, 0.5],
  'o4-mini': [1.1, 4.4, 0.275],
  'gpt-4.1': [2, 8, 0.5],
  'gemini-2.5-pro': [1.25, 10, 0.31],
  'gemini-2.5-flash': [0.3, 2.5, 0.075],
  default: [2.5, 10, 0.25],
};

function ratesForModel(modelHint = '') {
  const clean = String(modelHint || '').toLowerCase();
  for (const [key, rates] of Object.entries(MODEL_RATES)) {
    if (key !== 'default' && clean.includes(key)) return rates;
  }
  return MODEL_RATES.default;
}

function estimateTokenCost(tokenSummary, modelHint) {
  const summary = typeof tokenSummary?.total==='object' ? tokenSummary.total : tokenSummary || {};
  const input = Math.max(0, Number(summary.input ?? summary.inputTokens ?? 0) || 0);
  const output = Math.max(0, Number(summary.output ?? summary.outputTokens ?? 0) || 0);
  const cached = Math.max(0, Number(summary.cacheRead ?? summary.cached ?? summary.cachedInputTokens ?? 0) || 0);
  const explicitTotal = Number(summary.total ?? summary.totalTokens ?? 0) || 0;
  const total = explicitTotal || input + output;
  const [inRate, outRate, cachedRate] = ratesForModel(modelHint || summary.model);
  const uncachedInput = Math.max(0, input - cached);
  const estimatedUsd = Number((
    (uncachedInput * inRate + cached * cachedRate + output * outRate) / 1_000_000
  ).toFixed(4));

  return {
    input,
    output,
    cached,
    total,
    estimatedUsd: tokenSummary?.byModel ? Number(Object.entries(tokenSummary.byModel)
      .reduce((sum,[name,row])=>sum+estimateTokenCost(row,name==='unknown'?modelHint:name).estimatedUsd,0).toFixed(4)) : estimatedUsd,
    source: summary.hasUsage===false?'unknown':summary.unknownAttempts?'partial':'reported',
    model: modelHint || summary.model || null,
  };
}

module.exports = {
  MODEL_RATES,
  ratesForModel,
  estimateTokenCost,
};

import type { Usage } from '../providers/types.js';
import type { FableConfig } from '../config/schema.js';
import { formatMoney } from '../utils/text.js';

export interface UsageTotals {
  calls: number;
  promptTokens: number;
  completionTokens: number;
  cachedTokens: number;
  totalTokens: number;
}

export class UsageTracker {
  readonly sessionStarted = Date.now();
  totals: UsageTotals = {
    calls: 0,
    promptTokens: 0,
    completionTokens: 0,
    cachedTokens: 0,
    totalTokens: 0,
  };
  byModel: Record<string, UsageTotals> = {};

  add(usage: Usage, model: string): void {
    this.totals.calls += 1;
    this.totals.promptTokens += usage.promptTokens;
    this.totals.completionTokens += usage.completionTokens;
    this.totals.cachedTokens += usage.cachedTokens;
    this.totals.totalTokens += usage.totalTokens || usage.promptTokens + usage.completionTokens;

    const entry =
      this.byModel[model] ??
      (this.byModel[model] = {
        calls: 0,
        promptTokens: 0,
        completionTokens: 0,
        cachedTokens: 0,
        totalTokens: 0,
      });
    entry.calls += 1;
    entry.promptTokens += usage.promptTokens;
    entry.completionTokens += usage.completionTokens;
    entry.cachedTokens += usage.cachedTokens;
    entry.totalTokens += usage.totalTokens || usage.promptTokens + usage.completionTokens;
  }

  /** Estimated USD cost using configured per-million rates. */
  cost(config: FableConfig): number {
    const { input, output, cachedInput } = config.costRates;
    const uncachedPrompt = Math.max(0, this.totals.promptTokens - this.totals.cachedTokens);
    return (
      (uncachedPrompt / 1_000_000) * input +
      (this.totals.cachedTokens / 1_000_000) * cachedInput +
      (this.totals.completionTokens / 1_000_000) * output
    );
  }

  costLine(config: FableConfig): string {
    return `${formatMoney(this.cost(config))} est.`;
  }

  reset(): void {
    this.totals = {
      calls: 0,
      promptTokens: 0,
      completionTokens: 0,
      cachedTokens: 0,
      totalTokens: 0,
    };
    this.byModel = {};
  }

  summary(config: FableConfig): string {
    const t = this.totals;
    return [
      `Calls: ${t.calls}`,
      `Input tokens: ${t.promptTokens.toLocaleString()}${t.cachedTokens ? ` (${t.cachedTokens.toLocaleString()} cached)` : ''}`,
      `Output tokens: ${t.completionTokens.toLocaleString()}`,
      `Total tokens: ${t.totalTokens.toLocaleString()}`,
      `Estimated cost: ${formatMoney(this.cost(config))}`,
      `Rates: $${config.costRates.input}/M in · $${config.costRates.output}/M out · $${config.costRates.cachedInput}/M cached (configurable)`,
    ].join('\n');
  }
}

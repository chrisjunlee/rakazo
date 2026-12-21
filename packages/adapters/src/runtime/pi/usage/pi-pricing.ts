import type { Api, Model } from "@earendil-works/pi-ai";

type ModelCostRates = {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
};

const DEEPSEEK_OFF_PEAK_MULTIPLIER = 0.5;
export const VENICE_PRICING_VERSION = "venice-catalog-2026-12-21";

/**
 * DeepSeek charges peak rates Mon-Fri 01:00-04:00 and 06:00-10:00 UTC (excluding
 * Chinese statutory public holidays), and 50% off-peak rates at all other times.
 * Applies to both `deepseek-flash` and `deepseek-v4-pro`. Chinese public holidays
 * are treated as best-effort (never underestimating cost).
 */
export function isDeepSeekPeakUtc(at: Date): boolean {
  const day = at.getUTCDay();
  if (day === 0 || day === 6) return false;
  const hour = at.getUTCHours();
  return (hour >= 1 && hour < 4) || (hour >= 6 && hour < 10);
}

/**
 * Returns true if the provider or baseUrl targets Venice.ai.
 */
export function isVeniceEndpoint(provider: string, baseUrl?: string): boolean {
  if (provider.toLowerCase() === "venice") return true;
  if (!baseUrl) return false;
  try {
    const hostname = new URL(baseUrl).hostname.toLowerCase();
    return hostname === "api.venice.ai" || hostname.endsWith(".venice.ai");
  } catch {
    return false;
  }
}

/**
 * USD per 1M tokens, verified from live GET https://api.venice.ai/api/v1/models on 2026-12-21.
 */
const VENICE_MODEL_PRICING: Readonly<Record<string, ModelCostRates>> = {
  "deepseek-v4-1-flash": { input: 0.3, output: 1.2, cacheRead: 0.0075, cacheWrite: 0 },
  "deepseek-v4-1-flash-1017": { input: 0.22, output: 0.89, cacheRead: 0.006, cacheWrite: 0 },
  "deepseek-v4-1-flash-1214": { input: 0.15, output: 0.6, cacheRead: 0.0075, cacheWrite: 0 },
  "deepseek-v4-1-flash-uncensored": {
    input: 0.33,
    output: 1.32,
    cacheRead: 0.00825,
    cacheWrite: 0,
  },
  "deepseek-v4-1-flash-1017-uncensored": {
    input: 0.33,
    output: 1.32,
    cacheRead: 0.00825,
    cacheWrite: 0,
  },
  "deepseek-v4-1-flash-1017-ultrafast": { input: 1.5, output: 6, cacheRead: 0.03, cacheWrite: 0 },
  "e2ee-deepseek-v4-1-flash-1017": { input: 0.3, output: 1.2, cacheRead: 0.006, cacheWrite: 0 },
  "e2ee-deepseek-v4-1-flash-1017-abliterated": {
    input: 0.375,
    output: 1.5,
    cacheRead: 0.0075,
    cacheWrite: 0,
  },
  "deepseek-v4-flash": { input: 0.138, output: 0.275, cacheRead: 0.028, cacheWrite: 0 },
  "deepseek-v4-flash-0731": { input: 0.13, output: 0.26, cacheRead: 0.028, cacheWrite: 0 },
  "deepseek-v4-flash-0731-fast": { input: 0.35, output: 0.7, cacheRead: 0.0875, cacheWrite: 0 },
  "deepseek-v4-pro": { input: 1.65, output: 3.301, cacheRead: 0.33, cacheWrite: 0 },
  "deepseek-v4-pro-0813": { input: 1.65, output: 4.95, cacheRead: 0.165, cacheWrite: 0 },
  "deepseek-v3.2": { input: 0.26, output: 0.38, cacheRead: 0.13, cacheWrite: 0 },
  "venice-uncensored-1-2": { input: 0.2, output: 0.9, cacheRead: 0, cacheWrite: 0 },
  "venice-uncensored-role-play": { input: 0.5, output: 2, cacheRead: 0, cacheWrite: 0 },
  "glm-5-3-flash-uncensored": { input: 0.165, output: 0.55, cacheRead: 0.033, cacheWrite: 0 },
  "e2ee-gemma-4-26b-a4b-uncensored-p": { input: 0.19, output: 0.88, cacheRead: 0, cacheWrite: 0 },
};

/**
 * Resolves explicit Venice.ai model pricing rates when targeting a Venice endpoint.
 */
export function resolveVeniceModelPricing(
  modelId: string | undefined,
  provider: string,
  baseUrl?: string,
): ModelCostRates | undefined {
  if (!modelId || !isVeniceEndpoint(provider, baseUrl)) return undefined;
  const key = modelId.trim().toLowerCase();
  if (!key) return undefined;
  const rates = VENICE_MODEL_PRICING[key];
  return rates ? { ...rates } : undefined;
}

/**
 * Computes USD cost from token counts and per-1M-token rates.
 */
export function computeTokenCostUsd(
  cost: ModelCostRates,
  tokens: {
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens?: number | null;
    cacheWriteTokens?: number | null;
  },
): number {
  return (
    (tokens.inputTokens * cost.input +
      tokens.outputTokens * cost.output +
      (tokens.cacheReadTokens ?? 0) * cost.cacheRead +
      (tokens.cacheWriteTokens ?? 0) * cost.cacheWrite) /
    1_000_000
  );
}

function hasPositiveRate(cost: ModelCostRates | undefined): boolean {
  if (!cost) return false;
  return [cost.input, cost.output, cost.cacheRead, cost.cacheWrite].some((r) => r > 0);
}

function scaleCost(cost: Model<Api>["cost"], multiplier: number): Model<Api>["cost"] {
  return {
    ...cost,
    input: cost.input * multiplier,
    output: cost.output * multiplier,
    cacheRead: cost.cacheRead * multiplier,
    cacheWrite: cost.cacheWrite * multiplier,
    ...(cost.tiers
      ? {
          tiers: cost.tiers.map((tier) => ({
            ...tier,
            input: tier.input * multiplier,
            output: tier.output * multiplier,
            cacheRead: tier.cacheRead * multiplier,
            cacheWrite: tier.cacheWrite * multiplier,
          })),
        }
      : {}),
  };
}

type EffectiveModelPricing = {
  cost: Model<Api>["cost"];
  costSource: string;
  pricingVersion: string;
  recomputeFromTokens: boolean;
};

/**
 * Resolves effective model pricing rates, applying DeepSeek off-peak discounts
 * and Venice.ai pricing overrides where applicable.
 */
export function resolveEffectiveModelPricing(
  model: Pick<Model<Api>, "cost" | "provider"> & Partial<Pick<Model<Api>, "id" | "baseUrl">>,
  at: Date,
): EffectiveModelPricing {
  if (model.provider === "deepseek" && hasPositiveRate(model.cost)) {
    if (!isDeepSeekPeakUtc(at)) {
      return {
        cost: scaleCost(model.cost, DEEPSEEK_OFF_PEAK_MULTIPLIER),
        costSource: "pi-catalog-estimate",
        pricingVersion: "pi-ai-1.3.0+deepseek-off-peak",
        recomputeFromTokens: true,
      };
    }
    return {
      cost: model.cost,
      costSource: "pi-catalog-estimate",
      pricingVersion: "pi-ai-1.3.0",
      recomputeFromTokens: false,
    };
  }
  if (isVeniceEndpoint(model.provider, model.baseUrl)) {
    const veniceCost = resolveVeniceModelPricing(model.id, model.provider, model.baseUrl);
    if (veniceCost) {
      return {
        cost: veniceCost,
        costSource: "provider-pricing-override",
        pricingVersion: VENICE_PRICING_VERSION,
        recomputeFromTokens: true,
      };
    }
  }
  return {
    cost: model.cost,
    costSource: "pi-catalog-estimate",
    pricingVersion: "pi-ai-1.3.0",
    recomputeFromTokens: false,
  };
}

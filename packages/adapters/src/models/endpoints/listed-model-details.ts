import { ModelSettingsSchema, modelOutputLeavesInputRoom } from "@rakazo/contracts";
import * as z from "zod";

const modelName = z
  .string()
  .trim()
  .min(1)
  .max(256)
  .regex(/^[^\p{Cc}\p{Cf}\p{Cs}]+$/u);
export const ListedModelDetailsSchema = ModelSettingsSchema.safeExtend({
  displayName: modelName.optional(),
});
export type ListedModelDetails = z.infer<typeof ListedModelDetailsSchema>;

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function tokens(...values: unknown[]): number | undefined {
  return values.find(
    (value): value is number => typeof value === "number" && Number.isInteger(value) && value > 0,
  );
}

function bool(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

function supported(value: unknown): boolean | undefined {
  return bool(record(value)?.supported);
}

function listed(values: unknown, name: string): boolean | undefined {
  return Array.isArray(values) ? values.includes(name) : undefined;
}

/**
 * Reads the fields model lists commonly carry: LiteLLM's `/model/info` (`model_info`), the
 * capabilities and token limits of the Anthropic-style list, and the modalities and parameters of
 * the OpenRouter-style one. Limits out of range are left out, so the model falls back to its
 * defaults for them.
 */
export function listedModelDetails(
  entry: unknown,
  containsSecret?: (name: string) => boolean,
): ListedModelDetails {
  const model = record(entry);
  if (!model) return {};
  const info = record(model.model_info);
  const capabilities = record(model.capabilities);
  const details: ListedModelDetails = {
    contextWindow: tokens(
      info?.max_input_tokens,
      info?.context_length,
      info?.context_window,
      model.max_input_tokens,
      model.context_length,
      model.context_window,
    ),
    // LiteLLM often sets `model_info.max_tokens` to the total context window while putting the
    // actual completion limit in `model_info.max_output_tokens`, so prefer `max_output_tokens`.
    maxTokens: info
      ? tokens(
          info.max_output_tokens,
          info.max_tokens,
          model.max_output_tokens,
          model.max_tokens,
          record(model.top_provider)?.max_completion_tokens,
        )
      : tokens(
          model.max_tokens,
          model.max_output_tokens,
          record(model.top_provider)?.max_completion_tokens,
        ),
    images:
      bool(info?.supports_vision) ??
      bool(model.supports_vision) ??
      supported(capabilities?.image_input) ??
      listed(record(model.architecture)?.input_modalities, "image"),
    reasoning:
      bool(info?.supports_reasoning) ??
      bool(model.supports_reasoning) ??
      supported(capabilities?.thinking) ??
      listed(model.supported_parameters, "reasoning"),
  };
  // An output limit that leaves no room for input says nothing reliable; the window still does.
  if (!modelOutputLeavesInputRoom(details.maxTokens, details.contextWindow))
    details.maxTokens = undefined;
  const parsed = ModelSettingsSchema.safeParse(details);
  const displayName = [model.display_name, info?.display_name, model.name]
    .map((value) => modelName.safeParse(value).data)
    .find((name) => name && !containsSecret?.(name));
  return listedDetails({
    ...(parsed.success ? parsed.data : { images: details.images, reasoning: details.reasoning }),
    displayName,
  });
}

/** Token prices in USD per 1M tokens, matching pi-ai's `Model["cost"]`. */
export type ListedModelPricing = {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
};

function usdPerMillion(value: unknown): number | undefined {
  const bucket = record(value);
  const usd = record(bucket?.price)?.USD;
  const units = bucket?.units;
  if (
    typeof usd !== "number" ||
    !Number.isFinite(usd) ||
    usd < 0 ||
    typeof units !== "number" ||
    !Number.isFinite(units) ||
    units <= 0
  )
    return undefined;
  return perTokenToPerMillion(usd / units);
}

function perTokenToPerMillion(value: unknown): number | undefined {
  const num = typeof value === "string" && value.trim() ? Number(value) : value;
  if (typeof num !== "number" || num < 0) return undefined;
  const price = num * 1_000_000;
  return Number.isFinite(price) ? price : undefined;
}

/**
 * Reads per-1M-token USD pricing from standard `/v1/models` entries:
 * - Concentrate-style `providers.<slug>.pricing[].tokens.{input,output,cache}`
 * - OpenRouter-style `pricing.{prompt,completion,input_cache_read,input_cache_write}`
 */
export function listedModelPricing(
  entry: unknown,
  preferredProvider?: string,
): ListedModelPricing | undefined {
  const model = record(entry);
  if (!model) return undefined;
  const providers = record(model.providers);
  if (providers) {
    const candidates =
      preferredProvider && preferredProvider in providers
        ? [providers[preferredProvider]]
        : Object.values(providers);
    for (const provider of candidates) {
      const tiers = Array.isArray(record(provider)?.pricing)
        ? (record(provider)!.pricing as unknown[])
        : [];
      const tier = record(tiers.find((item) => !record(item)?.condition) ?? tiers[0]);
      const tokens = record(tier?.tokens);
      const input = usdPerMillion(tokens?.input);
      const output = usdPerMillion(tokens?.output);
      if (input !== undefined && input > 0 && output !== undefined) {
        const cache = record(tokens?.cache);
        const write = record(cache?.write);
        return {
          input,
          output,
          cacheRead: usdPerMillion(cache?.read) ?? 0,
          cacheWrite:
            usdPerMillion(write?.ephemeral_5m_input_tokens) ??
            usdPerMillion(write?.ephemeral_1h_input_tokens) ??
            usdPerMillion(cache?.write) ??
            0,
        };
      }
    }
  }
  const pricing = record(model.pricing);
  if (pricing) {
    const input = perTokenToPerMillion(pricing.prompt);
    const output = perTokenToPerMillion(pricing.completion);
    if (input !== undefined && input > 0 && output !== undefined) {
      return {
        input,
        output,
        cacheRead: perTokenToPerMillion(pricing.input_cache_read) ?? 0,
        cacheWrite: perTokenToPerMillion(pricing.input_cache_write) ?? 0,
      };
    }
  }
  return undefined;
}

/** The fields a model list can describe, without the ones it left out. */
export function listedDetails({
  displayName,
  contextWindow,
  maxTokens,
  images,
  reasoning,
}: ListedModelDetails): ListedModelDetails {
  return Object.fromEntries(
    Object.entries({ displayName, contextWindow, maxTokens, images, reasoning }).filter(
      ([, value]) => value !== undefined,
    ),
  );
}

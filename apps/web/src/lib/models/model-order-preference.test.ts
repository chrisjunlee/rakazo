// @vitest-environment jsdom

import type { ModelCredential } from "@rakazo/contracts";
import { connectedModelChoices } from "@rakazo/core";
import { beforeEach, describe, expect, it } from "vitest";
import {
  applyModelOrder,
  connectionModelKeyResolver,
  MODEL_ORDER_STORAGE_KEY,
  modelOrderPreference,
  parseModelOrder,
  reorderModelKeys,
  serializeModelOrder,
} from "./model-order-preference";

describe("model-order-preference", () => {
  beforeEach(() => {
    localStorage.clear();
    modelOrderPreference.set([]);
  });

  describe("parseModelOrder / serializeModelOrder", () => {
    it("returns an empty list for missing, blank, or malformed input", () => {
      expect(parseModelOrder(null)).toEqual([]);
      expect(parseModelOrder(undefined)).toEqual([]);
      expect(parseModelOrder("")).toEqual([]);
      expect(parseModelOrder("{bad json")).toEqual([]);
      expect(parseModelOrder('{"a":1}')).toEqual([]);
    });

    it("filters non-string or empty entries and deduplicates preserving first occurrence", () => {
      expect(parseModelOrder(JSON.stringify(["a", "", 42, null, "b", "a", "c"]))).toEqual([
        "a",
        "b",
        "c",
      ]);
      expect(serializeModelOrder(["a", "", "b", "a"])).toBe(JSON.stringify(["a", "b"]));
    });

    it("removes the storage key when empty", () => {
      expect(serializeModelOrder([])).toBeNull();
      modelOrderPreference.set(["openai::gpt-5"]);
      expect(localStorage.getItem(MODEL_ORDER_STORAGE_KEY)).toBe(JSON.stringify(["openai::gpt-5"]));
      modelOrderPreference.set([]);
      expect(localStorage.getItem(MODEL_ORDER_STORAGE_KEY)).toBeNull();
    });
  });

  describe("applyModelOrder", () => {
    const item = (key: string) => ({ key });

    it("keeps default order when saved order is empty", () => {
      expect(applyModelOrder([item("a"), item("b"), item("c")], [])).toEqual([
        item("a"),
        item("b"),
        item("c"),
      ]);
    });

    it("places saved models first in custom order and appends unseen models in default order", () => {
      const items = [item("a"), item("b"), item("c"), item("d")];
      expect(applyModelOrder(items, ["c", "a"])).toEqual([
        item("c"),
        item("a"),
        item("b"),
        item("d"),
      ]);
    });

    it("ignores removed or disconnected keys in the saved order", () => {
      const items = [item("a"), item("b"), item("c")];
      expect(applyModelOrder(items, ["gone-1", "c", "gone-2", "b"])).toEqual([
        item("c"),
        item("b"),
        item("a"),
      ]);
    });
  });

  describe("reorderModelKeys", () => {
    it("creates an initial saved order when none existed", () => {
      expect(reorderModelKeys(["a", "b", "c"], [], "c", "a", "before")).toEqual(["c", "a", "b"]);
      expect(reorderModelKeys(["a", "b", "c"], [], "a", "c", "after")).toEqual(["b", "c", "a"]);
    });

    it("ignores no-op or unknown keys", () => {
      const saved = ["b", "a"];
      expect(reorderModelKeys(["a", "b", "c"], saved, "a", "a", "before")).toEqual(["b", "a"]);
      expect(reorderModelKeys(["a", "b", "c"], saved, "missing", "a", "before")).toEqual([
        "b",
        "a",
      ]);
      expect(reorderModelKeys(["a", "b", "c"], saved, "a", "missing", "after")).toEqual(["b", "a"]);
    });

    it("preserves other providers, removed keys, and collapsed older versions", () => {
      const saved = ["a1", "removed", "b1", "a-old", "a2", "b2"];
      const visibleA = ["a1", "a2", "a3"];
      const next = reorderModelKeys(visibleA, saved, "a3", "a2", "before");

      expect(next).toEqual(["a1", "removed", "b1", "a-old", "a3", "b2", "a2"]);
      expect(
        applyModelOrder([{ key: "a1" }, { key: "a2" }, { key: "a3" }], next).map((x) => x.key),
      ).toEqual(["a1", "a3", "a2"]);
      expect(applyModelOrder([{ key: "b1" }, { key: "b2" }], next).map((x) => x.key)).toEqual([
        "b1",
        "b2",
      ]);
      expect(next).toContain("removed");
      expect(next).toContain("a-old");
    });

    it("reorders cleanly when dragging a saved model before an unseen model", () => {
      const saved = ["removed", "b1", "a2", "b2"];
      const next = reorderModelKeys(["a1", "a2", "a3"], saved, "a2", "a1", "before");
      expect(
        applyModelOrder([{ key: "a1" }, { key: "a2" }, { key: "a3" }], next).map((x) => x.key),
      ).toEqual(["a2", "a1", "a3"]);
      expect(applyModelOrder([{ key: "b1" }, { key: "b2" }], next).map((x) => x.key)).toEqual([
        "b1",
        "b2",
      ]);
    });
  });

  describe("connectionModelKeyResolver", () => {
    const compat = (
      id: string,
      label: string,
      enabledModelIds: string[],
      extra?: Partial<ModelCredential>,
    ): ModelCredential => ({
      id,
      provider: "openai-compatible",
      label,
      hasKey: true,
      isDefault: false,
      enabledModelIds,
      ...extra,
    });

    it("omits @credentialId for single-connection models and matches connectedModelChoices", () => {
      const litellm = compat("cred-1", "LiteLLM", ["alpha", "beta"]);
      const resolve = connectionModelKeyResolver({
        provider: "openai-compatible",
        credential: litellm,
        credentials: [litellm],
        catalog: [],
      });
      const pickerKeys = connectedModelChoices([litellm], [], { byConnection: true }).map(
        (c) => c.key,
      );
      expect(["alpha", "beta"].map(resolve)).toEqual(pickerKeys);
      expect(resolve("alpha")).toBe("openai-compatible::alpha");
    });

    it("matches ChatModelPicker disambiguation across multiple OpenAI-compatible servers", () => {
      const litellm = compat("cred-a", "LiteLLM", ["shared", "only-a"], {
        isDefault: true,
        preferenceRank: 0,
      });
      const ollama = compat("cred-b", "Ollama", ["shared", "only-b"], {
        preferenceRank: 1,
      });
      const creds = [litellm, ollama];
      const choices = connectedModelChoices(creds, [], { byConnection: true });
      const keyFor = (cred: ModelCredential, modelId: string) =>
        connectionModelKeyResolver({
          provider: cred.provider,
          credential: cred,
          credentials: creds,
          catalog: [],
        })(modelId);

      expect(keyFor(litellm, "shared")).toBe(
        choices.find((c) => c.credentialId === "cred-a" && c.modelId === "shared")?.key,
      );
      expect(keyFor(ollama, "shared")).toBe(
        choices.find((c) => c.credentialId === "cred-b" && c.modelId === "shared")?.key,
      );
      expect(keyFor(litellm, "only-a")).toBe("openai-compatible::only-a");
      expect(keyFor(ollama, "only-b")).toBe("openai-compatible::only-b");
      // Probed/unsaved models on ollama: shared with litellm pins @cred-b; unique omits it.
      expect(keyFor(ollama, "only-a")).toBe("openai-compatible@cred-b::only-a");
      expect(keyFor(ollama, "brand-new")).toBe("openai-compatible::brand-new");
    });

    it("pins @credentialId for multiple connections of a catalog provider", () => {
      const first: ModelCredential = {
        id: "cred-1",
        provider: "anthropic",
        label: "Work",
        hasKey: true,
        isDefault: true,
      };
      const second: ModelCredential = {
        id: "cred-2",
        provider: "anthropic",
        label: "Personal",
        hasKey: true,
        isDefault: false,
      };
      const catalog = [
        {
          provider: "anthropic",
          providerName: "Anthropic",
          id: "claude-sonnet-4",
          label: "Claude Sonnet 4",
          billing: "API key",
          auth: "api-key" as const,
          authHint: "API key",
        },
      ];
      const creds = [first, second];
      const choices = connectedModelChoices(creds, catalog, { byConnection: true });
      const resolveFirst = connectionModelKeyResolver({
        provider: "anthropic",
        credential: first,
        credentials: creds,
        catalog,
      });
      const resolveSecond = connectionModelKeyResolver({
        provider: "anthropic",
        credential: second,
        credentials: creds,
        catalog,
      });
      expect(resolveFirst("claude-sonnet-4")).toBe(
        choices.find((c) => c.credentialId === "cred-1")?.key,
      );
      expect(resolveSecond("claude-sonnet-4")).toBe(
        choices.find((c) => c.credentialId === "cred-2")?.key,
      );
    });

    it("omits @credentialId when credential is unsaved", () => {
      const resolve = connectionModelKeyResolver({
        provider: "openai-compatible",
        credential: undefined,
        credentials: [],
        catalog: [],
      });
      expect(resolve("qwen-apex")).toBe("openai-compatible::qwen-apex");
    });
  });
});

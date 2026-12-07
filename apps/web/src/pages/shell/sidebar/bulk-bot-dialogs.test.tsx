// @vitest-environment jsdom

import type { ReactNode } from "react";
import { act, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("@lingui/react/macro", () => ({
  Trans: ({ children }: { children: ReactNode }) => <>{children}</>,
  useLingui: () => ({
    t: (parts: TemplateStringsArray, ...vals: unknown[]) =>
      parts.reduce((acc, part, idx) => acc + part + (vals[idx] ?? ""), ""),
  }),
}));

vi.mock("@lingui/core/macro", () => ({
  t: (parts: TemplateStringsArray, ...vals: unknown[]) =>
    parts.reduce((acc, part, idx) => acc + part + (vals[idx] ?? ""), ""),
  plural: (count: number, forms: { one?: string; other: string }) =>
    (count === 1 && forms.one ? forms.one : forms.other).replace("#", String(count)),
}));

vi.mock("@tanstack/react-query", () => ({
  useQuery: (opts: { queryKey?: unknown[] }) => {
    const key = JSON.stringify(opts?.queryKey ?? []);
    if (key.includes("credentials")) {
      return {
        data: [
          {
            id: "cred-1",
            provider: "anthropic",
            label: "Anthropic",
            source: "api_key",
            models: ["claude-sonnet-4-5", "claude-opus-4-5"],
          },
        ],
      };
    }
    if (key.includes("models")) {
      return {
        data: [
          {
            provider: "anthropic",
            id: "claude-sonnet-4-5",
            label: "Anthropic: Claude Sonnet 4.5",
            thinkingLevels: ["low", "medium", "high"],
            defaultThinkingLevel: "medium",
          },
          {
            provider: "anthropic",
            id: "claude-opus-4-5",
            label: "Anthropic: Claude Opus 4.5",
            thinkingLevels: ["low", "medium", "high"],
            defaultThinkingLevel: "medium",
          },
        ],
      };
    }
    if (key.includes("me")) {
      return {
        data: {
          defaultProvider: "anthropic",
          defaultModel: "claude-sonnet-4-5",
          defaultCredentialId: "cred-1",
        },
      };
    }
    return { data: undefined };
  },
}));

vi.mock("../../../lib/query/query", () => ({
  useSpaceQueries: () => ({
    models: {
      credentials: { queryOptions: () => ({ queryKey: ["credentials"] }) },
      list: { queryOptions: () => ({ queryKey: ["models"] }) },
    },
    me: { queryOptions: () => ({ queryKey: ["me"] }) },
  }),
}));

vi.mock("@rakazo/ui-web", () => ({
  Button: ({
    children,
    variant: _v,
    size: _s,
    ...props
  }: React.ComponentProps<"button"> & { variant?: string; size?: string }) => (
    <button type="button" {...props}>
      {children}
    </button>
  ),
  Dialog: ({ children, open }: { children: ReactNode; open?: boolean }) =>
    open ? <div>{children}</div> : null,
  DialogContent: ({ children, ...props }: React.ComponentProps<"div">) => (
    <div {...props}>{children}</div>
  ),
  DialogDescription: ({ children }: { children: ReactNode }) => <p>{children}</p>,
  DialogFooter: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DialogHeader: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DialogTitle: ({ children }: { children: ReactNode }) => <h2>{children}</h2>,
  ListSearchInput: ({
    query,
    setQuery,
    label,
    placeholder,
  }: {
    query: string;
    setQuery: (val: string) => void;
    label: string;
    placeholder: string;
  }) => (
    <input
      aria-label={label}
      placeholder={placeholder}
      value={query}
      onChange={(e) => setQuery(e.target.value)}
    />
  ),
  Progress: ({ value }: { value?: number }) => <progress value={value} max={100} />,
  Textarea: (props: React.ComponentProps<"textarea">) => <textarea {...props} />,
  Toggle: ({
    children,
    pressed,
    onPressedChange,
    variant: _v,
    ...props
  }: React.ComponentProps<"button"> & {
    pressed?: boolean;
    variant?: string;
    onPressedChange?: (pressed: boolean) => void;
  }) => (
    <button
      type="button"
      aria-pressed={pressed}
      onClick={() => onPressedChange?.(!pressed)}
      {...props}
    >
      {children}
    </button>
  ),
  Tooltip: ({ children }: { children: ReactNode }) => <>{children}</>,
  TooltipContent: ({ children }: { children: ReactNode }) => <span>{children}</span>,
  TooltipTrigger: ({ render }: { render: ReactNode }) => <>{render}</>,
  toast: {
    success: mocks.toastSuccess,
    error: mocks.toastError,
  },
}));

import { BulkChangeModelDialog } from "./bulk/bulk-change-model-dialog";
import { BulkConfirmDialog } from "./bulk/bulk-confirm-dialog";
import { BulkSendPromptDialog } from "./bulk/bulk-send-prompt-dialog";
import type { BulkBotTarget } from "./bulk-bot-actions";

function makeBots(count: number): BulkBotTarget[] {
  return Array.from({ length: count }, (_, idx) => ({
    id: `bot-${idx + 1}`,
    spaceId: "space-1",
    name: `Bot ${idx + 1}`,
    pinned: false,
    sectionId: null,
    unread: false,
    status: "idle",
    modelProvider: "anthropic",
    modelId: "claude-sonnet-4-5",
    computerAsleep: false,
  }));
}

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("BulkSendPromptDialog", () => {
  it("requires confirmation for 5+ bots and supports retrying only failed bots", async () => {
    const send = vi.fn(async (input: { botId: string }) => {
      if (input.botId === "bot-3" && send.mock.calls.length <= 5) {
        throw new Error("timeout");
      }
      return { runId: `run-${input.botId}` };
    });
    const onClose = vi.fn();
    const rpc = { threads: { send } } as unknown as Parameters<
      typeof BulkSendPromptDialog
    >[0]["rpc"];

    act(() => {
      root.render(<BulkSendPromptDialog bots={makeBots(5)} rpc={rpc} onClose={onClose} />);
    });

    const input = container.querySelector(
      '[data-testid="bulk-send-prompt-input"]',
    ) as HTMLTextAreaElement;
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(
        window.HTMLTextAreaElement.prototype,
        "value",
      )?.set;
      setter?.call(input, "Check status now");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });

    const submit = container.querySelector(
      '[data-testid="bulk-send-prompt-submit"]',
    ) as HTMLButtonElement;
    act(() => {
      submit.click();
    });

    // Must enter confirmation step before sending to 5 bots.
    expect(send).not.toHaveBeenCalled();
    const confirmStep = container.querySelector('[data-testid="bulk-send-confirm-step"]');
    expect(confirmStep?.textContent).toContain("5 selected bots");

    const confirmBtn = container.querySelector(
      '[data-testid="bulk-send-confirm-button"]',
    ) as HTMLButtonElement;
    await act(async () => {
      confirmBtn.click();
    });

    expect(send).toHaveBeenCalledTimes(5);
    expect(onClose).not.toHaveBeenCalled();
    const failureNotice = container.querySelector('[data-testid="bulk-failure-notice"]');
    expect(failureNotice?.textContent).toContain("Bot 3");
    expect(failureNotice?.textContent).toContain("timeout");

    // Retry failed sends only to bot-3 and closes on success.
    const retryBtn = container.querySelector(
      '[data-testid="bulk-retry-failed"]',
    ) as HTMLButtonElement;
    await act(async () => {
      retryBtn.click();
    });
    expect(send).toHaveBeenCalledTimes(6);
    expect(send.mock.calls[5]?.[0].botId).toBe("bot-3");
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("records a voice prompt and appends the transcribed text into the prompt box", async () => {
    const { dictation } = await import("../../../lib/calls/dictation");
    let capturedOnFinal: ((text: string) => void) | undefined;
    let notify:
      | ((snap: { status: "idle" | "listening" | "transcribing"; transcript: string }) => void)
      | undefined;
    vi.spyOn(dictation, "subscribe").mockImplementation((fn) => {
      notify = fn;
      fn({ status: "idle", transcript: "" });
      return () => {};
    });
    vi.spyOn(dictation, "listen").mockImplementation(async (opts) => {
      capturedOnFinal = opts.onFinal;
      notify?.({ status: "listening", transcript: "check" });
    });
    vi.spyOn(dictation, "submitHold").mockImplementation(() => {
      notify?.({ status: "idle", transcript: "" });
      capturedOnFinal?.("Check all bots status now");
    });

    const rpc = { threads: { send: vi.fn() } } as unknown as Parameters<
      typeof BulkSendPromptDialog
    >[0]["rpc"];
    act(() => {
      root.render(<BulkSendPromptDialog bots={makeBots(2)} rpc={rpc} onClose={vi.fn()} />);
    });

    const micBtn = container.querySelector('[data-testid="bulk-voice-mic"]') as HTMLButtonElement;
    expect(micBtn).not.toBeNull();
    await act(async () => {
      micBtn.click();
    });

    expect(container.querySelector('[data-testid="bulk-voice-strip"]')?.textContent).toContain(
      "check",
    );

    const stopBtn = container.querySelector('[data-testid="bulk-voice-stop"]') as HTMLButtonElement;
    act(() => {
      stopBtn.click();
    });

    const textarea = container.querySelector(
      '[data-testid="bulk-send-prompt-input"]',
    ) as HTMLTextAreaElement;
    expect(textarea.value).toBe("Check all bots status now");
  });

  it("sends voice stop-and-send prompt only once under StrictMode", async () => {
    const { dictation } = await import("../../../lib/calls/dictation");
    let capturedOnFinal: ((text: string) => void) | undefined;
    let notify:
      | ((snap: { status: "idle" | "listening" | "transcribing"; transcript: string }) => void)
      | undefined;
    vi.spyOn(dictation, "subscribe").mockImplementation((fn) => {
      notify = fn;
      fn({ status: "idle", transcript: "" });
      return () => {};
    });
    vi.spyOn(dictation, "listen").mockImplementation(async (opts) => {
      capturedOnFinal = opts.onFinal;
      notify?.({ status: "listening", transcript: "deploy now" });
    });
    vi.spyOn(dictation, "submitHold").mockImplementation(() => {
      notify?.({ status: "idle", transcript: "" });
      capturedOnFinal?.("Deploy now");
    });

    const send = vi.fn(async () => ({}));
    const onClose = vi.fn();
    const rpc = { threads: { send } } as unknown as Parameters<
      typeof BulkSendPromptDialog
    >[0]["rpc"];
    act(() => {
      root.render(
        <StrictMode>
          <BulkSendPromptDialog bots={makeBots(2)} rpc={rpc} onClose={onClose} />
        </StrictMode>,
      );
    });

    const micBtn = container.querySelector('[data-testid="bulk-voice-mic"]') as HTMLButtonElement;
    await act(async () => {
      micBtn.click();
    });
    const sendVoiceBtn = container.querySelector(
      '[data-testid="bulk-voice-send"]',
    ) as HTMLButtonElement;
    await act(async () => {
      sendVoiceBtn.click();
    });

    expect(send).toHaveBeenCalledTimes(2);
    expect(onClose).toHaveBeenCalledOnce();
  });
});

describe("BulkChangeModelDialog", () => {
  it("renders inline model choices and applies effort-only updates", async () => {
    const update = vi.fn(async () => ({}));
    const onCompleted = vi.fn(async () => undefined);
    const onClose = vi.fn();
    const rpc = { bots: { update } } as unknown as Parameters<
      typeof BulkChangeModelDialog
    >[0]["rpc"];

    act(() => {
      root.render(
        <BulkChangeModelDialog
          bots={makeBots(3)}
          rpc={rpc}
          onClose={onClose}
          onCompleted={onCompleted}
        />,
      );
    });

    const modelList = container.querySelector('[data-testid="bulk-model-list"]');
    expect(modelList).not.toBeNull();
    expect(
      modelList?.querySelector('[data-testid="bulk-model-option-anthropic::claude-sonnet-4-5"]'),
    ).not.toBeNull();

    const effortModeBtn = [...container.querySelectorAll("button")].find((btn) =>
      btn.textContent?.includes("Effort only"),
    );
    act(() => {
      effortModeBtn?.click();
    });

    const highEffortBtn = container.querySelector(
      '[data-testid="bulk-effort-option-high"]',
    ) as HTMLButtonElement;
    act(() => {
      highEffortBtn.click();
    });

    const applyBtn = container.querySelector(
      '[data-testid="bulk-change-model-submit"]',
    ) as HTMLButtonElement;
    await act(async () => {
      applyBtn.click();
    });

    expect(update).toHaveBeenCalledTimes(3);
    expect(update).toHaveBeenCalledWith(
      { botId: "bot-1", thinkingLevel: "high" },
      { context: { spaceId: "space-1" } },
    );
    expect(onCompleted).toHaveBeenCalledOnce();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("applies selected model and effort from the inline picker", async () => {
    const update = vi.fn(async () => ({}));
    const onCompleted = vi.fn(async () => undefined);
    const onClose = vi.fn();
    const rpc = { bots: { update } } as unknown as Parameters<
      typeof BulkChangeModelDialog
    >[0]["rpc"];

    act(() => {
      root.render(
        <BulkChangeModelDialog
          bots={makeBots(2)}
          rpc={rpc}
          onClose={onClose}
          onCompleted={onCompleted}
        />,
      );
    });

    const modelOption = container.querySelector(
      '[data-testid="bulk-model-option-anthropic::claude-opus-4-5"]',
    ) as HTMLButtonElement;
    act(() => {
      modelOption.click();
    });

    const lowEffortBtn = container.querySelector(
      '[data-testid="bulk-effort-option-low"]',
    ) as HTMLButtonElement;
    act(() => {
      lowEffortBtn.click();
    });

    const applyBtn = container.querySelector(
      '[data-testid="bulk-change-model-submit"]',
    ) as HTMLButtonElement;
    await act(async () => {
      applyBtn.click();
    });

    expect(update).toHaveBeenCalledTimes(2);
    expect(update).toHaveBeenCalledWith(
      {
        botId: "bot-1",
        modelCredentialId: null,
        modelProvider: "anthropic",
        modelId: "claude-opus-4-5",
        thinkingLevel: "low",
      },
      { context: { spaceId: "space-1" } },
    );
    expect(onCompleted).toHaveBeenCalledOnce();
    expect(onClose).toHaveBeenCalledOnce();
  });
});

describe("BulkConfirmDialog", () => {
  it("archives and deletes selected bots with bounded runner", async () => {
    const archive = vi.fn(async () => ({}));
    const remove = vi.fn(async () => ({}));
    const onCompleted = vi.fn(async () => undefined);
    const onClose = vi.fn();
    const rpc = { bots: { archive, remove } } as unknown as Parameters<
      typeof BulkConfirmDialog
    >[0]["rpc"];

    act(() => {
      root.render(
        <BulkConfirmDialog
          kind="archive"
          bots={makeBots(2)}
          rpc={rpc}
          onClose={onClose}
          onCompleted={onCompleted}
        />,
      );
    });

    const archiveConfirm = container.querySelector(
      '[data-testid="bulk-archive-confirm"]',
    ) as HTMLButtonElement;
    await act(async () => {
      archiveConfirm.click();
    });
    expect(archive).toHaveBeenCalledTimes(2);
    expect(onCompleted).toHaveBeenCalledWith({ includeArchived: true, clearSelection: true });
    expect(onClose).toHaveBeenCalledOnce();

    onClose.mockClear();
    onCompleted.mockClear();
    act(() => {
      root.render(
        <BulkConfirmDialog
          kind="delete"
          bots={makeBots(2)}
          rpc={rpc}
          onClose={onClose}
          onCompleted={onCompleted}
        />,
      );
    });

    const deleteConfirm = container.querySelector(
      '[data-testid="bulk-delete-confirm"]',
    ) as HTMLButtonElement;
    await act(async () => {
      deleteConfirm.click();
    });
    expect(remove).toHaveBeenCalledTimes(2);
    expect(remove).toHaveBeenCalledWith(
      { botId: "bot-1", deleteMemories: false },
      { context: { spaceId: "space-1" } },
    );
    expect(onCompleted).toHaveBeenCalledWith({ includeArchived: false, clearSelection: true });
    expect(onClose).toHaveBeenCalledOnce();
  });
});

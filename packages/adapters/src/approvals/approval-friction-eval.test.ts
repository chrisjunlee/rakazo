import { ALLOW_ANY_SITE_ANSWER, ANY_SITE_RULE_VALUE } from "@rakazo/contracts";
import type { ActionApprovalRule } from "@rakazo/core";
import {
  outboundSiteGate,
  planActionGate,
  resolveActionApprovalDetail,
  standingApprovalSite,
} from "@rakazo/core";
import { describe, expect, it, vi } from "vitest";
import { createRunTrustLoaders } from "../runs/assembly/run-trust.js";
import { buildApprovalAskBlock } from "./approval-ask.js";
import { autoReviewTimeoutMs, LlmAutoReviewProvider } from "./auto-review.js";

/**
 * Approval-friction regression & eval suite.
 *
 * Captures the exact failure modes that caused repeated unnecessary approval prompts
 * across bots (Food00, Food01, Bot Doctor, Kikisake-shi, Qwen-M4/M5):
 *   1. `tool: browser_navigate -> always_allow` ignored by `outboundSiteGate`.
 *   2. Wildcard `*` ("Always allow every site") excluding `browser_navigate`.
 *   3. `MAX_ARGS_CHARS = 8_000` auto-rejecting normal Sheets/Drive/GraphQL payloads.
 *   4. `DEFAULT_TIMEOUT_MS = 10_000` prematurely aborting reasoning approval models.
 *   5. Same-owner `bot_message` delegation feeding empty `userTask` to Auto Review.
 *   6. Never ask mode running all benign actions autonomously while enforcing blocks.
 */
describe("approval-friction eval suite", () => {
  const allowNavigateTool: ActionApprovalRule = {
    effect: "always_allow",
    matchKind: "tool",
    matchValue: "browser_navigate",
  };
  const allowAnySite: ActionApprovalRule = {
    effect: "always_allow",
    matchKind: "site",
    matchValue: ANY_SITE_RULE_VALUE,
  };
  const denyEvilSite: ActionApprovalRule = {
    effect: "deny",
    matchKind: "site",
    matchValue: "evil.example",
  };

  it("zero-prompt eval: Food00 navigating repeated Google Maps URLs with browser_navigate always_allow", () => {
    const urls = [
      "https://www.google.com/maps?cid=5202954662216614486&hl=en",
      "https://www.google.com/maps/search/Krapow+BGC",
      "https://www.google.com/maps?cid=10657014419008948037&hl=en",
      "https://plateful.ph/restaurants/niu-sm-aura-premier-bgc",
    ];
    for (const url of urls) {
      const site = new URL(url).hostname.replace(/^www\./, "");
      const siteGate = outboundSiteGate({
        site,
        trusted: false,
        rules: [allowNavigateTool],
        toolName: "browser_navigate",
      });
      expect(siteGate).toBe("allow");
      const resolved = resolveActionApprovalDetail({
        toolName: "browser_navigate",
        site,
        rules: [allowNavigateTool],
      });
      const plan = planActionGate({
        resolved,
        mode: "auto",
        consequential: false,
        checkerConfigured: true,
        newDestination: siteGate === "new",
      });
      expect(plan).toBe("allow");
    }
  });

  it("wildcard '*' site rule covers browser_navigate and web_fetch, still gates paid_request, and respects site deny", () => {
    expect(
      outboundSiteGate({
        site: "google.com",
        trusted: false,
        rules: [allowAnySite],
        toolName: "browser_navigate",
      }),
    ).toBe("allow");
    expect(
      outboundSiteGate({
        site: "google.com",
        trusted: false,
        rules: [allowAnySite],
        toolName: "web_fetch",
      }),
    ).toBe("allow");
    expect(
      outboundSiteGate({
        site: "shop.example",
        trusted: false,
        rules: [allowAnySite],
        toolName: "paid_request",
      }),
    ).toBe("new");

    // Explicit site block still wins over tool/wildcard allow.
    const resolved = resolveActionApprovalDetail({
      toolName: "browser_navigate",
      site: "evil.example",
      rules: [allowNavigateTool, allowAnySite, denyEvilSite],
    });
    expect(resolved.decision).toBe("deny");
    expect(
      planActionGate({
        resolved,
        mode: "auto",
        consequential: false,
        checkerConfigured: true,
        newDestination: false,
      }),
    ).toBe("deny");

    // Approval card for browser_navigate offers "Always allow every site" and persists '*'.
    const block = buildApprovalAskBlock(
      "eff-1",
      "browser_navigate",
      { url: "https://www.google.com/maps?cid=123" },
      [],
      {},
    );
    expect(block.kind).toBe("ask");
    expect(block.kind === "ask" ? block.anySite : undefined).toBe(true);
    expect(
      standingApprovalSite(
        { kind: "browser_navigate", request: { url: "https://www.google.com/maps?cid=123" } },
        ALLOW_ANY_SITE_ANSWER,
      ),
    ).toBe(ANY_SITE_RULE_VALUE);
  });

  it("Auto Review reviews normal 12KB-25KB Sheets/GraphQL payloads instead of auto-asking 'Too long to review.'", async () => {
    const run = vi.fn(() =>
      (async function* () {
        yield {
          type: "done",
          text: '{"decision":"pass","reason":"Sheets update matches task"}',
        } as never;
      })(),
    );
    const provider = new LlmAutoReviewProvider({
      runtime: { describe: () => ({ capabilities: { scripted: false } }), run } as never,
      checker: { provider: "openai-compatible", model: "deepseek-direct-flash" },
      runId: "eval-run-1",
      spaceId: "space-1",
      userId: "user-1",
      botId: "bot-1",
      threadId: "thread-1",
    });

    const rows = Array.from({ length: 120 }, (_, i) => [
      `Restaurant ${i}`,
      "Makati",
      "4.6",
      "Verified open and cross-checked against review index",
    ]);
    const payload = {
      tools: [
        {
          tool_slug: "GOOGLESHEETS_VALUES_UPDATE",
          arguments: { spreadsheet_id: "sheet-1", range: "Top30!A1:D120", values: rows },
        },
      ],
    };
    const serializedLen = JSON.stringify(payload).length;
    expect(serializedLen).toBeGreaterThan(8_000);
    expect(serializedLen).toBeLessThan(32_000);

    const result = await provider.review(
      {
        toolName: "COMPOSIO_MULTI_EXECUTE_TOOL",
        connectorKind: "composio",
        args: payload,
        userTask: "Update my restaurant tracker sheet with the top 120 places.",
        botDescription: "Food00",
        matchingRules: [],
      },
      {
        operationId: "auto-review:eval",
        traceId: "auto-review:eval",
        spaceId: "space-1",
        userId: "user-1",
        signal: new AbortController().signal,
      },
    );
    expect(result.decision).toBe("pass");
    expect(run).toHaveBeenCalledOnce();
  });

  it("Auto Review timeout defaults to 25s (not 10s) and honors up to 60s override", () => {
    expect(autoReviewTimeoutMs({})).toBe(25_000);
    expect(autoReviewTimeoutMs({ RAKAZO_AUTO_REVIEW_TIMEOUT_MS: "45000" })).toBe(45_000);
  });

  it("same-owner bot_message delegation recovers owner words for Auto Review instead of empty userTask", async () => {
    const runs = new Map([
      [
        "run-top",
        {
          threadId: "thread-top",
          trigger: "user",
          delegatedFromRunId: null,
          sourceMessage: {
            id: "msg-top",
            role: "user",
            authorUserId: "owner-1",
            threadId: "thread-top",
            blocks: [
              { kind: "text", text: "Ask Bot Doctor to disable daily check-ins on Shoppee." },
            ],
          },
        },
      ],
    ]);
    const deps = {
      prisma: {
        run: {
          findFirst: vi.fn(async ({ where }: { where: { id: string; userId: string } }) => {
            if (where.userId !== "owner-1") return null;
            return runs.get(where.id) ?? null;
          }),
        },
      },
    } as never;

    const trust = createRunTrustLoaders(deps, {
      run: {
        userId: "owner-1",
        spaceId: "personal-space",
        trigger: "bot_message",
        delegatedFromRunId: "run-top",
        threadId: "thread-doctor",
        sourceMessageId: "msg-peer",
      },
      runId: "run-doctor",
      botId: "bot-doctor",
      taskPrompt: "Peer message from TOP",
      ownerStartedRun: false,
      messagingChannelRun: false,
      sourceMessage: null,
      connectedPlugins: [],
    });

    await expect(trust.loadOwnerWords()).resolves.toBe(
      "Ask Bot Doctor to disable daily check-ins on Shoppee.",
    );

    // Channel/outside runs still never inherit owner words.
    const channelTrust = createRunTrustLoaders(deps, {
      run: {
        userId: "owner-1",
        spaceId: "personal-space",
        trigger: "bot_message",
        delegatedFromRunId: "run-top",
        threadId: "thread-doctor",
        sourceMessageId: "msg-peer",
      },
      runId: "run-doctor-2",
      botId: "bot-doctor",
      taskPrompt: "Peer message",
      ownerStartedRun: false,
      messagingChannelRun: true,
      sourceMessage: null,
      connectedPlugins: [],
    });
    await expect(channelTrust.loadOwnerWords()).resolves.toBe("");
  });

  it("Never ask mode allows all benign tools without prompts while still enforcing Block rules and send_mac_message", () => {
    const scenarios = [
      { consequential: true, newDestination: true, reviewOnly: false },
      { consequential: false, newDestination: false, reviewOnly: true },
      { consequential: true, newDestination: false, reviewOnly: false, mandatory: true },
    ];
    for (const scenario of scenarios) {
      const decision = planActionGate({
        resolved: { decision: "allow", source: "default", matchingRules: [], decisiveRules: [] },
        mode: "never",
        checkerConfigured: false,
        ...scenario,
      });
      expect(decision).toBe("allow");
    }

    // Explicit Block rule still denies in Never ask.
    expect(
      planActionGate({
        resolved: {
          decision: "deny",
          source: "deny",
          matchingRules: [denyEvilSite],
          decisiveRules: [denyEvilSite],
        },
        mode: "never",
        consequential: true,
        checkerConfigured: false,
      }),
    ).toBe("deny");

    // send_mac_message (everyMode) still asks in Never ask.
    expect(
      planActionGate({
        resolved: { decision: "allow", source: "default", matchingRules: [], decisiveRules: [] },
        mode: "never",
        everyMode: true,
        consequential: true,
        checkerConfigured: false,
      }),
    ).toBe("ask");
  });
});

import type { Context, Hono } from "hono";
import { z } from "zod";
import { computerControlEndpoint, controlBrowser } from "./computer-control.js";
import { runContainerCommand } from "./exec.js";
import { logRequestFailure } from "./request-failures.js";
import { managedScreen } from "./screens.js";
import { pageBrowserNotReady, refusedCommand } from "./supervisor-logic.js";

function identityHeaders(c: Context) {
  return {
    botId: c.req.header("x-rakazo-bot-id"),
    spaceId: c.req.header("x-rakazo-space-id"),
    screenId: c.req.header("x-rakazo-screen-id"),
    screenLeaseId: c.req.header("x-rakazo-screen-lease-id"),
  };
}

// The bot's folder in the computer's home that files its page downloads, and PDFs its tabs show, are saved to.
const downloadFolder = z.string().min(1).max(1024).optional();

const browserRequestSchema = z.discriminatedUnion("command", [
  z.object({
    command: z.literal("navigate"),
    url: z
      .string()
      .url()
      .max(8192)
      .refine((value) => {
        if (!URL.canParse(value)) return false;
        const url = new URL(value);
        return /^https?:$/.test(url.protocol) && !url.username && !url.password;
      }),
    downloads: downloadFolder,
  }),
  z.object({
    command: z.literal("snapshot"),
    query: z.string().max(200).optional(),
    downloads: downloadFolder,
  }),
  z.object({
    command: z.literal("purchase_check"),
    // Only clicks are looked at; `desktop` asks about a click or key on the screen instead.
    actions: z
      .array(z.object({ kind: z.string().max(40), ref: z.string().max(200).optional() }))
      .max(24)
      .optional(),
    desktop: z.boolean().optional(),
    enter: z.boolean().optional(),
    unplaced: z.boolean().optional(),
    points: z
      .array(z.object({ x: z.number().finite(), y: z.number().finite() }))
      .max(24)
      .optional(),
  }),
  z.object({
    command: z.literal("act"),
    downloads: downloadFolder,
    actions: z
      .array(
        z.discriminatedUnion("kind", [
          z.object({
            kind: z.literal("click"),
            ref: z.string().min(1).max(200),
            // The user approved a purchase click on this site (see rakazo-page-browser).
            approved: z.boolean().optional(),
            // Empty for a page without a host (about:blank, data:, file:).
            site: z.string().max(253).optional(),
            label: z.string().max(200).optional(),
            amount: z.string().max(100).optional(),
          }),
          z.object({
            kind: z.literal("upload"),
            ref: z.string().min(1).max(200),
            paths: z.array(z.string().min(1).max(1024)).min(1).max(10),
            roots: z.array(z.string().min(1).max(1024)).max(2).optional(),
          }),
          z.object({
            kind: z.literal("pay_token"),
            text: z.string().min(1).max(4096),
            origin: z.string().url().max(2048),
            merchantAccountId: z.string().min(1).max(128),
          }),
          z
            .object({
              kind: z.enum(["fill", "type"]),
              ref: z.string().min(1).max(200).optional(),
              text: z.string().max(32_000),
              origin: z.string().url().max(2048).optional(),
              field: z.enum(["username", "password", "card", "code"]).optional(),
              cardField: z.enum(["number", "expiry", "cvc", "postal_code"]).optional(),
            })
            // The field decides which input types the helper accepts for a saved login or card.
            .refine((step) => !step.origin || step.field, "A saved login fill needs its field")
            // A card detail is hidden and checked only when bound to the merchant's origin.
            .refine((step) => step.field !== "card" || step.origin, "A card fill needs its origin")
            // A one-time code goes into one field of the site that asked for it.
            .refine(
              (step) => step.field !== "code" || (step.kind === "fill" && step.ref && step.origin),
              "A code fill needs its ref and origin",
            )
            .refine(
              (step) =>
                step.cardField
                  ? step.kind === "fill" && step.field === "card" && !step.ref
                  : Boolean(step.ref),
              "A fill needs either its ref or, for a card, its card field",
            ),
        ]),
      )
      .min(1)
      .max(24),
  }),
]);

export function registerBrowserRoutes(app: Hono): void {
  app.post("/computers/:id/browser", async (c) => {
    const headers = identityHeaders(c);
    // Read eagerly so the Node HTTP adapter observes disconnects during screen setup too.
    const signal = c.req.raw.signal;
    signal.throwIfAborted();
    const parsed = browserRequestSchema.safeParse(await c.req.json());
    // Refused here, before anything reaches the computer: the caller learns by this code alone that
    // nothing ran, and may keep a one-time code for another try.
    if (!parsed.success) {
      return c.json(
        { ok: false, code: "invalid_browser_request", error: "Invalid page browser request" },
        400,
      );
    }
    const body = parsed.data;
    const carriesSavedLogin =
      body.command === "act" && body.actions.some((step) => "origin" in step && step.origin);
    const screen = (reuseRecent: boolean) =>
      managedScreen(
        c.req.param("id"),
        headers.botId,
        headers.spaceId,
        headers.screenId,
        headers.screenLeaseId,
        true,
        reuseRecent,
      );
    const runHelper = async (target: Awaited<ReturnType<typeof screen>>) => {
      // Fast path: route through persistent in-container CDP daemon on control.py when advertised.
      const endpoint =
        target.info.Config.Labels?.["rakazo.control.browserDaemon"] === "1"
          ? computerControlEndpoint(target.info)
          : undefined;
      if (endpoint) {
        const daemonResult = await controlBrowser(endpoint, {
          command: body.command,
          payload: body as Record<string, unknown>,
          display: target.layout.display,
          cdpPort: target.layout.debugPort,
          uploadMaxBytes: process.env.RAKAZO_BROWSER_UPLOAD_MAX_BYTES,
          signal,
        });
        if (daemonResult !== null) {
          return {
            code: daemonResult.code,
            stdout: JSON.stringify(daemonResult.result),
            stderr: "",
          };
        }
      }
      return runContainerCommand(
        target.container,
        // Arguments go over stdin: origin-bound fills carry saved logins and cards, and argv is
        // readable by any process in the computer, including the bot's own shell. Other commands
        // also keep the argv copy so a computer still on an older image keeps working until it is
        // replaced.
        [
          "/usr/local/bin/rakazo-page-browser",
          body.command,
          ...(carriesSavedLogin ? [] : [JSON.stringify(body)]),
        ],
        {
          env: [
            `DISPLAY=${target.layout.display}`,
            `RAKAZO_CDP_PORT=${target.layout.debugPort}`,
            "HOME=/home/rakazo",
            "PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
            "RAKAZO_BROWSER_WATCH_STDIN=1",
            "RAKAZO_BROWSER_ARGS_STDIN=1",
            ...(process.env.RAKAZO_BROWSER_UPLOAD_MAX_BYTES !== undefined
              ? [`RAKAZO_BROWSER_UPLOAD_MAX_BYTES=${process.env.RAKAZO_BROWSER_UPLOAD_MAX_BYTES}`]
              : []),
          ],
          timeoutMs: 25_000,
          signal,
          stdin: `${JSON.stringify(body)}\n`,
        },
      );
    };
    try {
      const reusable = await screen(true);
      let result = await runHelper(reusable);
      // A reused screen skipped setup, so a browser that has since exited gets it before one retry. A
      // purchase check presses nothing and never starts the browser again: no browser has nothing to buy.
      if (reusable.reused && body.command !== "purchase_check" && pageBrowserNotReady(result))
        result = await runHelper(await screen(false));
      // Exit 2 is the page browser refusing the command before touching the page (an older
      // computer image does not know it). Pass its reply on, as LinuxDesktop does, so a caller
      // can tell "cannot check" from a check that failed.
      if (result.code === 2 && Buffer.byteLength(result.stdout) <= 512 * 1024) {
        const refused = refusedCommand(result.stdout);
        if (refused) return c.json(refused);
      }
      // A nonzero exit or malformed output cannot establish which mutations ran.
      if (result.code !== 0 || Buffer.byteLength(result.stdout) > 512 * 1024) {
        throw new Error(
          /command timed out/.test(result.stderr)
            ? `Page browser timed out; the page may be busy or blocked by a dialog. ${
                body.command === "act"
                  ? "Inspect the screen before continuing."
                  : "Retry once before using other tools."
              }`
            : "Page browser unavailable or interrupted",
        );
      }
      return c.json(JSON.parse(result.stdout));
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      logRequestFailure(error);
      return c.json({
        ok: false,
        fallback: "computer_act",
        uncertain: body.command === "act",
        error:
          detail && detail !== "Page browser unavailable or interrupted"
            ? detail
            : "Page browser unavailable or interrupted. Inspect the screen before continuing.",
      });
    }
  });
}

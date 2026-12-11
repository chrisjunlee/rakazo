import type { IncomingMessage, ServerResponse } from "node:http";
import type { AppIcon } from "@rakazo/contracts/app-icons";
import { DEPLOYMENT_APP_ICON_PATH, isAppIcon, resolveAppIcon } from "@rakazo/contracts/app-icons";
import { MANIFEST_PATH, webManifest } from "./web-manifest.js";

/** The shape both Vite servers and the standalone server call. */
type Middleware = (
  req: IncomingMessage,
  res: ServerResponse,
  next: (error?: unknown) => void,
) => void;

/** The deployment's saved icon, or null when it saved none. */
export type AppIconSource = () => Promise<AppIcon | null>;

/** Long enough that a page load does not add a round trip, short enough to follow a save. */
const REFRESH_MS = 30_000;
/** An install must not wait on a slow API; the address picks the icon if this expires. */
const TIMEOUT_MS = 1_000;

/**
 * Reads the icon an admin saved for this deployment from the API, holding the answer briefly. A
 * failed read is not fatal: the manifest still names an icon, and the next read tries again.
 */
export function deploymentAppIcon(
  api: string,
  onFailure: (error: unknown) => void,
  fetchImpl: typeof fetch = fetch,
): AppIconSource {
  let held: { at: number; icon: AppIcon | null } | undefined;
  let inFlight: Promise<AppIcon | null> | undefined;
  return async () => {
    const now = Date.now();
    if (held && now - held.at < REFRESH_MS) return held.icon;
    inFlight ??= (async () => {
      try {
        const response = await fetchImpl(`${api}${DEPLOYMENT_APP_ICON_PATH}`, {
          headers: { accept: "application/json" },
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const body: unknown = await response.json();
        const saved = (body as { icon?: unknown } | null)?.icon ?? null;
        if (saved !== null && !isAppIcon(saved)) throw new Error("The API named an unknown icon.");
        return saved;
      } catch (error) {
        onFailure(error);
        return null;
      } finally {
        inFlight = undefined;
      }
    })();
    const icon = await inFlight;
    held = { at: now, icon };
    return icon;
  };
}

/**
 * Answers the web manifest with the icon this instance wears, so two Rakazo instances served from
 * different addresses install under different icons without anyone choosing one. Answering here
 * rather than emitting a file keeps the choice true for installs made after it changed: Chrome
 * reads the manifest when someone creates the shortcut, and keeps that icon afterwards.
 */
export function instanceAppIcon(options: {
  source: AppIconSource;
  /** `RAKAZO_APP_ICON`, for an operator who wants this instance to wear a particular icon. */
  environment: unknown;
}): Middleware {
  return (req, res, next) => {
    const pathname = req.url?.split("?", 1)[0] ?? "";
    if (pathname !== MANIFEST_PATH || (req.method !== "GET" && req.method !== "HEAD"))
      return next();
    void options.source().then(
      (saved) => {
        const manifest = webManifest(
          resolveAppIcon({ host: req.headers.host, saved, environment: options.environment }),
        );
        const body = JSON.stringify(manifest, null, 2);
        res.setHeader("content-type", "application/manifest+json; charset=utf-8");
        res.setHeader("cache-control", "no-cache");
        if (req.method === "HEAD") {
          res.setHeader("content-length", Buffer.byteLength(body));
          res.end();
          return;
        }
        res.end(body);
      },
      // The source already answers when the API does not; a manifest with no icon would not install.
      (error: unknown) => next(error),
    );
  };
}

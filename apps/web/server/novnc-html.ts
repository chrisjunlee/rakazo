import { readFileSync } from "node:fs";
import type { IncomingHttpHeaders } from "node:http";
import type { Readable } from "node:stream";

export const MAX_NOVNC_HTML_BYTES = 1024 * 1024;

const NOVNC_PAGES = new Set(["vnc.html", "vnc_lite.html", "embed.html"]);

/** Browser-extension script URLs. Their errors must not replace the screen. */
export const NOVNC_EXTENSION_ERROR = /^[a-z-]+-extension:/;

export function isNovncExtensionError(filename: string) {
  return NOVNC_EXTENSION_ERROR.test(filename);
}

/** Whether an upstream path is a noVNC page, whichever provider serves it. */
export function isNovncPage(path: string) {
  const { pathname } = new URL(path, "http://upstream.invalid");
  return NOVNC_PAGES.has(pathname.slice(pathname.lastIndexOf("/") + 1));
}

/**
 * The proxy sandboxes screen documents without same-origin, so noVNC's settings reads from
 * localStorage throw. Only uncompressed HTML for a noVNC page is rewritten.
 */
export function shouldInjectNovncStorageShim(headers: IncomingHttpHeaders, path: string) {
  if (!isNovncPage(path)) return false;
  const encoding = String(headers["content-encoding"] ?? "")
    .trim()
    .toLowerCase();
  if (encoding && encoding !== "identity") return false;
  const contentType = String(headers["content-type"] ?? "").toLowerCase();
  return contentType.includes("text/html") || contentType.includes("application/xhtml+xml");
}

/**
 * Request a noVNC page in full and uncompressed. Without validators the upstream cannot answer
 * 304, which would let a browser keep a copy cached before the shim existed.
 */
export function novncPageRequestHeaders<T extends Record<string, unknown>>(headers: T) {
  const {
    "if-modified-since": _since,
    "if-none-match": _match,
    ...rest
  } = headers as Record<string, unknown>;
  return { ...rest, "accept-encoding": "identity" } as Omit<
    T,
    "if-modified-since" | "if-none-match"
  > & {
    "accept-encoding": string;
  };
}

/**
 * Headers for a rewritten noVNC page. Capability URLs are reused while their seal is valid, so a
 * cached page would outlive a proxy change; the rewritten page is never stored. A CDN in front of
 * the web service must not rewrite it either: script injection, minification and script loaders
 * break noVNC's module scripts, and `no-transform` is the signal CDNs honour.
 */
export function rewrittenNovncHeaders(headers: IncomingHttpHeaders): IncomingHttpHeaders {
  const {
    "content-length": _length,
    etag: _etag,
    "last-modified": _modified,
    expires: _expires,
    ...rest
  } = headers;
  return { ...rest, "cache-control": "no-store, no-transform" };
}

let stockClipboardModule: string | undefined;

function stockClipboard() {
  const bridge = readFileSync(
    new URL("../../../infra/sandboxes/computer/clipboard-bridge.js", import.meta.url),
    "utf8",
  );
  return `<script type="module">
import UI from "./app/ui.js";
${bridge}
let active;
let detach;
const syncClipboard = () => {
  const rfb = UI.rfb;
  if (rfb === active) return;
  detach?.();
  active = rfb;
  if (!rfb) return;
  const paste = attachHostClipboardPaste(rfb, {
    accepts: (event) => event.target instanceof HTMLCanvasElement,
  });
  const copy = attachRemoteClipboardCopy(rfb, { accepts: () => !rfb.viewOnly });
  // noVNC maps the Mac Command key to a Linux modifier that editors do not use for Copy.
  const copyChord = (event) => {
    if (rfb.viewOnly || !(event.target instanceof HTMLCanvasElement) || !event.metaKey || event.altKey ||
        event.ctrlKey || event.shiftKey || event.code !== "KeyC" || !isRfbConnected(rfb)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.type === "keyup" || event.repeat) return;
    const send = rfb.sendKey.bind(rfb);
    releaseModifierKeys(send);
    send(KEYSYM.Control_L, "ControlLeft", true);
    send(0x63, "KeyC", true);
    send(0x63, "KeyC", false);
    send(KEYSYM.Control_L, "ControlLeft", false);
  };
  window.addEventListener("keydown", copyChord, true);
  window.addEventListener("keyup", copyChord, true);
  detach = () => {
    paste();
    copy();
    window.removeEventListener("keydown", copyChord, true);
    window.removeEventListener("keyup", copyChord, true);
  };
};
new MutationObserver(syncClipboard).observe(document.documentElement, {
  attributes: true, attributeFilter: ["class"],
});
syncClipboard();
</script>`;
}

/**
 * Replace both storages, keep browser extensions from taking the page down, and report the
 * screen's state to the app. Extension content scripts run inside the sandboxed document too;
 * one reading storage throws a SecurityError that noVNC's global error handler would otherwise
 * show in place of the screen. The app cannot see into the frame, so the page posts "loading" as
 * soon as it runs and then follows noVNC's connection classes (which Rakazo's own embed page
 * sets as well) and its status bar.
 */
export function injectNovncStorageShim(
  html: string,
  { viewOnly = false }: { viewOnly?: boolean } = {},
) {
  // The app shows the screen's state itself, and noVNC's status bar names the provider's host.
  // Its side panel only has controls to offer while the user has control.
  // Local addition: a see-through page when the app draws a backdrop behind the scaled screen.
  const seeThrough =
    ".rakazo-see-through,.rakazo-see-through body,.rakazo-see-through #screen,.rakazo-see-through #noVNC_container,.rakazo-see-through div:has(>canvas){background:transparent!important}";
  // High-contrast 32px white+black pointer with an emerald control dot when the user holds control,
  // overriding noVNC's tiny/dark X11 bitmap cursors without blocking hardware cursor compositing.
  const controlCursorSvg =
    "%3Csvg xmlns='http://www.w3.org/2000/svg' width='32' height='32' viewBox='0 0 32 32'%3E%3Cpath d='M3 2L3 24L8.8 18.4L13.2 27.2L16.8 25.4L12.4 16.6L20.5 16.6Z' fill='%23ffffff' stroke='%2309090b' stroke-width='2.2' stroke-linejoin='round'/%3E%3Ccircle cx='22' cy='23' r='4.5' fill='%2310b981' stroke='%2309090b' stroke-width='1.5'/%3E%3C/svg%3E";
  const controlStyle = viewOnly
    ? "#noVNC_control_bar_anchor{display:none!important}"
    : `#screen,#screen *,#noVNC_container,#noVNC_container *,canvas{cursor:url("data:image/svg+xml,${controlCursorSvg}") 3 2,auto!important}@keyframes rkClickPulse{from{opacity:.95;transform:translate(-50%,-50%) scale(.4)}to{opacity:0;transform:translate(-50%,-50%) scale(1.7)}}.rk-click-ring{position:fixed;left:0;top:0;width:26px;height:26px;border-radius:9999px;border:2px solid #34d399;box-shadow:0 0 8px rgba(52,211,153,.75);pointer-events:none;z-index:2147483001;animation:rkClickPulse 280ms ease-out forwards}`;
  const chrome = `<style>#noVNC_status{display:none!important}${seeThrough}${controlStyle}</style>`;
  const shim = `${chrome}<script>
(() => {
  const memoryStorage = () => {
    const items = new Map();
    return {
      getItem(key) { return items.has(String(key)) ? items.get(String(key)) : null; },
      setItem(key, value) { items.set(String(key), String(value)); },
      removeItem(key) { items.delete(String(key)); },
      clear() { items.clear(); },
    };
  };
  for (const name of ["localStorage", "sessionStorage"]) {
    Object.defineProperty(window, name, { configurable: true, value: memoryStorage() });
  }
  window.addEventListener("error", (event) => {
    if (/${NOVNC_EXTENSION_ERROR.source}/.test(String(event.filename))) event.stopImmediatePropagation();
  }, true);
  // noVNC probes WebCodecs H.264 support while its modules evaluate. On some Android devices
  // VideoDecoder.flush() never returns, so the page never starts. Screens never use H.264.
  try { delete window.VideoDecoder; } catch {}
  // The app cannot look into this sandboxed frame, so tell it how the screen is doing.
  const report = (rakazoScreen, detail) => {
    try {
      window.parent.postMessage(detail ? { rakazoScreen, detail } : { rakazoScreen }, "*");
    } catch {}
    // The mobile app's WebView hears only the state word: no URL and none of the page's text.
    try {
      window.ReactNativeWebView?.postMessage(JSON.stringify({ rakazoScreen }));
    } catch {}
  };
  // Only signal activity. Neither keystrokes nor coordinates leave the screen.
  if (!${viewOnly}) {
    let nextPulse = 0;
    const input = () => {
      if (Date.now() < nextPulse) return;
      nextPulse = Date.now() + 5000;
      report("input");
    };
    for (const event of ["keydown", "pointerdown", "wheel"]) window.addEventListener(event, input, true);
  }
  // A reconnected screen takes the keyboard back when the app asks, and the page turns see-through
  // when the app draws a backdrop; nothing else is accepted.
  window.addEventListener("message", (event) => {
    const data = event.data;
    if (event.source !== window.parent || !data || typeof data !== "object" || Object.keys(data).length !== 1)
      return;
    if (typeof data.rakazoScreenBackdrop === "boolean") {
      document.documentElement.classList.toggle("rakazo-see-through", data.rakazoScreenBackdrop);
      return;
    }
    if (data.rakazoScreenFocus !== true) return;
    const canvas = canvasOf();
    try {
      canvas?.focus();
    } catch {}
  });
  // The mobile app types through window.rakazoComputerKeyboard and treats its presence as "ready".
  // Rakazo's own embed page installs that bridge itself, in the same run that builds the canvas; a
  // stock noVNC page has none, so the app's keys would wait for it forever. This one hands keys to
  // noVNC's canvas, where its keyboard handler sends them. noVNC builds the canvas before it
  // connects and ignores keys until then, so on a page that sets noVNC's connection classes the
  // bridge waits for "connected"; on one that never does it waits for the canvas. It never
  // replaces a bridge the page defined.
  const canvasOf = () => document.querySelector("#screen canvas, #noVNC_container canvas, canvas");
  const KEYS = { Escape: "Escape", Tab: "Tab", Return: "Enter", Backspace: "Backspace", ArrowLeft: "ArrowLeft", ArrowUp: "ArrowUp", ArrowRight: "ArrowRight", ArrowDown: "ArrowDown" };
  const installKeys = (connected, classed) => {
    if (!connected && classed) return;
    if (${viewOnly} || window.__rakazoNativeKeys !== true || window.rakazoComputerKeyboard || !canvasOf()) return;
    const tap = (key, code, control) => {
      const canvas = canvasOf();
      if (!canvas) return;
      const send = (type, name, id) =>
        canvas.dispatchEvent(new window.KeyboardEvent(type, { key: name, code: id, bubbles: true, cancelable: true }));
      if (control) send("keydown", "Control", "ControlLeft");
      send("keydown", key, code);
      send("keyup", key, code);
      if (control) send("keyup", "Control", "ControlLeft");
    };
    const named = (name, control) => {
      const key = KEYS[name];
      if (key) tap(key, key, control);
    };
    window.rakazoComputerKeyboard = {
      run(command) {
        if (!command || typeof command !== "object") return;
        const control = command.control === true;
        if (command.type === "key") named(command.name, control);
        else if (command.type === "backspace") {
          const count = Number(command.count);
          if (Number.isInteger(count) && count > 0) for (let i = 0; i < Math.min(count, 500); i += 1) named("Backspace", false);
        } else if ((command.type === "text" || command.type === "char") && typeof command.text === "string") {
          let pending = control;
          for (const character of command.text) {
            if (character === "\\n" || character === "\\r") named("Return", pending);
            else tap(character, "", pending);
            pending = false;
          }
        }
      },
    };
  };
  let last = "";
  // Pages that never set noVNC's classes (older Rakazo embed images) still build their viewer
  // canvas, which is as far as they can be followed.
  let classed = false;
  const sync = () => {
    const root = document.documentElement;
    const status = document.getElementById("noVNC_status");
    const failure = root.getAttribute("data-rakazo-screen-error");
    const statusError =
      status && status.classList.contains("noVNC_open") && status.classList.contains("noVNC_status_error");
    const connecting =
      root.classList.contains("noVNC_connecting") || root.classList.contains("noVNC_reconnecting");
    const connected = root.classList.contains("noVNC_connected");
    if (connecting || connected) classed = true;
    installKeys(connected, classed);
    const state = connected
      ? "connected"
      : failure !== null || statusError
        ? "failed"
        : connecting
          ? "connecting"
          : classed
            ? last === "connected" || last === "connecting"
              ? "disconnected"
              : ""
            : document.querySelector("#screen canvas")
              ? "connecting"
              : "";
    if (!state || state === last) return;
    last = state;
    report(state, state === "failed" ? failure || String(status?.textContent || "") : undefined);
  };
  const observe = () => {
    sync();
    new MutationObserver(sync).observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "data-rakazo-screen-error"],
      childList: true,
      subtree: true,
    });
  };
  // Local addition: a tiny LIVE / fps badge, so a frozen picture is never mistaken for a live screen.
  try {
    const NativeWebSocket = window.WebSocket;
    let current = null;
    let everOpen = false;
    const frames = [];
    let queued = false;
    if (NativeWebSocket) {
      // noVNC checks the prototype of the socket it is given, so hand back a genuine WebSocket (no subclass).
      const Tracked = function (...args) {
        const ws = new NativeWebSocket(...args);
        current = ws;
        ws.addEventListener("open", () => { if (current === ws) everOpen = true; });
        return ws;
      };
      Tracked.prototype = NativeWebSocket.prototype;
      for (const key of ["CONNECTING", "OPEN", "CLOSING", "CLOSED"]) Tracked[key] = NativeWebSocket[key];
      window.WebSocket = Tracked;
    }
    const proto = window.CanvasRenderingContext2D && window.CanvasRenderingContext2D.prototype;
    if (proto) {
      for (const name of ["drawImage", "putImageData"]) {
        const original = proto[name];
        if (typeof original !== "function") continue;
        proto[name] = function (...args) {
          try {
            if (!document.hidden && !queued && this.canvas && this.canvas.isConnected) {
              queued = true;
              requestAnimationFrame(() => { queued = false; frames.push(performance.now()); });
            }
          } catch {}
          return original.apply(this, args);
        };
      }
    }
    const initBadge = () => {
      const el = document.createElement("div");
      const dot = document.createElement("span");
      const label = document.createElement("span");
      el.setAttribute("data-rakazo-live-badge", "");
      el.style.cssText = "position:fixed;right:8px;bottom:8px;z-index:2147483000;display:flex;align-items:center;gap:5px;padding:2px 8px 2px 6px;border-radius:999px;background:rgba(0,0,0,.62);color:#e5e7eb;font:10px/12px ui-monospace,Menlo,Consolas,monospace;pointer-events:none;user-select:none;white-space:nowrap";
      dot.style.cssText = "width:6px;height:6px;border-radius:50%;background:#22c55e";
      el.append(dot, label);
      document.body.appendChild(el);
      // The app's screen backdrop moves with the screen's frame rate.
      let sentFps = -1;
      const paint = () => {
        if (document.hidden) return;
        const now = performance.now();
        while (frames.length && now - frames[0] > 1000) frames.shift();
        const root = document.documentElement;
        const retrying = root.classList.contains("noVNC_reconnecting") || root.classList.contains("noVNC_connecting");
        let color = "#22c55e";
        let text;
        const live = current !== null && current.readyState === 1;
        const fps = live ? frames.length : 0;
        if (fps !== sentFps) {
          sentFps = fps;
          try { window.parent.postMessage({ rakazoScreenFps: fps }, "*"); } catch {}
        }
        if (live) text = (${viewOnly} ? "LIVE " : "IN CONTROL · ") + frames.length + " fps";
        else if (current === null || current.readyState === 0 || retrying) { color = "#f59e0b"; text = everOpen ? "RECONNECTING" : "CONNECTING"; }
        else { color = "#ef4444"; text = "OFFLINE"; }
        dot.style.background = color;
        label.textContent = text;
      };
      paint();
      setInterval(paint, 500);${
        viewOnly
          ? ""
          : `
      el.style.border = "1px solid rgba(52,211,153,0.45)";
      document.addEventListener("pointerdown", (event) => {
        if (event.pointerType === "touch") return;
        const target = event.target;
        if (!(target instanceof Element) || !target.closest("#screen, #noVNC_container, canvas")) return;
        const ring = document.createElement("span");
        ring.className = "rk-click-ring";
        ring.style.left = event.clientX + "px";
        ring.style.top = event.clientY + "px";
        document.body.appendChild(ring);
        setTimeout(() => ring.remove(), 300);
      }, true);`
      }
    };
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", initBadge);
    else initBadge();
  } catch {}
  report("loading");
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", observe);
  else observe();
})();
</script>`;
  if (!viewOnly && /<script\b[^>]*\bsrc=["'](?:\.\/)?app\/ui\.js["']/i.test(html)) {
    stockClipboardModule ??= stockClipboard();
    html = html.replace("</head>", () => stockClipboardModule + "</head>");
  }
  return html.includes("<head>")
    ? html.replace("<head>", `<head>${shim}`)
    : html.replace(/<script\b/i, `${shim}<script`);
}

/** Read a noVNC document with a hard cap, and fail if the upstream ends without `end`. */
export function collectNovncHtml(incoming: Readable, maxBytes: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let settled = false;
    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      incoming.destroy();
      reject(error);
    };
    incoming.on("data", (chunk: Buffer | string) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += buf.length;
      if (size > maxBytes) {
        fail(new Error(`noVNC document exceeds ${maxBytes} bytes`));
        return;
      }
      chunks.push(buf);
    });
    incoming.on("end", () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks).toString("utf8"));
    });
    incoming.on("error", (error: unknown) => {
      fail(error instanceof Error ? error : new Error("noVNC upstream failed"));
    });
    incoming.on("aborted", () => {
      fail(new Error("noVNC upstream aborted"));
    });
    incoming.on("close", () => {
      if (!settled) fail(new Error("noVNC upstream closed"));
    });
  });
}

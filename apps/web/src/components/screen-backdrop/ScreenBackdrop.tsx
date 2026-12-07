import type { ComputerStatus } from "@rakazo/contracts";
import { bestEffort } from "@rakazo/logging/best-effort";
import { defaultBotAvatarValue } from "@rakazo/ui-web";
import type { RefObject } from "react";
import { useEffect, useRef } from "react";
import { screenFrameFps, screenFrameMessage } from "../../lib/computers/computer-screen";
import { useEventListener } from "../../lib/use-event-listener";
import { onBackdropTick } from "./backdrop-ticker";
import type { Rect } from "./letterbox";
import { letterboxBars } from "./letterbox";
import type { Neurons } from "./neurons";
import { screenBackdropPreference } from "./screen-backdrop-pref";

/** The screen frames that share the backdrop's box. */
function framesIn(canvas: HTMLCanvasElement | null): HTMLIFrameElement[] {
  const host = canvas?.parentElement;
  return host ? Array.from(host.querySelectorAll("iframe")) : [];
}

/**
 * How lively the network should be. A working bot keeps it moving and pulsing, more so while its
 * screen is changing; an idle bot leaves only a slow drift.
 */
export function backdropEnergy(working: boolean, screenFps: number): number {
  const screen = Math.min(1, screenFps / 24);
  return working ? 0.55 + screen * 0.45 : screen * 0.12;
}

/**
 * Sits first in a screen's box, behind its frame. While the backdrop is on it asks the frame to
 * turn see-through and draws in the bars the scaled screen leaves.
 */
export function ScreenBackdrop({
  botColor,
  computer,
  working,
  frameRef,
}: {
  botColor: string;
  computer: ComputerStatus | null;
  /** The bot is running a task. */
  working: boolean;
  /** Direct ref to the tile/overlay iframe, avoiding DOM queries on every message event. */
  frameRef?: RefObject<HTMLIFrameElement | null>;
}) {
  const on = screenBackdropPreference.use();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const cachedFramesRef = useRef<HTMLIFrameElement[]>([]);
  const fpsRef = useRef(0);
  const workingRef = useRef(working);
  useEffect(() => {
    workingRef.current = working;
  }, [working]);

  useEffect(() => {
    if (frameRef) return;
    const host = canvasRef.current?.parentElement;
    if (!host) return;
    const syncFrames = () => {
      cachedFramesRef.current = framesIn(canvasRef.current);
    };
    syncFrames();
    if (typeof MutationObserver !== "function") return;
    const observer = new MutationObserver(syncFrames);
    observer.observe(host, { childList: true });
    return () => {
      observer.disconnect();
      cachedFramesRef.current = [];
    };
  }, [frameRef]);

  useEventListener(window, "message", (event) => {
    if (!event.source) return;
    const matchesFrame = frameRef
      ? frameRef.current?.contentWindow === event.source
      : cachedFramesRef.current.some((frame) => frame.contentWindow === event.source);
    if (!matchesFrame) return;
    const fps = screenFrameFps(event.data);
    if (fps !== null) {
      fpsRef.current = fps;
      return;
    }
    // A frame that loads again starts opaque, so it hears the choice again on every report.
    if (screenFrameMessage(event.data))
      (event.source as Window).postMessage({ rakazoScreenBackdrop: on }, "*");
  });

  useEffect(() => {
    const targets = frameRef
      ? frameRef.current
        ? [frameRef.current]
        : []
      : cachedFramesRef.current.length
        ? cachedFramesRef.current
        : framesIn(canvasRef.current);
    for (const frame of targets)
      frame.contentWindow?.postMessage({ rakazoScreenBackdrop: on }, "*");
  }, [on, frameRef]);

  const tint = defaultBotAvatarValue(botColor);
  const screenWidth = computer?.screenWidth;
  const screenHeight = computer?.screenHeight;
  useEffect(() => {
    if (!on) return;
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const reduced =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let neurons: Neurons | null = null;
    let bars: Rect[] = [];
    let visible = true;
    let stopped = false;
    let stop: (() => void) | null = null;
    let last = 0;
    let energy = 0;
    const started = performance.now();

    function measure() {
      if (!canvas || !neurons) return;
      const { width, height } = canvas.getBoundingClientRect();
      const scale = neurons.scale;
      canvas.width = Math.max(1, Math.round(width * scale));
      canvas.height = Math.max(1, Math.round(height * scale));
      bars = letterboxBars({ width, height }, { width: screenWidth, height: screenHeight }).map(
        (bar) => ({
          x: Math.floor(bar.x * scale),
          y: Math.floor(bar.y * scale),
          width: Math.ceil(bar.width * scale),
          height: Math.ceil(bar.height * scale),
        }),
      );
    }

    function paint(now: number, delta: number) {
      if (!canvas || !ctx || !neurons) return;
      const target = backdropEnergy(workingRef.current, fpsRef.current);
      // It picks up within a second when work starts and winds down over several when it stops.
      energy += (target - energy) * Math.min(1, delta * (target > energy ? 2.5 : 0.45));
      ctx.save();
      ctx.beginPath();
      for (const bar of bars) ctx.rect(bar.x, bar.y, bar.width, bar.height);
      ctx.clip();
      neurons.draw({
        ctx,
        width: canvas.width,
        height: canvas.height,
        bars,
        time: (now - started) / 1000,
        delta,
        energy,
        tint,
      });
      ctx.restore();
    }

    function tick(now: number) {
      if (!neurons) return;
      // An idle screen gets a slower backdrop, which is most of the time.
      const cap = neurons.idleFps + (neurons.fps - neurons.idleFps) * energy;
      if (now - last < 1000 / cap) return;
      const delta = last ? Math.min(0.25, (now - last) / 1000) : 0;
      last = now;
      paint(now, delta);
    }

    function sync() {
      if (!neurons) return;
      if (reduced) {
        // Reduced motion gets one still frame, drawn again only when the box changes.
        paint(performance.now() + 4000, 0.05);
        return;
      }
      const run = visible && bars.length > 0;
      if (run && !stop) {
        last = 0;
        stop = onBackdropTick(tick);
      } else if (!run && stop) {
        stop();
        stop = null;
      }
    }

    const resized =
      typeof ResizeObserver === "function"
        ? new ResizeObserver(() => {
            measure();
            sync();
          })
        : null;
    resized?.observe(canvas);
    const seen =
      typeof IntersectionObserver === "function"
        ? new IntersectionObserver(([entry]) => {
            visible = Boolean(entry?.isIntersecting);
            sync();
          })
        : null;
    seen?.observe(canvas);
    void bestEffort(
      "screen backdrop load",
      import("./neurons").then(({ create }) => {
        if (stopped) return;
        neurons = create();
        measure();
        sync();
      }),
    );
    return () => {
      stopped = true;
      stop?.();
      resized?.disconnect();
      seen?.disconnect();
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    };
  }, [on, tint, screenWidth, screenHeight]);

  return (
    <canvas
      ref={canvasRef}
      hidden={!on}
      data-testid="screen-backdrop"
      className="pointer-events-none absolute inset-0 size-full bg-black [image-rendering:pixelated]"
    />
  );
}

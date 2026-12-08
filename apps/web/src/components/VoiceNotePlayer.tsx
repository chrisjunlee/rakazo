// Telegram-style voice note player for audio attachments.
import { Spinner } from "@rakazo/ui-web";
import { Download, Pause, Play } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ArtifactTarget } from "../lib/pages/artifact-open";
import { fetchArtifactBytes } from "../lib/pages/artifact-open";
import { errorCode } from "../lib/query/user-error";
import {
  formatVoiceTime,
  nextVoiceSpeed,
  peaksFromSamples,
  placeholderPeaks,
  seekFraction,
  VOICE_NOTE_BARS,
} from "../lib/voice-note";

// Bigger notes wait for the play button instead of loading as they scroll into view.
const AUTOLOAD_MAX_BYTES = 8 * 1024 * 1024;

// Only one voice note plays at a time, and the speed you chose sticks for the next one.
let current: { pause: () => void } | null = null;
let sharedSpeed = 1;

// Reuse one decoding context and cap concurrent waveform decodes so scrolling a long chat
// never hits browser AudioContext limits or spikes mobile memory.
let decodeCtx: BaseAudioContext | null = null;
const MAX_CONCURRENT_DECODES = 2;
let activeDecodes = 0;
const decodeWaiters: Array<() => void> = [];

async function withDecodeSlot<T>(task: () => Promise<T>): Promise<T> {
  while (activeDecodes >= MAX_CONCURRENT_DECODES) {
    await new Promise<void>((resolve) => decodeWaiters.push(resolve));
  }
  activeDecodes += 1;
  try {
    return await task();
  } finally {
    activeDecodes -= 1;
    decodeWaiters.shift()?.();
  }
}

/**
 * Only the waveform's 40 bars and the length come from decoding, so it decodes at a low rate:
 * a 20-minute note takes about 40 MB this way instead of about 230 MB at the device's rate.
 */
const PEAK_SAMPLE_RATE = 8_000;

function getDecodeContext(): BaseAudioContext | null {
  if (decodeCtx && !(decodeCtx instanceof AudioContext && decodeCtx.state === "closed")) {
    return decodeCtx;
  }
  try {
    decodeCtx = new OfflineAudioContext(1, 1, PEAK_SAMPLE_RATE);
  } catch {
    // A browser without that rate decodes at the device's own.
    decodeCtx = typeof AudioContext === "undefined" ? null : new AudioContext();
  }
  return decodeCtx;
}

async function analyse(bytes: Uint8Array): Promise<{ peaks: number[]; duration: number } | null> {
  const context = getDecodeContext();
  if (!context) return null;
  return withDecodeSlot(async () => {
    try {
      const decoded = await context.decodeAudioData(bytes.slice().buffer);
      return {
        peaks: peaksFromSamples(decoded.getChannelData(0), VOICE_NOTE_BARS),
        duration: decoded.duration,
      };
    } catch {
      return null;
    }
  });
}

export function VoiceNotePlayer({
  target,
  artifactId,
  name,
  mimeType,
  size,
  fromUser = false,
  onDownload,
}: {
  target: ArtifactTarget;
  artifactId: string;
  name: string;
  mimeType: string;
  size: number;
  fromUser?: boolean;
  onDownload: () => Promise<void>;
}) {
  const root = useRef<HTMLDivElement>(null);
  const audio = useRef<HTMLAudioElement>(null);
  const controller = useRef({ pause: () => audio.current?.pause() });
  const life = useRef({
    generation: 0,
    loading: false,
    url: undefined as string | undefined,
  });
  const durationRef = useRef(0);
  const barsCountRef = useRef(VOICE_NOTE_BARS);
  const playWhenReady = useRef(false);
  const [status, setStatus] = useState<"idle" | "loading" | "ready" | "error" | "expired">("idle");
  const [src, setSrc] = useState<string>();
  const [peaks, setPeaks] = useState<number[]>(() => placeholderPeaks(artifactId, VOICE_NOTE_BARS));
  const [analysed, setAnalysed] = useState<number | null>(null);
  const [metaDuration, setMetaDuration] = useState(0);
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [started, setStarted] = useState(false);
  const [speed, setSpeed] = useState(sharedSpeed);

  const duration =
    analysed !== null && Number.isFinite(analysed) && analysed > 0 ? analysed : metaDuration;
  durationRef.current = duration;
  barsCountRef.current = peaks.length;
  const fraction = duration > 0 ? Math.min(1, time / duration) : 0;

  useEffect(() => {
    const state = life.current;
    state.generation += 1;
    state.loading = false;
    playWhenReady.current = false;
    setStatus("idle");
    setSrc(undefined);
    setPeaks(placeholderPeaks(artifactId, VOICE_NOTE_BARS));
    setAnalysed(null);
    setMetaDuration(0);
    setTime(0);
    setPlaying(false);
    setStarted(false);
    return () => {
      state.generation += 1;
      state.loading = false;
      if (state.url) {
        URL.revokeObjectURL(state.url);
        state.url = undefined;
      }
      if (current === controller.current) current = null;
    };
  }, [artifactId]);

  const load = useCallback(
    async (thenPlay: boolean) => {
      const state = life.current;
      const gen = state.generation;
      if (state.loading || state.url) return;
      state.loading = true;
      if (thenPlay) playWhenReady.current = true;
      setStatus("loading");
      try {
        const bytes = await fetchArtifactBytes(target, artifactId);
        if (state.generation !== gen) return;
        const url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: mimeType }));
        if (state.generation !== gen) {
          URL.revokeObjectURL(url);
          return;
        }
        state.url = url;
        // Playback starts now; the real waveform replaces the placeholder once it is decoded.
        setSrc(url);
        setStatus("ready");
        void analyse(bytes).then((result) => {
          if (state.generation !== gen || !result) return;
          setPeaks(result.peaks);
          setAnalysed(result.duration);
        });
      } catch (error) {
        // Recordings are deleted after two weeks; the transcript stays in the message.
        if (state.generation === gen) {
          setStatus(errorCode(error) === "NOT_FOUND" ? "expired" : "error");
        }
      } finally {
        if (state.generation === gen) state.loading = false;
      }
    },
    [target, artifactId, mimeType],
  );

  // Load as the note scrolls into view, so its real waveform and length are there before it is played.
  useEffect(() => {
    if (size > AUTOLOAD_MAX_BYTES) return;
    const node = root.current;
    if (!node || typeof IntersectionObserver === "undefined") {
      void load(false);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          observer.disconnect();
          void load(false);
        }
      },
      { rootMargin: "300px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [load, size]);

  // A smooth progress bar while playing without 60-120Hz React re-renders: only update state
  // when a new waveform bar lights up or the displayed integer second ticks over.
  useEffect(() => {
    if (!playing) return;
    let frame = 0;
    let lastBar = -1;
    let lastSec = -1;
    const tick = () => {
      const element = audio.current;
      if (element) {
        const nextTime = element.currentTime;
        const dur = durationRef.current;
        const nextBar =
          dur > 0 ? Math.round(Math.min(1, nextTime / dur) * barsCountRef.current) : 0;
        const nextSec = Math.floor(nextTime);
        if (nextBar !== lastBar || nextSec !== lastSec) {
          lastBar = nextBar;
          lastSec = nextSec;
          setTime(nextTime);
        }
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [playing]);

  const play = useCallback(async () => {
    const element = audio.current;
    if (!element) return;
    if (current && current !== controller.current) current.pause();
    current = controller.current;
    element.playbackRate = sharedSpeed;
    setSpeed(sharedSpeed);
    try {
      await element.play();
    } catch {
      // The browser refused to start it; the button stays on play.
    }
  }, []);

  useEffect(() => {
    if (status !== "ready" || !playWhenReady.current) return;
    playWhenReady.current = false;
    void play();
  }, [status, play]);

  const toggle = () => {
    if (status === "idle" || status === "error") {
      void load(true);
      return;
    }
    const element = audio.current;
    if (!element || status !== "ready") return;
    if (element.paused) void play();
    else element.pause();
  };

  const seekTo = (fractionValue: number) => {
    const element = audio.current;
    if (!element || duration <= 0) return;
    element.currentTime = fractionValue * duration;
    setTime(element.currentTime);
    setStarted(true);
  };

  const seekFromPointer = (event: React.PointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    seekTo(seekFraction(event.clientX, rect.left, rect.width));
  };

  const cycleSpeed = () => {
    const next = nextVoiceSpeed(speed);
    sharedSpeed = next;
    setSpeed(next);
    if (audio.current) audio.current.playbackRate = next;
  };

  const playedBars = Math.round(fraction * peaks.length);
  const label = started
    ? `${formatVoiceTime(time)} / ${formatVoiceTime(duration)}`
    : formatVoiceTime(duration);
  const colors = fromUser ? "bg-chat-user text-chat-user-foreground" : "bg-muted text-foreground";
  const buttonColors = fromUser
    ? "bg-chat-user-foreground text-chat-user"
    : "bg-foreground text-muted";
  const pillColors = fromUser ? "bg-chat-user-foreground/25" : "bg-foreground/15";

  return (
    <div
      ref={root}
      title={name}
      data-testid="voice-note"
      data-from-user={fromUser ? "true" : "false"}
      className={`flex w-[188px] max-w-full select-none items-center gap-1.5 rounded-full px-1.5 py-0.5 ${colors}`}
    >
      <button
        type="button"
        aria-label={playing ? "Pause voice note" : "Play voice note"}
        aria-busy={status === "loading"}
        onClick={toggle}
        className={`grid size-5 shrink-0 place-items-center rounded-full ${buttonColors}`}
      >
        {status === "loading" && !src ? (
          <Spinner aria-label="Loading voice note…" />
        ) : playing ? (
          <Pause className="size-2.5 fill-current" aria-hidden="true" />
        ) : (
          <Play className="ms-0.5 size-2.5 fill-current" aria-hidden="true" />
        )}
      </button>
      <div className="flex min-w-0 flex-1 flex-col gap-0">
        <div
          role="slider"
          tabIndex={0}
          aria-label="Voice note position"
          aria-valuemin={0}
          aria-valuemax={Math.round(duration)}
          aria-valuenow={Math.round(time)}
          aria-valuetext={label}
          className="flex h-3 cursor-pointer items-center gap-[1px] [touch-action:none]"
          onPointerDown={(event) => {
            if (status !== "ready") {
              toggle();
              return;
            }
            event.currentTarget.setPointerCapture(event.pointerId);
            seekFromPointer(event);
          }}
          onPointerMove={(event) => {
            if (event.buttons) seekFromPointer(event);
          }}
          onKeyDown={(event) => {
            if (event.key === "ArrowRight") seekTo(Math.min(1, (time + 5) / Math.max(duration, 1)));
            else if (event.key === "ArrowLeft")
              seekTo(Math.max(0, (time - 5) / Math.max(duration, 1)));
            else if (event.key === " " || event.key === "Enter") toggle();
            else return;
            event.preventDefault();
          }}
        >
          {peaks.map((peak, index) => (
            <span
              key={index}
              aria-hidden="true"
              className={`block min-w-[2px] max-w-[4px] flex-1 rounded-full bg-current ${
                index < playedBars ? "opacity-100" : "opacity-40"
              }`}
              style={{ height: `${Math.round(peak * 100)}%` }}
            />
          ))}
        </div>
        {/* off-scale: time inside the small voice note pill. */}
        <div className="flex items-center justify-between text-[9px] leading-none tabular-nums">
          <span className="opacity-80">
            {status === "error"
              ? "Could not load. Tap play to retry."
              : status === "expired"
                ? "Audio expired"
                : label}
          </span>
          <span className="flex items-center gap-2">
            {started ? (
              <button
                type="button"
                aria-label={`Playback speed ${speed}×`}
                onClick={cycleSpeed}
                // off-scale: speed pill inside the voice note.
                className={`rounded-full px-1.5 py-0.5 text-[11px] font-semibold ${pillColors}`}
              >
                {speed}×
              </button>
            ) : null}
            <button
              type="button"
              aria-label={`Download ${name}`}
              onClick={() => void onDownload()}
              className="opacity-70 hover:opacity-100"
            >
              <Download className="size-2.5" strokeWidth={2} aria-hidden="true" />
            </button>
          </span>
        </div>
      </div>
      {/* biome-ignore lint/a11y/useMediaCaption: Voice notes have no caption track. */}
      <audio
        ref={audio}
        src={src}
        preload="metadata"
        onPlay={() => {
          setPlaying(true);
          setStarted(true);
        }}
        onPause={() => setPlaying(false)}
        onEnded={() => {
          setPlaying(false);
          setStarted(false);
          setTime(0);
          if (audio.current) audio.current.currentTime = 0;
        }}
        onTimeUpdate={(event) => setTime(event.currentTarget.currentTime)}
        onLoadedMetadata={(event) => {
          const d = event.currentTarget.duration;
          if (Number.isFinite(d) && d > 0) setMetaDuration(d);
        }}
        onError={() => {
          // Forget the file, so tapping play again fetches it instead of returning at once.
          const state = life.current;
          if (state.url) URL.revokeObjectURL(state.url);
          state.url = undefined;
          setSrc(undefined);
          setStatus("error");
        }}
        className="hidden"
      />
    </div>
  );
}

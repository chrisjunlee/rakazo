import { useTimeout } from "@rakazo/chat-ui/hooks";
import type { ThreadMessage } from "@rakazo/contracts";
import type { ComponentProps, RefObject } from "react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  firstReplyRow,
  replyStartScrollTop,
  transcriptIsNearEnd,
  transcriptMovedDown,
} from "../../../lib/chat/transcript-scroll";

const PAGE_PREVIEW_SCROLL = "[data-page-preview-scroll]";

function isHeld(element: HTMLElement, heldAt: number | null): boolean {
  return heldAt !== null && Math.abs(element.scrollTop - heldAt) < 1;
}

/**
 * Follow-the-tail state for the transcript: which position the reader is on, when a
 * live reply keeps following, and when a wheel or a reply start holds it off.
 */
export function useTranscriptScroll({
  scrollRef,
  messages,
  running,
  showTail,
  onLoadNewer,
  onShowLatest,
  followRequest,
  scrollRequest,
  onScrollRequestHandled,
  lineOf,
  onLoadOlder,
}: {
  scrollRef: RefObject<HTMLDivElement | null>;
  messages: readonly ThreadMessage[];
  running: boolean;
  showTail: boolean;
  onLoadNewer?: () => Promise<void>;
  onShowLatest?: () => readonly ThreadMessage[] | undefined;
  followRequest: number;
  scrollRequest: { messageId: string; nonce: number } | null;
  onScrollRequestHandled: () => void;
  lineOf: ReadonlyMap<string, string>;
  onLoadOlder: () => void | Promise<void>;
}) {
  const [nearLatest, setAtEnd] = useState(true);
  const atEnd = nearLatest && !onLoadNewer;
  const following = useRef(true);
  // The messages loaded when the reader last sent: following stops at the first reply row after them.
  const messagesBeforeReply = useRef<ReadonlySet<string> | null>(null);
  // Where a reply's start is held. Its own scroll may land near the end and must not re-follow.
  const heldAt = useRef<number | null>(null);
  const jumpScrolling = useRef(false);
  const autoScrolling = useRef(false);
  const touchScrollTop = useRef<number | null>(null);
  const lastScrollTop = useRef<number | null>(null);
  // Where the chat stood when an upward wheel started over a Page preview, until we know which
  // of the two it scrolled.
  const previewWheelTop = useRef<number | null>(null);
  // An upward wheel latches following off so a live reply can be read. Scrollend and the
  // near-end band must not turn it back on; a jump, a send, or a wheel onto the true end does.
  const wheelHold = useRef(false);
  const wheelDown = useRef(false);
  const [wheelHeld, setWheelHeld] = useState(false);
  // The fallback that ends a smooth jump to the latest message when no scroll reaches the end.
  const [autoScrollFallback, setAutoScrollFallback] = useState<{ ms: number } | null>(null);

  // A click, selection or small nudge that ends near the end leaves the reader at the
  // latest message, so new messages keep following; scrolling away beyond it does not.
  const followIfNearEnd = useCallback(() => {
    const element = scrollRef.current;
    if (wheelHold.current) return;
    if (
      element &&
      !onLoadNewer &&
      !jumpScrolling.current &&
      !isHeld(element, heldAt.current) &&
      transcriptIsNearEnd(element)
    ) {
      following.current = true;
    }
  }, [scrollRef, onLoadNewer]);

  const snapToEnd = useCallback(() => {
    const element = scrollRef.current;
    if (!element) return;
    previewWheelTop.current = null;
    wheelDown.current = false;
    if (wheelHold.current) {
      wheelHold.current = false;
      setWheelHeld(false);
    }
    following.current = true;
    autoScrolling.current = false;
    setAtEnd(true);
    element.scrollTo({ top: element.scrollHeight, behavior: "auto" });
  }, [scrollRef]);

  const jumpToLatest = useCallback(() => {
    const element = scrollRef.current;
    if (!element) return;
    onShowLatest?.();
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    previewWheelTop.current = null;
    wheelDown.current = false;
    if (wheelHold.current) {
      wheelHold.current = false;
      setWheelHeld(false);
    }
    following.current = true;
    messagesBeforeReply.current = null;
    heldAt.current = null;
    autoScrolling.current = !reducedMotion;
    setAtEnd(true);
    element.scrollTo({
      top: element.scrollHeight,
      behavior: reducedMotion ? "auto" : "smooth",
    });
    // Fallback only: onScroll clears autoScrolling once near-end is reached.
    setAutoScrollFallback({ ms: reducedMotion ? 0 : 2_000 });
  }, [scrollRef, onShowLatest]);
  useTimeout(
    () => {
      autoScrolling.current = false;
    },
    autoScrollFallback?.ms ?? null,
    autoScrollFallback,
  );

  const scrolledJump = useRef<number | null>(null);
  const [jumpScroll, setJumpScroll] = useState<number | null>(null);
  const endJumpScroll = useCallback(() => {
    jumpScrolling.current = false;
    setJumpScroll(null);
  }, []);
  useTimeout(endJumpScroll, jumpScroll === null ? null : 2_000, jumpScroll);
  // A jump scroll must win over follow-the-tail: unfollow inside the commit
  // that mounts the row so a live commit cannot cancel the animation, keep
  // retrying while the pinned window is still rendering, and suppress the
  // near-end follow re-arm only for the jump's own scroll events — scrollend
  // (or user input interrupting it, which also fires scrollend) ends the
  // suppression, with the timeout as fallback when no scroll happens.
  const scrollToRequestedMessage = useCallback(() => {
    if (!scrollRequest || scrolledJump.current === scrollRequest.nonce) return;
    const element = scrollRef.current;
    const row = element?.querySelector(
      `[data-message-id="${CSS.escape(lineOf.get(scrollRequest.messageId) ?? scrollRequest.messageId)}"]`,
    );
    if (!element || !row) return;
    scrolledJump.current = scrollRequest.nonce;
    previewWheelTop.current = null;
    following.current = false;
    messagesBeforeReply.current = null;
    autoScrolling.current = false;
    jumpScrolling.current = true;
    setJumpScroll(scrollRequest.nonce);
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    // Streaming layout updates can interrupt a smooth jump before it reaches the row.
    row.scrollIntoView({ behavior: "auto", block: "center" });
    row.animate(
      reducedMotion
        ? [{ backgroundColor: "var(--muted)" }, { backgroundColor: "var(--muted)" }]
        : [
            { backgroundColor: "transparent" },
            { backgroundColor: "var(--muted)" },
            { backgroundColor: "transparent" },
          ],
      { duration: 1200 },
    );
    onScrollRequestHandled();
  }, [scrollRequest, scrollRef, onScrollRequestHandled, lineOf]);
  useLayoutEffect(scrollToRequestedMessage, [messages, scrollToRequestedMessage]);

  const pageNearEnd = useCallback(() => {
    const element = scrollRef.current;
    if (!element || !onLoadNewer || jumpScrolling.current || scrollRequest) return;
    if (element.scrollHeight - element.scrollTop < 2 * element.clientHeight) {
      following.current = false;
      void onLoadNewer();
    }
  }, [scrollRef, onLoadNewer, scrollRequest]);
  useEffect(() => {
    if (jumpScroll === null) pageNearEnd();
  }, [jumpScroll, pageNearEnd]);

  const followedRequest = useRef(followRequest);
  useLayoutEffect(() => {
    if (followedRequest.current === followRequest) return;
    followedRequest.current = followRequest;
    const before = onShowLatest?.() ?? messages;
    messagesBeforeReply.current = new Set(before.map((message) => message.id));
    heldAt.current = null;
    snapToEnd();
  }, [followRequest, messages, snapToEnd, onShowLatest]);

  const scrollPaddingTopRef = useRef<{
    element: HTMLDivElement;
    width: number;
    value: number;
  } | null>(null);
  useLayoutEffect(() => {
    const element = scrollRef.current;
    const replyRow =
      element && following.current
        ? firstReplyRow(element, messages, messagesBeforeReply.current)
        : null;
    let scrollPaddingTop = 0;
    if (element && replyRow) {
      const width = element.clientWidth;
      if (
        scrollPaddingTopRef.current?.element === element &&
        scrollPaddingTopRef.current.width === width
      ) {
        scrollPaddingTop = scrollPaddingTopRef.current.value;
      } else {
        scrollPaddingTop = Number.parseFloat(getComputedStyle(element).scrollPaddingTop) || 0;
        scrollPaddingTopRef.current = { element, width, value: scrollPaddingTop };
      }
    }
    const replyTop =
      element && replyRow ? replyStartScrollTop(element, replyRow, scrollPaddingTop) : null;
    if (element && replyTop !== null) {
      // The reply no longer fits: hold its first line at the top and let the reader scroll on.
      following.current = false;
      messagesBeforeReply.current = null;
      autoScrolling.current = false;
      setAtEnd(false);
      element.scrollTo({ top: replyTop, behavior: "auto" });
      heldAt.current = element.scrollTop;
    } else if (following.current) {
      snapToEnd();
      // A finished reply that fit leaves later messages to follow to the end as before.
      if (replyRow && !running) messagesBeforeReply.current = null;
    }
    // Content can grow below a reader who is not following without any scroll event.
    else if (element) {
      setAtEnd(
        transcriptIsNearEnd(element) && !isHeld(element, heldAt.current) && !wheelHold.current,
      );
    }
  }, [messages, running, showTail, scrollRef, snapToEnd]);

  const showJump = wheelHeld || !atEnd;

  const loadOlder = useCallback(() => {
    const wasFollowing = following.current;
    // Prepend must not race the messages-driven snap-to-end follow path.
    following.current = false;
    autoScrolling.current = false;
    const pending = onLoadOlder();
    if (!pending) return;
    return Promise.resolve(pending).catch((error) => {
      const element = scrollRef.current;
      if (wasFollowing && element && transcriptIsNearEnd(element)) {
        following.current = true;
        setAtEnd(true);
      }
      throw error;
    });
  }, [onLoadOlder, scrollRef]);

  function pauseFollowing(scrollTop: number) {
    previewWheelTop.current = null;
    lastScrollTop.current = scrollTop;
    autoScrolling.current = false;
    following.current = false;
    messagesBeforeReply.current = null;
    heldAt.current = null;
  }

  function releaseWheelHold() {
    wheelDown.current = false;
    if (!wheelHold.current) return;
    wheelHold.current = false;
    setWheelHeld(false);
  }

  function holdForWheel(scrollTop: number) {
    pauseFollowing(scrollTop);
    wheelDown.current = false;
    if (wheelHold.current) return;
    wheelHold.current = true;
    setWheelHeld(true);
  }

  const scrollHandlers: Pick<
    ComponentProps<"div">,
    | "onPointerDown"
    | "onTouchStart"
    | "onTouchEnd"
    | "onScrollEnd"
    | "onWheel"
    | "onScrollCapture"
    | "onScroll"
  > = {
    onPointerDown: (event) => {
      // A native scrollbar drag on a Page preview scrolls only the preview.
      if (event.target instanceof Element && event.target.matches(PAGE_PREVIEW_SCROLL)) return;
      pauseFollowing(event.currentTarget.scrollTop);
    },
    onTouchStart: (event) => {
      touchScrollTop.current = event.currentTarget.scrollTop;
      pauseFollowing(event.currentTarget.scrollTop);
    },
    onTouchEnd: (event) => {
      // Reply swipes have no scrollend. Leave scrolling to the element that consumed it.
      if (event.touches.length === 0 && touchScrollTop.current === event.currentTarget.scrollTop)
        followIfNearEnd();
    },
    onScrollEnd: () => {
      previewWheelTop.current = null;
      const element = scrollRef.current;
      if (wheelHold.current) {
        const gap = element ? element.scrollHeight - element.scrollTop - element.clientHeight : 0;
        if (gap >= 2) wheelDown.current = false;
        if (jumpScrolling.current) endJumpScroll();
        return;
      }
      followIfNearEnd();
      if (jumpScrolling.current) endJumpScroll();
    },
    onWheel: (event) => {
      previewWheelTop.current = null;
      if (event.deltaY > 0) {
        wheelDown.current = true;
        return;
      }
      if (event.deltaY === 0) return;
      const top = event.currentTarget.scrollTop;
      if (event.target instanceof Element && event.target.closest(PAGE_PREVIEW_SCROLL)) {
        // The preview may take this wheel, and a passive wheel event can arrive after the
        // browser has moved either one. Hold only once the chat itself moves up.
        previewWheelTop.current = lastScrollTop.current ?? top;
        return;
      }
      holdForWheel(top);
    },
    onScrollCapture: (event) => {
      touchScrollTop.current = null;
      const wheelTop = previewWheelTop.current;
      if (
        wheelTop !== null &&
        event.currentTarget.scrollTop >= wheelTop &&
        event.target instanceof Element &&
        event.target.matches(PAGE_PREVIEW_SCROLL)
      ) {
        // The preview took the wheel, so a later layout shift in the chat is not the reader.
        previewWheelTop.current = null;
      }
    },
    onScroll: (event) => {
      const top = event.currentTarget.scrollTop;
      const scrolledDown = transcriptMovedDown(lastScrollTop.current, top);
      const wheelTop = previewWheelTop.current;
      if (wheelTop !== null && top < wheelTop) holdForWheel(top);
      else {
        lastScrollTop.current = top;
        previewWheelTop.current = null;
      }
      const element = event.currentTarget;
      const gap = element.scrollHeight - top - element.clientHeight;
      if (
        wheelHold.current &&
        wheelDown.current &&
        scrolledDown &&
        gap < 2 &&
        !jumpScrolling.current &&
        !autoScrolling.current
      ) {
        releaseWheelHold();
      }
      const nearEnd = transcriptIsNearEnd(element);
      const held = isHeld(element, heldAt.current);
      setAtEnd(nearEnd && !held && !wheelHold.current);
      // A jump scroll owns the viewport until its animation settles; its
      // own near-end crossings must not re-arm tail-following.
      if (jumpScrolling.current || held) return;
      if (onLoadNewer) {
        pageNearEnd();
        return;
      }
      // A wheel hold stays off through anchoring and the near-end band.
      if (wheelHold.current) return;
      if (nearEnd) {
        if (scrolledDown) following.current = true;
        if (autoScrolling.current) {
          autoScrolling.current = false;
          setAutoScrollFallback(null);
        }
      } else if (!autoScrolling.current) {
        following.current = false;
      }
    },
  };

  return {
    showJump,
    followIfNearEnd,
    jumpToLatest,
    loadOlder,
    scrollToRequestedMessage,
    scrollHandlers,
  };
}

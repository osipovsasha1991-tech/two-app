"use client";

import { useCallback, useEffect, useId, useRef, type MouseEvent, type ReactNode } from "react";

type AppDialogProps = {
  title: string;
  description?: string;
  children: ReactNode;
  onClose: () => void;
  closeDisabled?: boolean;
  fullScreen?: boolean;
  stickyHeader?: boolean;
  showCloseButton?: boolean;
  closeButtonLabel?: string;
};

const activeDialogHistoryIds = new Set<string>();

export default function AppDialog({ title, description, children, onClose, closeDisabled = false, fullScreen = false, stickyHeader = true, showCloseButton = true, closeButtonLabel = "Закрыть окно" }: AppDialogProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const headerRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const header = headerRef.current;
    const dialog = dialogRef.current;
    if (!stickyHeader || !dialog || !header) return;
    // Leave room for the label when native validation scrolls to the first invalid input.
    const measure = () => { dialog.style.scrollPaddingTop = (header.offsetHeight + 36) + "px"; };
    const observer = new ResizeObserver(measure);
    observer.observe(header);
    measure();
    // Some mobile browsers ignore scroll-padding when they focus an invalid field.
    let frame = 0;
    function revealInvalid(event: Event) {
      const field = event.target;
      if (frame || !(field instanceof HTMLElement)) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        if (!dialog || !header || !dialog.contains(field)) return;
        const top = field.getBoundingClientRect().top - 32;
        const visibleTop = header.getBoundingClientRect().bottom + 4;
        if (top < visibleTop) dialog.scrollBy({ top: top - visibleTop, behavior: "instant" });
      });
    }
    dialog.addEventListener("invalid", revealInvalid, true);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      dialog.removeEventListener("invalid", revealInvalid, true);
      dialog.style.removeProperty("scroll-padding-top");
    };
  }, [stickyHeader]);
  const onCloseRef = useRef(onClose);
  const closeDisabledRef = useRef(closeDisabled);
  const closedByHistoryRef = useRef(false);
  const dialogId = useId();
  const historyIdRef = useRef<string | null>(null);
  const titleId = `${dialogId}-title`;
  const descriptionId = `${dialogId}-description`;

  useEffect(() => {
    closeDisabledRef.current = closeDisabled;
  }, [closeDisabled]);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  const dismissDialog = useCallback(() => {
    if (closeDisabledRef.current) return;
    const state = window.history.state;
    const stack = state && typeof state === "object" && Array.isArray((state as Record<string, unknown>).__twoDialogStack)
      ? (state as Record<string, unknown>).__twoDialogStack as string[]
      : [];
    const historyId = historyIdRef.current;
    const shouldPopHistory = historyId !== null && stack.at(-1) === historyId;
    closedByHistoryRef.current = true;
    onCloseRef.current();
    if (shouldPopHistory) {
      window.setTimeout(() => {
        const currentState = window.history.state;
        const currentStack = currentState && typeof currentState === "object" && Array.isArray((currentState as Record<string, unknown>).__twoDialogStack)
          ? (currentState as Record<string, unknown>).__twoDialogStack as string[]
          : [];
        if (currentStack.at(-1) === historyId) window.history.back();
      }, 0);
    }
  }, []);

  useEffect(() => {
    const historyId = historyIdRef.current ??= `${dialogId}:${crypto.randomUUID()}`;
    const readStack = (state: unknown): string[] => {
      if (!state || typeof state !== "object") return [];
      const stack = (state as Record<string, unknown>).__twoDialogStack;
      return Array.isArray(stack) ? stack.filter((item): item is string => typeof item === "string") : [];
    };
    const stateWithStack = (state: unknown, stack: string[]) => ({
      ...(state && typeof state === "object" ? state as Record<string, unknown> : {}),
      __twoDialogStack: stack,
    });
    const currentStack = readStack(window.history.state);
    const openingState = window.history.state;
    const openingUrl = window.location.href;
    const markerAlreadyPresent = currentStack.includes(historyId);
    const dialogState = markerAlreadyPresent ? openingState : stateWithStack(openingState, [...currentStack, historyId]);
    if (!markerAlreadyPresent) window.history.pushState(dialogState, "", openingUrl);
    activeDialogHistoryIds.add(historyId);

    function onPopState(event: PopStateEvent) {
      const nextStack = readStack(event.state);
      if (nextStack.includes(historyId)) return;
      if (closeDisabledRef.current) {
        event.stopImmediatePropagation();
        window.history.pushState(dialogState, "", openingUrl);
        return;
      }
      closedByHistoryRef.current = true;
      onCloseRef.current();
    }

    window.addEventListener("popstate", onPopState, true);
    return () => {
      window.removeEventListener("popstate", onPopState, true);
      activeDialogHistoryIds.delete(historyId);
      queueMicrotask(() => {
        if (activeDialogHistoryIds.has(historyId)) return;
        const remaining = readStack(window.history.state);
        if (!closedByHistoryRef.current && remaining.includes(historyId)) {
          if (remaining.at(-1) === historyId) window.history.back();
          else window.history.replaceState(stateWithStack(window.history.state, remaining.filter((id) => id !== historyId)), "", window.location.href);
        }
      });
    };
  }, [dialogId]);

  useEffect(() => {
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    dialogRef.current?.focus();

    function requestClose() {
      if (closeDisabledRef.current) return;
      dismissDialog();
    }

    function onKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented || Array.from(activeDialogHistoryIds).at(-1) !== historyIdRef.current) return;
      if (event.key === "Escape" && !closeDisabled) {
        event.preventDefault();
        requestClose();
        return;
      }
      if (event.key !== "Tab" || !dialogRef.current) return;
      const focusable = [...dialogRef.current.querySelectorAll<HTMLElement>(
        'button:not(:disabled), a[href], input:not(:disabled), textarea:not(:disabled), select:not(:disabled), [tabindex]:not([tabindex="-1"])'
      )].filter((element) => element.offsetParent !== null);
      if (!focusable.length) {
        event.preventDefault();
        dialogRef.current.focus();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }

    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.body.style.overflow = previousOverflow;
      previousFocus?.focus();
    };
  }, [closeDisabled, dialogId, dismissDialog]);

  function closeOnBackdrop(event: MouseEvent<HTMLDivElement>) {
    if (!closeDisabled && event.target === event.currentTarget) {
      dismissDialog();
    }
  }

  return (
    <div className={`two-dialog-backdrop fixed inset-0 z-50 flex justify-center bg-[#17251e]/45 ${fullScreen ? "items-stretch p-0 pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] sm:items-center sm:p-4" : "items-end p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:items-center sm:p-6"}`} onMouseDown={closeOnBackdrop}>
      <div ref={dialogRef} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={description ? descriptionId : undefined} className={`two-dialog ${fullScreen ? "two-dialog--fullscreen h-[calc(100dvh-env(safe-area-inset-top)-env(safe-area-inset-bottom))] max-h-[calc(100dvh-env(safe-area-inset-top)-env(safe-area-inset-bottom))] max-w-none rounded-none p-4 sm:h-[92dvh] sm:max-h-[92dvh] sm:w-full sm:max-w-5xl sm:rounded-[1.75rem] sm:p-6" : "max-h-[min(90dvh,720px)] max-w-md rounded-[1.75rem] p-4 sm:p-5"} w-full overflow-y-auto border border-white/60 bg-[var(--paper)] text-[var(--ink)] shadow-2xl outline-none`}>
        <div ref={headerRef} className={stickyHeader ? "sticky top-0 z-10 -mx-4 bg-[var(--paper)] px-4 pb-3 pt-2 sm:-mx-5 sm:px-5" : ""}>
          <p className="mb-3 text-[10px] font-semibold tracking-[0.24em] text-[var(--gold)]">TWO</p>
          <div className="flex items-start justify-between gap-3">
            <h2 id={titleId} className="min-w-0 font-serif text-2xl">{title}</h2>
            {showCloseButton && <button type="button" disabled={closeDisabled} onClick={dismissDialog} aria-label={closeButtonLabel} className="-mr-2 flex size-11 shrink-0 items-center justify-center rounded-full border border-[var(--line)] text-xl text-[var(--muted)] hover:bg-[var(--ivory)] disabled:opacity-50">×</button>}
          </div>
          {description && <p id={descriptionId} className="mt-3 text-sm leading-6 text-[var(--muted)]">{description}</p>}
        </div>
        <div className={stickyHeader ? "mt-3" : "mt-6"}>{children}</div>
      </div>
    </div>
  );
}

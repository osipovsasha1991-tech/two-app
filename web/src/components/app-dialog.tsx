"use client";

import { useEffect, useRef, type MouseEvent, type ReactNode } from "react";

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

export default function AppDialog({ title, description, children, onClose, closeDisabled = false, fullScreen = false, stickyHeader = false, showCloseButton = false, closeButtonLabel = "Закрыть окно" }: AppDialogProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    dialogRef.current?.focus();

    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape" && !closeDisabled) {
        event.preventDefault();
        onCloseRef.current();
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
  }, [closeDisabled]);

  function closeOnBackdrop(event: MouseEvent<HTMLDivElement>) {
    if (!closeDisabled && event.target === event.currentTarget) onClose();
  }

  return (
    <div className={`two-dialog-backdrop fixed inset-0 z-50 flex justify-center bg-[#17251e]/45 ${fullScreen ? "items-stretch p-0 sm:items-center sm:p-4" : "items-end p-3 sm:items-center sm:p-6"}`} onMouseDown={closeOnBackdrop}>
      <div ref={dialogRef} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="two-dialog-title" aria-describedby={description ? "two-dialog-description" : undefined} className={`two-dialog ${fullScreen ? "two-dialog--fullscreen h-[100dvh] max-h-[100dvh] max-w-none rounded-none p-4 sm:h-[92dvh] sm:max-h-[92dvh] sm:w-full sm:max-w-5xl sm:rounded-[1.75rem] sm:p-6" : "max-h-[min(90dvh,720px)] max-w-md rounded-[1.75rem] p-4 sm:p-5"} w-full overflow-y-auto border border-white/60 bg-[var(--paper)] text-[var(--ink)] shadow-2xl outline-none`}>
        <div className={stickyHeader ? "sticky -top-4 z-10 -mx-4 -mt-4 bg-[var(--paper)] px-4 pb-3 pt-4 sm:-top-5 sm:-mx-5 sm:-mt-5 sm:px-5 sm:pt-5" : ""}>
          <p className="mb-3 text-[10px] font-semibold tracking-[0.24em] text-[var(--gold)]">TWO</p>
          <div className="flex items-start justify-between gap-3">
            <h2 id="two-dialog-title" className="min-w-0 font-serif text-2xl">{title}</h2>
            {showCloseButton && <button type="button" disabled={closeDisabled} onClick={onClose} aria-label={closeButtonLabel} className="-mr-2 -mt-2 flex size-11 shrink-0 items-center justify-center rounded-full border border-[var(--line)] text-xl text-[var(--muted)] hover:bg-[var(--ivory)] disabled:opacity-50">×</button>}
          </div>
          {description && <p id="two-dialog-description" className="mt-3 text-sm leading-6 text-[var(--muted)]">{description}</p>}
        </div>
        <div className={stickyHeader ? "mt-3" : "mt-6"}>{children}</div>
      </div>
    </div>
  );
}

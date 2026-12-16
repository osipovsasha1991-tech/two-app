"use client";

import { useLayoutEffect } from "react";

// Only this document can decide when it is safe to replace its in-memory state.
// No field values or drafts are copied to storage, the worker or another window.
let pending = 0;
let idleAfter = 0;
const edited = new Set<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>();

export function holdUpdate() {
  pending++;
  return () => {
    pending--;
    // Allow response parsing, subsequent uploads and React commits to settle.
    idleAfter = Date.now() + 1000;
  };
}

export function useUpdateBlocker(busy: boolean) {
  useLayoutEffect(() => {
    if (busy) return holdUpdate();
  }, [busy]);
}

function markFormSaved(form: HTMLFormElement) {
  for (const control of edited) if (control.form === form) edited.delete(control);
}

export function observeActivity() {
  const events = new AbortController();
  const options = { capture: true, signal: events.signal };
  function edit({ target }: Event) {
    if (!(target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement)) return;
    idleAfter = Date.now() + 1200;
    // Navigation selectors are not edits. Uploaders and the composer have their own blockers.
    if (!target.form || target.type === "file" || target.closest(".chat-compose")) return;
    revision++;
    edited.add(target);
  }
  document.addEventListener("input", edit, options);
  document.addEventListener("change", edit, options);
  document.addEventListener("reset", e => {
    if (e.target instanceof HTMLFormElement) markFormSaved(e.target);
  }, options);

  // Cover mutations from inline controls too, including those outside a <form>.
  const original = window.fetch;
  const tracked: typeof fetch = (input, init) => {
    const method = init?.method ?? (input instanceof Request ? input.method : "GET");
    if (/^(GET|HEAD|OPTIONS)$/i.test(method)) return original.call(window, input, init);
    const release = holdUpdate();
    const form = submitting;
    return original.call(window, input, init).then(response => {
      if (response.ok && form && form.revision === revision) markFormSaved(form.target);
      return response;
    }).finally(release);
  };
  let revision = 0;
  let submitting: { target: HTMLFormElement; revision: number } | null = null;
  document.addEventListener("submit", event => {
    if (!(event.target instanceof HTMLFormElement)) return;
    const form = submitting = { target: event.target, revision };
    // Native submit can run a microtask checkpoint between capture and React.
    setTimeout(() => { if (submitting === form) submitting = null; }, 0);
  }, options);
  window.fetch = tracked;
  return () => {
    events.abort();
    if (window.fetch === tracked) window.fetch = original;
    edited.clear();
  };
}

export function updateBlocked() {
  if (pending || Date.now() < idleAfter || document.querySelector('[role="dialog"], dialog[open], [aria-busy="true"]')) return true;
  for (const control of edited) {
    if (!control.isConnected) edited.delete(control);
    else return true;
  }
  return document.activeElement?.matches('[contenteditable="true"], input:not([type="checkbox"]):not([type="radio"]), textarea:not(.chat-compose textarea)') ?? false;
}

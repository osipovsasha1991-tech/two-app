"use client";

import {createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode} from "react";
import AppDialog from "./app-dialog";

type Ask = (action: string, description: string) => Promise<boolean>;
const Confirmation = createContext<Ask | null>(null);

export function useConfirmation() {
  const ask = useContext(Confirmation);
  if (!ask) throw new Error("Missing ConfirmationProvider");
  return ask;
}

export function ConfirmationProvider({children}: {children: ReactNode}) {
  const pending = useRef<((accepted: boolean) => void) | null>(null);
  const [dialog, setDialog] = useState<{action: string; description: string} | null>(null);
  const ask = useCallback<Ask>((action, description) => new Promise<boolean>(resolve => {
    if (pending.current) return resolve(false);
    pending.current = resolve;
    setDialog({action, description});
  }), []);
  useEffect(() => () => {
    pending.current?.(false);
    pending.current = null;
  }, []);
  function finish(accepted: boolean) {
    pending.current?.(accepted);
    pending.current = null;
    setDialog(null);
  }
  return <Confirmation.Provider value={ask}>
    {children}
    {dialog && <div className="two-confirmation">
      <AppDialog title={dialog.action + "?"} description={dialog.description} onClose={() => finish(false)} showCloseButton={false}>
        <div className="grid gap-2 sm:grid-cols-2">
          <button type="button" className="min-h-11 rounded-xl border border-[var(--line)]" onClick={() => finish(false)}>Отмена</button>
          <button data-button-variant={dialog.action.startsWith("Удалить") ? "danger" : "primary"} type="button" className={"min-h-11 rounded-xl px-3 text-white " + (dialog.action.startsWith("Удалить") ? "bg-[var(--color-error)]" : "bg-[var(--forest)]")} onClick={() => finish(true)}>{dialog.action}</button>
        </div>
      </AppDialog>
    </div>}
  </Confirmation.Provider>;
}

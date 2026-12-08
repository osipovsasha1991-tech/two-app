"use client";

import { useEffect, useState } from "react";

type Invite = { code: string; link: string; expiresInDays: number };

export default function InvitePanel() {
  const [invite, setInvite] = useState<Invite | null>(null);
  const [active, setActive] = useState(false);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let mounted = true;
    void fetch("/api/couples/invite", { cache: "no-store" }).then((response) => response.json()).then((result) => { if (mounted) setActive(result.active === true); }).catch(() => undefined);
    return () => { mounted = false; };
  }, []);

  async function createInvite() {
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch("/api/couples/invite", { method: "POST" });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Не удалось создать приглашение.");
      setInvite({ code: result.code, link: result.link, expiresInDays: result.expiresInDays });
      setActive(true);
      setMessage("Новое приглашение создано. Предыдущее приглашение больше не действует.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Не удалось создать приглашение.");
    } finally {
      setBusy(false);
    }
  }

  async function revokeInvite() {
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch("/api/couples/invite", { method: "DELETE" });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Не удалось отозвать приглашение.");
      setInvite(null);
      setActive(false);
      setMessage("Приглашение отозвано. Ранее скопированные ссылки больше не действуют.");
    } catch (error) { setMessage(error instanceof Error ? error.message : "Не удалось отозвать приглашение."); }
    finally { setBusy(false); }
  }

  async function copy(value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setMessage("Скопировано в буфер обмена.");
    } catch {
      setMessage("Не удалось скопировать. Выделите текст и скопируйте вручную.");
    }
  }

  return (
    <section className="mt-8 rounded-2xl border border-[#e4dfd4] bg-white/70 p-5">
      <p className="eyebrow">ПРИГЛАШЕНИЕ</p>
      <h2 className="mt-2 text-xl">Позвать партнёра</h2>
      <p className="mt-2 text-sm text-[#77776f]">Создание нового приглашения отменит предыдущую ссылку и код.</p>
      <button type="button" disabled={busy} onClick={createInvite} className="mt-4 rounded-xl border border-[#29483A] px-4 py-3 text-sm font-medium text-[#29483A] disabled:opacity-60">
        {busy ? "Создаём..." : "Создать новое приглашение"}
      </button>
      {active && <button type="button" disabled={busy} onClick={revokeInvite} className="ml-2 mt-4 rounded-xl border border-[#8b3c30] px-4 py-3 text-sm text-[#8b3c30] disabled:opacity-60">Отозвать приглашение</button>}
      {invite && (
        <div className="mt-4 grid gap-3 rounded-xl bg-[#f7f5ef] p-4">
          <div>
            <p className="text-xs text-[#77776f]">Код · действует {invite.expiresInDays} дней</p>
            <p className="mt-1 break-all font-semibold tracking-[0.2em]">{invite.code}</p>
            <button type="button" onClick={() => copy(invite.code)} className="mt-2 text-sm text-[#29483A] underline">Скопировать код</button>
          </div>
          <div>
            <p className="text-xs text-[#77776f]">Персональная ссылка</p>
            <p className="mt-1 break-all text-sm">{invite.link}</p>
            <button type="button" onClick={() => copy(invite.link)} className="mt-2 text-sm text-[#29483A] underline">Скопировать ссылку</button>
          </div>
        </div>
      )}
      {message && <p role="status" className="mt-3 text-sm text-[#29483A]">{message}</p>}
    </section>
  );
}

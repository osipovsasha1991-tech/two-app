"use client";

import { useEffect, useState } from "react";
import { useParams, useRouter } from "next/navigation";

export default function JoinByLinkPage() {
  const { token } = useParams<{ token: string }>();
  const router = useRouter();
  const [message, setMessage] = useState("Проверяем приглашение…");
  const [busy, setBusy] = useState(true);
  const [authenticated, setAuthenticated] = useState(false);

  useEffect(() => {
    let active = true;
    async function checkSession() {
      const path = `/join/${encodeURIComponent(token)}`;
      try {
        const session = await fetch("/api/auth/me", { cache: "no-store" });
        if (!session.ok) {
          router.replace(`/auth?${new URLSearchParams({ next: path })}`);
          return;
        }
        if (active) {
          setAuthenticated(true);
          setMessage("Приглашение готово. Подтвердите вступление в общее пространство.");
        }
      } catch (error) {
        if (active) setMessage(error instanceof Error ? error.message : "Приглашение недействительно.");
      } finally {
        if (active) setBusy(false);
      }
    }
    checkSession();
    return () => { active = false; };
  }, [router, token]);

  async function acceptInvite() {
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch("/api/couples/join", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Не удалось принять приглашение.");
      router.replace("/space");
      router.refresh();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Приглашение недействительно.");
      setBusy(false);
    }
  }

  return (
    <main className="min-h-screen bg-[var(--color-background)] px-6 py-12 text-[var(--color-text-primary)] flex items-center justify-center">
      <section className="w-full max-w-md rounded-2xl bg-white p-8 text-center shadow-sm">
        <p className="mb-3 text-sm tracking-[0.35em] text-[var(--color-accent)]">TWO</p>
        <h1 className="font-serif text-3xl">Приглашение в общее пространство</h1>
        <p role={busy ? "status" : "alert"} className="my-5 text-sm text-[var(--color-text-secondary)]">{message}</p>
        {!busy && authenticated && <button data-button-variant="primary" onClick={acceptInvite} className="w-full rounded-xl bg-[var(--color-primary)] py-3.5 text-sm font-medium text-white">Принять приглашение</button>}
      </section>
    </main>
  );
}

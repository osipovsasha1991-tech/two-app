"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

export default function VerifyEmailForm({ initialToken, initialNext }: { initialToken: string; initialNext: string }) {
  const router = useRouter();
  const [token] = useState(initialToken);
  const [next] = useState(initialNext);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  async function confirm() {
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch("/api/auth/verify-email", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Не удалось подтвердить email.");
      const query = new URLSearchParams({ verified: "1", next });
      router.replace(`/auth?${query.toString()}`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Не удалось подтвердить email.");
      setBusy(false);
    }
  }

  return (
    <main className="min-h-screen bg-[var(--color-background)] px-6 py-12 text-[var(--color-text-primary)] flex items-center justify-center">
      <section className="w-full max-w-md rounded-2xl bg-white p-8 text-center shadow-sm">
        <p className="mb-3 text-sm tracking-[0.35em] text-[var(--color-accent)]">TWO</p>
        <h1 className="font-serif text-3xl">Подтверждение email</h1>
        <p className="my-5 text-sm text-[var(--color-text-secondary)]">Нажмите кнопку, чтобы подтвердить адрес и перейти ко входу.</p>
        <button data-button-variant="primary" disabled={!token || busy} onClick={confirm} className="w-full rounded-xl bg-[var(--color-primary)] py-3.5 text-sm font-medium text-white disabled:opacity-50">
          {busy ? "Подтверждаем…" : "Подтвердить email"}
        </button>
        {message && <p role="alert" className="mt-4 text-sm text-red-700">{message}</p>}
        {!token && <p className="mt-4 text-sm text-red-700">Ссылка недействительна или в ней нет токена.</p>}
      </section>
    </main>
  );
}

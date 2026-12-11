
"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

export default function ResetPasswordForm({ initialToken }: { initialToken: string }) {
  const router = useRouter();

  const [token] = useState(initialToken);
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [validToken, setValidToken] = useState(Boolean(initialToken));
  const [message, setMessage] = useState(initialToken ? "" : "Ссылка недействительна или устарела. Запроси новое письмо для восстановления пароля.");

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setMessage("");

    if (password.length < 6 || password.length > 72 || new TextEncoder().encode(password).length > 72) {
      setMessage("Пароль должен содержать от 6 до 72 символов и не более 72 байт UTF-8.");
      return;
    }

    if (password !== confirmPassword) {
      setMessage("Пароли не совпадают.");
      return;
    }

    setLoading(true);

    try {
      const response = await fetch("/api/auth/reset-password", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          token,
          password,
        }),
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || "Не удалось изменить пароль.");
      }

      setMessage(
        "Пароль успешно изменён! Сейчас перенаправим тебя на вход."
      );
      setValidToken(false);

      setTimeout(() => {
        router.replace("/auth");
      }, 2000);
    } catch (error) {
      console.error("Ошибка смены пароля TWO:", error);

      setMessage(
        error instanceof Error
          ? error.message
          : "Не удалось изменить пароль. Попробуй ещё раз."
      );
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="min-h-screen bg-[var(--color-background)] px-6 py-12 text-[var(--color-text-primary)]">
      <div className="mx-auto flex min-h-[75vh] max-w-md flex-col justify-center">
        <div className="mb-10 text-center">
          <div className="mb-3 text-sm tracking-[0.35em] text-[var(--color-accent)]">
            TWO
          </div>

          <h1 className="font-serif text-4xl">
            Новый пароль
          </h1>

          <p className="mt-3 text-sm text-[var(--color-text-secondary)]">
            Создай новый пароль для своего пространства TWO.
          </p>
        </div>

        <div className="rounded-2xl bg-white p-6 shadow-sm">
          {validToken ? (
            <form onSubmit={handleSubmit} className="space-y-4">
              <label className="block text-sm">
                Новый пароль

                <input
                  type="password"
                  required
                  minLength={6}
                  maxLength={72}
                  autoComplete="new-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="От 6 до 72 символов"
                  className="mt-2 w-full rounded-xl border border-[var(--color-control-border)] bg-white px-4 py-3 outline-none focus:border-[var(--color-focus-ring)]"
                />
              </label>

              <label className="block text-sm">
                Повтори новый пароль

                <input
                  type="password"
                  required
                  minLength={6}
                  maxLength={72}
                  autoComplete="new-password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Повтори пароль"
                  className="mt-2 w-full rounded-xl border border-[var(--color-control-border)] bg-white px-4 py-3 outline-none focus:border-[var(--color-focus-ring)]"
                />
              </label>

              <button data-button-variant="primary"
                type="submit"
                disabled={loading}
                className="w-full rounded-xl bg-[var(--color-primary)] py-3.5 text-sm text-white transition hover:bg-[var(--color-primary-hover)] disabled:opacity-50"
              >
                {loading ? "Сохраняем..." : "Сохранить новый пароль"}
              </button>
            </form>
          ) : (
            <button data-button-variant="primary"
              type="button"
              onClick={() => router.replace("/auth")}
              className="w-full rounded-xl bg-[var(--color-primary)] py-3.5 text-sm text-white"
            >
              Вернуться ко входу
            </button>
          )}

          {message && (
            <p className="mt-5 rounded-xl bg-[#F4F2EC] p-4 text-sm leading-relaxed">
              {message}
            </p>
          )}
        </div>
      </div>
    </main>
  );
}

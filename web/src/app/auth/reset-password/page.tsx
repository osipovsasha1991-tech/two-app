
"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { supabase } from "@/lib/supabase";

export default function ResetPasswordPage() {
  const router = useRouter();

  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(false);
  const [checking, setChecking] = useState(true);
  const [validSession, setValidSession] = useState(false);

  useEffect(() => {
    let active = true;

    async function checkSession() {
      const { data, error } = await supabase.auth.getSession();

      if (!active) return;

      if (error || !data.session) {
        setMessage(
          "Ссылка недействительна или устарела. Запроси новое письмо для восстановления пароля."
        );
      } else {
        setValidSession(true);
      }

      setChecking(false);
    }

    checkSession();

    return () => {
      active = false;
    };
  }, []);

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setMessage("");

    if (password.length < 6) {
      setMessage("Пароль должен содержать минимум 6 символов.");
      return;
    }

    if (password !== confirmPassword) {
      setMessage("Пароли не совпадают.");
      return;
    }

    setLoading(true);

    try {
      const { error } = await supabase.auth.updateUser({
        password,
      });

      if (error) throw error;

      setMessage("Пароль успешно изменён! Сейчас перенаправим тебя на вход.");

      await supabase.auth.signOut();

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

  if (checking) {
    return (
      <main className="min-h-screen bg-[#F7F5EF] flex items-center justify-center px-6 text-[#263B32]">
        <p className="text-sm text-[#77776F]">
          Проверяем ссылку...
        </p>
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-[#F7F5EF] px-6 py-12 text-[#263B32]">
      <div className="mx-auto flex min-h-[75vh] max-w-md flex-col justify-center">
        <div className="mb-10 text-center">
          <div className="mb-3 text-sm tracking-[0.35em] text-[#A58B58]">
            TWO
          </div>

          <h1 className="font-serif text-4xl">
            Новый пароль
          </h1>

          <p className="mt-3 text-sm text-[#77776F]">
            Создай новый пароль для своего пространства TWO.
          </p>
        </div>

        <div className="rounded-2xl bg-white p-6 shadow-sm">
          {validSession ? (
            <>
              <form onSubmit={handleSubmit} className="space-y-4">
                <label className="block text-sm">
                  Новый пароль

                  <input
                    type="password"
                    required
                    minLength={6}
                    autoComplete="new-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Минимум 6 символов"
                    className="mt-2 w-full rounded-xl border border-[#E7E4DC] bg-white px-4 py-3 outline-none focus:border-[#718477]"
                  />
                </label>

                <label className="block text-sm">
                  Повтори новый пароль

                  <input
                    type="password"
                    required
                    minLength={6}
                    autoComplete="new-password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="Повтори пароль"
                    className="mt-2 w-full rounded-xl border border-[#E7E4DC] bg-white px-4 py-3 outline-none focus:border-[#718477]"
                  />
                </label>

                <button
                  type="submit"
                  disabled={loading}
                  className="w-full rounded-xl bg-[#29483A] py-3.5 text-sm text-white transition hover:bg-[#20392E] disabled:opacity-50"
                >
                  {loading ? "Сохраняем..." : "Сохранить новый пароль"}
                </button>
              </form>
            </>
          ) : (
            <button
              type="button"
              onClick={() => router.replace("/auth")}
              className="w-full rounded-xl bg-[#29483A] py-3.5 text-sm text-white"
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

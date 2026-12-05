
"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { supabase } from "@/lib/supabase";

type Mode = "login" | "signup";

export default function AuthPage() {
  const router = useRouter();

  const [mode, setMode] = useState<Mode>("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(false);
  const [checkingAuth, setCheckingAuth] = useState(true);

  function getNextPath() {
    const params = new URLSearchParams(window.location.search);
    const next = params.get("next");

    if (next && next.startsWith("/") && !next.startsWith("//")) {
      return next;
    }

    return "/";
  }

  async function getUserMembership(userId: string) {
    const { data, error } = await supabase
      .from("couple_members")
      .select("couple_id")
      .eq("user_id", userId)
      .maybeSingle();

    if (error) throw error;

    return data;
  }

  async function goAfterAuth(userId: string) {
    const membership = await getUserMembership(userId);

    if (membership) {
      router.replace("/");
    } else {
      const nextPath = getNextPath();
      router.replace(nextPath === "/" ? "/setup" : nextPath);
    }

    router.refresh();
  }

  useEffect(() => {
    let active = true;

    async function checkExistingSession() {
      try {
        const { data, error } = await supabase.auth.getUser();

        if (!active) return;

        if (error || !data.user) {
          setCheckingAuth(false);
          return;
        }

        const membership = await getUserMembership(data.user.id);

        if (!active) return;

        if (membership) {
          router.replace("/");
        } else {
          const nextPath = getNextPath();
          router.replace(nextPath === "/" ? "/setup" : nextPath);
        }
      } catch (error) {
        console.error("Ошибка проверки сессии TWO:", error);

        if (active) {
          setCheckingAuth(false);
        }
      }
    }

    checkExistingSession();

    return () => {
      active = false;
    };
  }, [router]);

  async function handleForgotPassword() {
    setMessage("");

    const normalizedEmail = email.trim().toLowerCase();

    if (!normalizedEmail) {
      setMessage("Сначала введи свой email.");
      return;
    }

    setLoading(true);

    try {
      const { error } = await supabase.auth.resetPasswordForEmail(
        normalizedEmail,
        {
          redirectTo:
            "https://two-app-production.up.railway.app/auth/reset-password",
        }
      );

      if (error) throw error;

      setMessage(
        "Если аккаунт с таким email существует, мы отправили письмо для восстановления пароля. Проверь почту."
      );
    } catch (error) {
      console.error("Ошибка восстановления пароля TWO:", error);

      setMessage(
        error instanceof Error
          ? error.message
          : "Не удалось отправить письмо. Попробуй ещё раз."
      );
    } finally {
      setLoading(false);
    }
  }

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setMessage("");
    setLoading(true);

    const normalizedEmail = email.trim().toLowerCase();

    try {
      if (mode === "login") {
        const { data, error } = await supabase.auth.signInWithPassword({
          email: normalizedEmail,
          password,
        });

        if (error) {
          throw new Error("Не удалось войти. Проверь email и пароль.");
        }

        if (!data.user) {
          throw new Error("Не удалось получить данные пользователя.");
        }

        await goAfterAuth(data.user.id);
      } else {
        const redirectPath = getNextPath();

        const { data, error } = await supabase.auth.signUp({
          email: normalizedEmail,
          password,
          options: {
            emailRedirectTo:
              `https://two-app-production.up.railway.app/auth?next=${encodeURIComponent(redirectPath)}`,
          },
        });

        if (error) {
          throw error;
        }

        if (data.session && data.user) {
          await goAfterAuth(data.user.id);
        } else {
          setMessage(
            "Если регистрация прошла успешно, мы отправили письмо для подтверждения email. Проверь почту и перейди по ссылке."
          );
        }
      }
    } catch (error) {
      console.error("Ошибка авторизации TWO:", error);

      setMessage(
        error instanceof Error
          ? error.message
          : "Что-то пошло не так. Попробуй ещё раз."
      );
    } finally {
      setLoading(false);
    }
  }

  if (checkingAuth) {
    return (
      <main className="min-h-screen bg-[#F7F5EF] flex items-center justify-center px-6 text-[#263B32]">
        <p className="text-sm text-[#77776F]">
          Проверяем авторизацию...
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
            Пространство для вас двоих
          </h1>

          <p className="mt-3 text-sm text-[#77776F]">
            Ваши планы, фотографии и общие воспоминания — в одном месте.
          </p>
        </div>

        <div className="rounded-2xl bg-white p-6 shadow-sm">
          <div className="mb-6 grid grid-cols-2 rounded-xl bg-[#F4F2EC] p-1">
            <button
              type="button"
              onClick={() => {
                setMode("login");
                setMessage("");
                setPassword("");
              }}
              className={`rounded-lg py-3 text-sm transition ${
                mode === "login"
                  ? "bg-white text-[#29483A] shadow-sm"
                  : "text-[#77776F]"
              }`}
            >
              Войти
            </button>

            <button
              type="button"
              onClick={() => {
                setMode("signup");
                setMessage("");
                setPassword("");
              }}
              className={`rounded-lg py-3 text-sm transition ${
                mode === "signup"
                  ? "bg-white text-[#29483A] shadow-sm"
                  : "text-[#77776F]"
              }`}
            >
              Регистрация
            </button>
          </div>

          <h2 className="mb-2 font-serif text-2xl">
            {mode === "login" ? "С возвращением!" : "Создадим аккаунт"}
          </h2>

          <p className="mb-6 text-sm text-[#77776F]">
            {mode === "login"
              ? "Войди, чтобы вернуться в ваше пространство."
              : "Создай аккаунт, чтобы начать пользоваться TWO."}
          </p>

          <form onSubmit={handleSubmit} className="space-y-4">
            <label className="block text-sm">
              Email

              <input
                type="email"
                required
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
                className="mt-2 w-full rounded-xl border border-[#E7E4DC] bg-white px-4 py-3 outline-none focus:border-[#718477]"
              />
            </label>

            <label className="block text-sm">
              Пароль

              <input
                type="password"
                required
                minLength={6}
                autoComplete={
                  mode === "login" ? "current-password" : "new-password"
                }
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={
                  mode === "login" ? "Введи пароль" : "Минимум 6 символов"
                }
                className="mt-2 w-full rounded-xl border border-[#E7E4DC] bg-white px-4 py-3 outline-none focus:border-[#718477]"
              />
            </label>

            {mode === "login" && (
              <div className="text-right">
                <button
                  type="button"
                  onClick={handleForgotPassword}
                  disabled={loading}
                  className="text-sm text-[#718477] hover:text-[#29483A] disabled:opacity-50"
                >
                  Забыли пароль?
                </button>
              </div>
            )}

            <button
              type="submit"
              disabled={loading}
              className="w-full rounded-xl bg-[#29483A] py-3.5 text-sm text-white transition hover:bg-[#20392E] disabled:opacity-50"
            >
              {loading
                ? "Подожди..."
                : mode === "login"
                  ? "Войти"
                  : "Создать аккаунт"}
            </button>
          </form>

          {message && (
            <p className="mt-5 rounded-xl bg-[#F4F2EC] p-4 text-sm leading-relaxed">
              {message}
            </p>
          )}
        </div>

        <p className="mt-6 text-center text-xs text-[#8A8981]">
          Личное пространство, созданное для двоих.
        </p>
      </div>
    </main>
  );
}

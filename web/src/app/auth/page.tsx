
"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { supabase } from "@/lib/supabase";

type Step = "email" | "choice" | "password";
type Mode = "login" | "signup";

export default function AuthPage() {
  const router = useRouter();

  const [step, setStep] = useState<Step>("email");
  const [mode, setMode] = useState<Mode>("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(false);
  const [checkingAuth, setCheckingAuth] = useState(true);

  function getNextPath() {
    const next = new URLSearchParams(window.location.search).get("next");

    if (next && next.startsWith("/") && !next.startsWith("//")) {
      return next;
    }

    return "/";
  }

  async function goAfterAuth(userId: string) {
    const { data, error } = await supabase
      .from("couple_members")
      .select("couple_id")
      .eq("user_id", userId)
      .maybeSingle();

    if (error) throw error;

    if (data) {
      router.replace("/");
    } else {
      const next = getNextPath();
      router.replace(next === "/" ? "/setup" : next);
    }

    router.refresh();
  }

  useEffect(() => {
    let active = true;

    async function checkSession() {
      try {
        const { data, error } = await supabase.auth.getUser();

        if (!active) return;

        if (error || !data.user) {
          setCheckingAuth(false);
          return;
        }

        await goAfterAuth(data.user.id);
      } catch (error) {
        console.error("Ошибка проверки сессии TWO:", error);
        if (active) setCheckingAuth(false);
      }
    }

    checkSession();

    return () => {
      active = false;
    };
  }, []);

  function continueWithEmail(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setMessage("");
    setStep("choice");
  }

  function chooseMode(selectedMode: Mode) {
    setMode(selectedMode);
    setPassword("");
    setMessage("");
    setStep("password");
  }

  async function handleForgotPassword() {
    setMessage("");

    if (!email.trim()) {
      setMessage("Сначала введи email.");
      return;
    }

    setLoading(true);

    try {
      const { error } = await supabase.auth.resetPasswordForEmail(
        email.trim().toLowerCase(),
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
          throw new Error("Не удалось получить данные аккаунта.");
        }

        await goAfterAuth(data.user.id);
      } else {
        const { data, error } = await supabase.auth.signUp({
          email: normalizedEmail,
          password,
          options: {
            emailRedirectTo:
              `https://two-app-production.up.railway.app/auth?next=${encodeURIComponent(getNextPath())}`,
          },
        });

        if (error) throw error;

        if (data.session && data.user) {
          await goAfterAuth(data.user.id);
        } else {
          setMessage(
            "Мы отправили письмо для подтверждения email. Проверь почту и перейди по ссылке."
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
          {step === "email" && (
            <>
              <h2 className="mb-2 font-serif text-2xl">
                Начнём с email
              </h2>

              <p className="mb-6 text-sm text-[#77776F]">
                Введи свою почту, чтобы продолжить.
              </p>

              <form onSubmit={continueWithEmail} className="space-y-4">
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

                <button
                  type="submit"
                  className="w-full rounded-xl bg-[#29483A] py-3.5 text-sm text-white transition hover:bg-[#20392E]"
                >
                  Продолжить
                </button>
              </form>
            </>
          )}

          {step === "choice" && (
            <>
              <h2 className="mb-2 font-serif text-2xl">
                Рады тебя видеть
              </h2>

              <p className="mb-2 text-sm text-[#77776F]">
                Продолжаем с адресом:
              </p>

              <p className="mb-6 break-all text-sm font-medium">
                {email}
              </p>

              <div className="space-y-3">
                <button
                  type="button"
                  onClick={() => chooseMode("login")}
                  className="w-full rounded-xl bg-[#29483A] py-3.5 text-sm text-white"
                >
                  У меня уже есть аккаунт
                </button>

                <button
                  type="button"
                  onClick={() => chooseMode("signup")}
                  className="w-full rounded-xl border border-[#E7E4DC] py-3.5 text-sm text-[#29483A]"
                >
                  Я впервые в TWO
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setStep("email");
                    setMessage("");
                  }}
                  className="w-full py-2 text-sm text-[#77776F]"
                >
                  Изменить email
                </button>
              </div>
            </>
          )}

          {step === "password" && (
            <>
              <h2 className="mb-2 font-serif text-2xl">
                {mode === "login" ? "С возвращением!" : "Создадим аккаунт"}
              </h2>

              <p className="mb-6 break-all text-sm text-[#77776F]">
                {email}
              </p>

              <form onSubmit={handleSubmit} className="space-y-4">
                <label className="block text-sm">
                  {mode === "login" ? "Пароль" : "Придумай пароль"}

                  <input
                    type="password"
                    required
                    minLength={6}
                    autoComplete={
                      mode === "login" ? "current-password" : "new-password"
                    }
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Минимум 6 символов"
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
                  className="w-full rounded-xl bg-[#29483A] py-3.5 text-sm text-white disabled:opacity-50"
                >
                  {loading
                    ? "Подожди..."
                    : mode === "login"
                      ? "Войти"
                      : "Создать аккаунт"}
                </button>
              </form>

              <button
                type="button"
                onClick={() => {
                  setStep("choice");
                  setPassword("");
                  setMessage("");
                }}
                className="mt-4 w-full py-2 text-sm text-[#77776F]"
              >
                Назад
              </button>
            </>
          )}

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

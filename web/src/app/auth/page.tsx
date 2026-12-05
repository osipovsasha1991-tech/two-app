
"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { supabase } from "@/lib/supabase";

type Step = "email" | "password";

export default function AuthPage() {
  const router = useRouter();

  const [step, setStep] = useState<Step>("email");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [isExistingUser, setIsExistingUser] = useState(false);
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

  function goAfterAuth(userId: string) {
    return getUserMembership(userId).then((membership) => {
      if (membership) {
        router.replace("/");
      } else {
        const nextPath = getNextPath();
        router.replace(nextPath === "/" ? "/setup" : nextPath);
      }

      router.refresh();
    });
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

  async function handleEmailSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();

    setMessage("");
    setLoading(true);

    try {
      const normalizedEmail = email.trim().toLowerCase();

      const response = await fetch("/api/auth/check-email", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ email: normalizedEmail }),
      });

      const result = await response.json();

      if (!response.ok) {
        throw new Error(result.error || "Не удалось проверить email.");
      }

      setEmail(normalizedEmail);
      setIsExistingUser(result.exists);
      setPassword("");
      setStep("password");
    } catch (error) {
      console.error("Ошибка проверки email TWO:", error);

      setMessage(
        error instanceof Error
          ? error.message
          : "Не удалось проверить email. Попробуй ещё раз."
      );
    } finally {
      setLoading(false);
    }
  }

  async function handlePasswordSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();

    setMessage("");
    setLoading(true);

    try {
      if (isExistingUser) {
        const { data, error } = await supabase.auth.signInWithPassword({
          email,
          password,
        });

        if (error) throw error;

        if (!data.user) {
          throw new Error("Не удалось получить данные пользователя.");
        }

        await goAfterAuth(data.user.id);
      } else {
        const redirectPath = getNextPath();

        const { data, error } = await supabase.auth.signUp({
          email,
          password,
          options: {
  emailRedirectTo: `https://two-app-production.up.railway.app/auth?next=${encodeURIComponent(redirectPath)}`,
},
        });

        if (error) throw error;

        if (data.session) {
          if (data.user) {
            await goAfterAuth(data.user.id);
          }
        } else {
          setMessage(
            "Почти готово! Мы отправили письмо для подтверждения email. Перейди по ссылке в письме, чтобы активировать аккаунт."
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
          {step === "email" ? (
            <>
              <h2 className="mb-2 font-serif text-2xl">
                Добро пожаловать в TWO
              </h2>

              <p className="mb-6 text-sm text-[#77776F]">
                Введи свою почту, чтобы продолжить.
              </p>

              <form onSubmit={handleEmailSubmit} className="space-y-4">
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
                  disabled={loading}
                  className="w-full rounded-xl bg-[#29483A] py-3.5 text-sm text-white transition hover:bg-[#20392E] disabled:opacity-50"
                >
                  {loading ? "Проверяем..." : "Продолжить"}
                </button>
              </form>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={() => {
                  setStep("email");
                  setPassword("");
                  setMessage("");
                }}
                className="mb-5 text-sm text-[#77776F] hover:text-[#29483A]"
              >
                ← Изменить email
              </button>

              <h2 className="mb-2 font-serif text-2xl">
                {isExistingUser ? "С возвращением!" : "Создадим аккаунт"}
              </h2>

              <p className="mb-2 text-sm text-[#77776F]">
                {email}
              </p>

              <p className="mb-6 text-sm text-[#77776F]">
                {isExistingUser
                  ? "Введи пароль для входа."
                  : "Придумай пароль для регистрации."}
              </p>

              <form onSubmit={handlePasswordSubmit} className="space-y-4">
                <label className="block text-sm">
                  Пароль

                  <input
                    type="password"
                    required
                    minLength={6}
                    autoComplete={
                      isExistingUser ? "current-password" : "new-password"
                    }
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder={
                      isExistingUser
                        ? "Введи пароль"
                        : "Минимум 6 символов"
                    }
                    className="mt-2 w-full rounded-xl border border-[#E7E4DC] bg-white px-4 py-3 outline-none focus:border-[#718477]"
                  />
                </label>

                <button
                  type="submit"
                  disabled={loading}
                  className="w-full rounded-xl bg-[#29483A] py-3.5 text-sm text-white transition hover:bg-[#20392E] disabled:opacity-50"
                >
                  {loading
                    ? "Подожди..."
                    : isExistingUser
                      ? "Войти"
                      : "Создать аккаунт"}
                </button>
              </form>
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

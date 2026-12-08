
"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { getEmailAuthMode } from "@/lib/auth-flow-core.mjs";

type Step = "email" | "password";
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
  const [canResend, setCanResend] = useState(false);

  const getNextPath = useCallback(() => {
    const next = new URLSearchParams(window.location.search).get("next");

    if (!next || !next.startsWith("/") || next.startsWith("//")) return "/";
    try {
      const parsed = new URL(next, window.location.origin);
      return parsed.origin === window.location.origin ? `${parsed.pathname}${parsed.search}${parsed.hash}` : "/";
    } catch { return "/"; }
  }, []);

  const goAfterAuth = useCallback(async () => {
    const response = await fetch("/api/couples/mine", {
      cache: "no-store",
    });

    if (!response.ok) {
      throw new Error("Не удалось проверить общее пространство.");
    }

    const data = await response.json();

    const next = getNextPath();
    if (next.startsWith("/join/")) {
      router.replace(next);
    } else if (data.couple) {
      router.replace("/space");
    } else {
      router.replace(next === "/" ? "/setup" : next);
    }

    router.refresh();
  }, [getNextPath, router]);

  useEffect(() => {
    let active = true;

    async function checkSession() {
      try {
        const verified = new URLSearchParams(
          window.location.search
        ).get("verified");

        if (verified === "1") {
          setMessage(
            "Email подтверждён! Теперь войди в аккаунт, используя свой пароль."
          );
          setMode("login");
          setStep("email");
        }

        const response = await fetch("/api/auth/me", {
          cache: "no-store",
        });

        if (!active) return;

        if (!response.ok) {
          setCheckingAuth(false);
          return;
        }

        await goAfterAuth();
      } catch (error) {
        console.error("Ошибка проверки сессии TWO:", error);

        if (active) {
          setCheckingAuth(false);
        }
      }
    }

    checkSession();

    return () => {
      active = false;
    };
  }, [goAfterAuth]);

  async function continueWithEmail(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const normalizedEmail = email.trim().toLowerCase();
    setEmail(normalizedEmail);
    setPassword("");
    setMessage("");
    setCanResend(false);
    setLoading(true);

    try {
      const response = await fetch("/api/auth/check-email", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: normalizedEmail }),
        cache: "no-store",
      });
      const result = await response.json();
      const nextMode = getEmailAuthMode(result?.accountExists);

      if (!response.ok || !nextMode) {
        throw new Error(result.error || "Не удалось проверить email. Попробуйте ещё раз.");
      }

      setMode(nextMode);
      setStep("password");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Не удалось проверить email. Попробуйте ещё раз.");
    } finally {
      setLoading(false);
    }
  }

  async function handleForgotPassword() {
    setMessage("");
    setLoading(true);

    try {
      const response = await fetch("/api/auth/forgot-password", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          email: email.trim().toLowerCase(),
        }),
      });

      const result = await response.json();

      if (!response.ok) {
        throw new Error(
          result.error || "Не удалось отправить письмо."
        );
      }

      setMessage(
        "Если аккаунт с таким email существует, письмо для восстановления пароля отправлено. Проверь почту."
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

  async function handleResendVerification() {
    setLoading(true);
    setMessage("");

    try {
      const response = await fetch("/api/auth/resend-verification", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          email: email.trim().toLowerCase(),
          next: getNextPath(),
        }),
      });

      const result = await response.json();

      if (!response.ok) {
        throw new Error(
          result.error || "Не удалось отправить письмо."
        );
      }

      setMessage(
        result.message ||
          "Если аккаунт ожидает подтверждения, письмо отправлено повторно. Проверь почту."
      );
    } catch (error) {
      setMessage(
        error instanceof Error
          ? error.message
          : "Не удалось отправить письмо. Попробуй ещё раз."
      );
    } finally {
      setLoading(false);
    }
  }

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setMessage("");
    setLoading(true);

    const normalizedEmail = email.trim().toLowerCase();

    try {
      if (mode === "login") {
        const response = await fetch("/api/auth/login", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            email: normalizedEmail,
            password,
          }),
        });

        const result = await response.json();

        if (!response.ok) {
          if (response.status === 401) setCanResend(true);
          throw new Error(
            result.error || "Не удалось войти. Проверь email и пароль."
          );
        }

        await goAfterAuth();
      } else {
        const next = getNextPath();
        const registerUrl = new URL("/api/auth/register", window.location.origin);
        registerUrl.searchParams.set("next", next);
        const response = await fetch(registerUrl.toString(), {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            email: normalizedEmail,
            password,
          }),
        });

        const result = await response.json();

        if (!response.ok) {
          throw new Error(
            result.error || "Не удалось создать аккаунт."
          );
        }

        setCanResend(true);
        setMessage(
          result.message ||
            "Аккаунт создан! Мы отправили письмо для подтверждения email. Проверь почту и перейди по ссылке из письма."
        );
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

  const isEmailMessage =
    message.startsWith("Мы отправили письмо") ||
    message.startsWith("Если аккаунт") ||
    message.startsWith("Аккаунт создан") ||
    message.startsWith("Email подтверждён");

  const modalTitle = isEmailMessage
    ? "Проверь почту"
    : "Сообщение TWO";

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
              <h2 className="mb-2 font-serif text-2xl">Продолжить с email</h2>

              <form onSubmit={continueWithEmail} className="space-y-4">
                <label className="block text-sm">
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
                  className="w-full rounded-xl bg-[#29483A] py-3.5 text-sm font-medium !text-white transition hover:bg-[#20392E] disabled:opacity-50"
                >
                  {loading ? "Продолжаем..." : "Продолжить"}
                </button>
              </form>
            </>
          )}

          {step === "password" && (
            <>
              <h2 className="mb-2 font-serif text-2xl">
                {mode === "login"
                  ? "С возвращением!"
                  : "Создадим аккаунт"}
              </h2>

              {mode === "login" && (
                <p className="mb-2 text-sm text-[#77776F]">
                  Введи пароль для входа:
                </p>
              )}
              {mode === "signup" && (
                <p className="mb-2 text-sm text-[#77776F]">
                  Придумай пароль. После подтверждения email ты войдёшь автоматически.
                </p>
              )}

              <p className="mb-6 break-all text-sm font-medium">
                {email}
              </p>

              <form onSubmit={handleSubmit} className="space-y-4">
                <label className="block text-sm">
                  <input
                    type="password"
                    required
                    minLength={mode === "login" ? 1 : 6}
                    maxLength={72}
                    autoComplete={
                      mode === "login"
                        ? "current-password"
                        : "new-password"
                    }
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder={
                      mode === "login"
                        ? "Введите пароль"
                        : "Минимум 6 символов"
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
                  className="w-full rounded-xl bg-[#29483A] py-3.5 text-sm font-medium !text-white transition hover:bg-[#20392E] disabled:opacity-50"
                >
                  {loading
                    ? "Подождите..."
                    : mode === "login"
                      ? "Войти"
                      : "Создать аккаунт"}
                </button>
              </form>

              <button
                type="button"
                onClick={() => {
                  setStep("email");
                  setPassword("");
                  setMessage("");
                  setCanResend(false);
                }}
                className="mt-4 w-full py-2 text-sm text-[#77776F]"
              >
                Изменить email
              </button>
            </>
          )}
        </div>

        <p className="mt-6 text-center text-xs text-[#8A8981]">
          Личное пространство, созданное для двоих.
        </p>
      </div>

      {message && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 px-6">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="two-modal-title"
            className="w-full max-w-sm rounded-2xl bg-white p-7 text-center shadow-xl"
          >
            <div className="mb-4 flex justify-center">
              <div className="flex h-14 w-14 items-center justify-center rounded-full bg-[#F4F2EC]">
                <span className="text-2xl">✉</span>
              </div>
            </div>

            <h2
              id="two-modal-title"
              className="mb-3 font-serif text-2xl text-[#263B32]"
            >
              {modalTitle}
            </h2>

            <p className="mb-6 text-sm leading-relaxed text-[#77776F]">
              {message}
            </p>

            {canResend && (
              <button
                type="button"
                onClick={handleResendVerification}
                disabled={loading}
                className="mb-3 w-full rounded-xl border border-[#29483A] py-3.5 text-sm font-medium text-[#29483A] disabled:opacity-50"
              >
                {loading ? "Отправляем..." : "Отправить письмо ещё раз"}
              </button>
            )}

            <button
              type="button"
              onClick={() => setMessage("")}
              className="w-full rounded-xl bg-[#29483A] py-3.5 text-sm font-medium !text-white transition hover:bg-[#20392E]"
            >
              Понятно
            </button>
          </div>
        </div>
      )}
    </main>
  );
}

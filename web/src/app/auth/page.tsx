
"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { getEmailAuthMode } from "@/lib/auth-flow-core.mjs";
import AppDialog from "@/components/app-dialog";
import { useUpdateBlocker } from "../pwa-activity";

type Step = "email" | "password";
type Mode = "login" | "signup";
type DialogKind = "message" | "recovery-confirm" | "wrong-password";

export default function AuthPage() {
  const router = useRouter();

  const [step, setStep] = useState<Step>("email");
  const [mode, setMode] = useState<Mode>("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(false);
  useUpdateBlocker(loading || step === "password" || !!email || !!password);
  const [checkingAuth, setCheckingAuth] = useState(true);
  const [canResend, setCanResend] = useState(false);
  const [dialogKind, setDialogKind] = useState<DialogKind>("message");
  const passwordInputRef = useRef<HTMLInputElement>(null);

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
    } else if (/^\/space\?tab=chats&push=[0-9a-f]{32}$/.test(next) ||
               /^\/space\?tab=calendar&reminder=two-[0-9a-f]{24}$/.test(next)) {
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

  function handleForgotPassword() {
    setMessage("");
    setDialogKind("recovery-confirm");
  }

  async function sendRecoveryRequest() {
    setDialogKind("message");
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

      setMessage("Письмо для восстановления пароля отправлено. Проверь почту");
    } catch {
      setMessage("Не удалось связаться с TWO. Проверь подключение к интернету и попробуй ещё раз.");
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

      setMessage(result.message || "Если аккаунт ожидает подтверждения, письмо отправлено повторно. Проверь почту.");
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

        if (response.status === 401) {
          setCanResend(false);
          setPassword("");
          setDialogKind("wrong-password");
          setMessage("Пароль для указанной электронной почты введён неверно. Попробуй ещё раз");
          return;
        }

        if (response.status === 403 && result.emailVerificationRequired === true) {
          setCanResend(true);
          setMessage(result.error || "Подтверди email, чтобы войти в TWO.");
          return;
        }

        if (!response.ok) {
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

      setDialogKind("message");
      setMessage(
        error instanceof Error
          ? error.message
          : "Что-то пошло не так. Попробуй ещё раз."
      );
    } finally {
      setLoading(false);
    }
  }

  const closeDialog = useCallback(() => {
    setMessage("");
    if (dialogKind === "wrong-password") {
      setPassword("");
      window.requestAnimationFrame(() => passwordInputRef.current?.focus());
    }
    if (dialogKind === "recovery-confirm") setDialogKind("message");
  }, [dialogKind]);

  if (checkingAuth) {
    return (
      <main className="min-h-screen bg-[var(--color-background)] flex items-center justify-center px-6 text-[var(--color-text-primary)]">
        <p className="text-sm text-[var(--color-text-secondary)]">
          Проверяем авторизацию...
        </p>
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-[var(--color-background)] px-6 py-12 text-[var(--color-text-primary)]">
      <div className="mx-auto flex min-h-[75vh] max-w-md flex-col justify-center">
        <div className="mb-10 text-center">
          <div className="mb-3 text-sm tracking-[0.35em] text-[var(--color-accent)]">
            TWO
          </div>

          <h1 className="font-serif text-4xl">
            Пространство для вас двоих
          </h1>

          <p className="mt-3 text-sm text-[var(--color-text-secondary)]">
            Ваши планы, фотографии и общие воспоминания — в одном месте.
          </p>
        </div>

        <div className="rounded-2xl bg-white p-6 shadow-sm">
          {step === "email" && (
            <>
              <h2 className="mb-2 font-serif text-2xl">Введите email</h2>

              <form onSubmit={continueWithEmail} className="space-y-4">
                <label className="block text-sm">
                  <input
                    type="email"
                    required
                    autoComplete="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="you@example.com"
                    className="mt-2 w-full rounded-xl border border-[var(--color-control-border)] bg-white px-4 py-3 outline-none focus:border-[var(--color-focus-ring)]"
                  />
                </label>

                <button data-button-variant="primary"
                  type="submit"
                  disabled={loading}
                  className="w-full rounded-xl bg-[var(--color-primary)] py-3.5 text-sm font-medium text-white transition hover:bg-[var(--color-primary-hover)] disabled:opacity-50"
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
                <p className="mb-2 text-sm text-[var(--color-text-secondary)]">
                  Введи пароль для входа:
                </p>
              )}
              {mode === "signup" && (
                <p className="mb-2 text-sm text-[var(--color-text-secondary)]">
                  Придумай пароль. После подтверждения email ты войдёшь автоматически.
                </p>
              )}

              <p className="mb-6 break-all text-sm font-medium">
                {email}
              </p>

              <form onSubmit={handleSubmit} className="space-y-4">
                <label className="block text-sm">
                  <input
                    ref={passwordInputRef}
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
                    className="mt-2 w-full rounded-xl border border-[var(--color-control-border)] bg-white px-4 py-3 outline-none focus:border-[var(--color-focus-ring)]"
                  />
                </label>

                {mode === "login" && (
                  <div className="text-right">
                    <button
                      type="button"
                      onClick={handleForgotPassword}
                      disabled={loading}
                      className="text-sm text-[var(--color-success)] hover:text-[var(--color-primary)] disabled:opacity-50"
                    >
                      Забыли пароль?
                    </button>
                  </div>
                )}

                <button data-button-variant="primary"
                  type="submit"
                  disabled={loading}
                  className="w-full rounded-xl bg-[var(--color-primary)] py-3.5 text-sm font-medium text-white transition hover:bg-[var(--color-primary-hover)] disabled:opacity-50"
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
                className="mt-4 w-full py-2 text-sm text-[var(--color-text-secondary)]"
              >
                Изменить email
              </button>
            </>
          )}
        </div>

        <p className="mt-6 text-center text-xs text-[var(--color-text-muted)]">
          Личное пространство, созданное для двоих.
        </p>
      </div>

      {message && <AppDialog
        title={dialogKind === "recovery-confirm" ? "Восстановление пароля" : dialogKind === "wrong-password" ? "Неверный пароль" : canResend ? "Подтвердите email" : message.startsWith("Письмо") || message.startsWith("Аккаунт") || message.startsWith("Email подтверждён") ? "Проверь почту" : "Сообщение TWO"}
        description={dialogKind === "recovery-confirm" ? "Вы действительно хотите восстановить пароль? Мы отправим ссылку для создания нового пароля на вашу электронную почту" : message}
        onClose={closeDialog}
        closeDisabled={loading}
      >
        {dialogKind === "recovery-confirm" ? <div className="grid gap-3">
          <button data-button-variant="primary" type="button" onClick={sendRecoveryRequest} disabled={loading} className="w-full rounded-xl bg-[var(--forest)] px-4 py-3.5 text-sm font-medium text-white transition hover:bg-[var(--forest-light)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--gold)] disabled:opacity-60">{loading ? "Отправляем..." : "Восстановить пароль"}</button>
          <button type="button" onClick={closeDialog} disabled={loading} className="w-full rounded-xl border border-[var(--line)] px-4 py-3.5 text-sm text-[var(--muted)]">Отмена</button>
        </div> : <div className="grid gap-3">
          {canResend && <button type="button" onClick={handleResendVerification} disabled={loading} className="w-full rounded-xl border border-[var(--forest)] px-4 py-3.5 text-sm font-medium text-[var(--forest)] disabled:opacity-60">{loading ? "Отправляем..." : "Отправить письмо ещё раз"}</button>}
          <button data-button-variant="primary" type="button" onClick={closeDialog} className="w-full rounded-xl bg-[var(--forest)] px-4 py-3.5 text-sm font-medium text-white hover:bg-[var(--forest-light)]">{dialogKind === "wrong-password" ? "Ввести ещё раз" : "Понятно"}</button>
        </div>}
      </AppDialog>}
    </main>
  );
}

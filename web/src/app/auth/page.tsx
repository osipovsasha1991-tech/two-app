
"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { supabase } from "@/lib/supabase";

export default function AuthPage() {
  const router = useRouter();
  const [mode, setMode] = useState<"signup" | "login">("signup");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setMessage("");
    setLoading(true);

    try {
      if (mode === "signup") {
        const { error } = await supabase.auth.signUp({
          email: email.trim(),
          password,
          options: {
            emailRedirectTo: `${window.location.origin}/`,
          },
        });

        if (error) throw error;

        setMessage(
          "Аккаунт создан. Проверь почту и подтверди email. Затем вернись сюда и войди."
        );
      } else {
        const { error } = await supabase.auth.signInWithPassword({
          email: email.trim(),
          password,
        });

        if (error) throw error;

        const { data: membership, error: membershipError } = await supabase
          .from("couple_members")
          .select("couple_id")
          .maybeSingle();

        if (membershipError) throw membershipError;

        router.replace(membership ? "/" : "/setup");
      }
    } catch (error) {
      setMessage(
        error instanceof Error
          ? error.message
          : "Что-то пошло не так. Попробуй ещё раз."
      );
    } finally {
      setLoading(false);
    }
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
          <div className="mb-6 flex rounded-xl bg-[#F4F2EC] p-1">
            <button
              type="button"
              onClick={() => {
                setMode("signup");
                setMessage("");
              }}
              className={`flex-1 rounded-lg py-3 text-sm ${
                mode === "signup" ? "bg-white shadow-sm" : "text-[#77776F]"
              }`}
            >
              Регистрация
            </button>
            <button
              type="button"
              onClick={() => {
                setMode("login");
                setMessage("");
              }}
              className={`flex-1 rounded-lg py-3 text-sm ${
                mode === "login" ? "bg-white shadow-sm" : "text-[#77776F]"
              }`}
            >
              Вход
            </button>
          </div>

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
                  mode === "signup" ? "new-password" : "current-password"
                }
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Минимум 6 символов"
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
                : mode === "signup"
                  ? "Создать аккаунт"
                  : "Войти"}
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

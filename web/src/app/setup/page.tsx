
"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { supabase } from "@/lib/supabase";

export default function SetupPage() {
  const router = useRouter();

  const [checkingAuth, setCheckingAuth] = useState(true);
  const [mode, setMode] = useState<"create" | "join">("create");
  const [coupleName, setCoupleName] = useState("Наш TWO");
  const [inviteCode, setInviteCode] = useState("");
  const [createdCode, setCreatedCode] = useState("");
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(false);

  // Проверка авторизации при открытии страницы
  useEffect(() => {
    let active = true;

    async function checkAuth() {
      const { data, error } = await supabase.auth.getUser();

      if (!active) return;

      if (error || !data.user) {
        router.replace("/auth?next=/setup");
        return;
      }

      setCheckingAuth(false);
    }

    checkAuth();

    return () => {
      active = false;
    };
  }, [router]);

  async function handleCreate() {
    setLoading(true);
    setMessage("");

    try {
      const { data: coupleId, error: createError } =
        await supabase.rpc("create_couple", {
          p_name: coupleName.trim() || "Наш TWO",
        });

      if (createError) throw createError;

      const { data: code, error: inviteError } =
        await supabase.rpc("create_couple_invite", {
          p_couple_id: coupleId,
        });

      if (inviteError) {
        throw new Error(
          "Пространство создано, но приглашение не получилось создать: " +
            inviteError.message
        );
      }

      setCreatedCode(code);
    } catch (error) {
      setMessage(
        error instanceof Error
          ? error.message
          : "Не удалось создать пространство."
      );
    } finally {
      setLoading(false);
    }
  }

  async function handleJoin() {
    setLoading(true);
    setMessage("");

    try {
      const { error } = await supabase.rpc("redeem_couple_invite", {
        p_code: inviteCode.trim().toUpperCase(),
      });

      if (error) throw error;

      router.replace("/");
      router.refresh();
    } catch (error) {
      setMessage(
        error instanceof Error
          ? error.message
          : "Не удалось принять приглашение."
      );
    } finally {
      setLoading(false);
    }
  }

  async function copyCode() {
    try {
      await navigator.clipboard.writeText(createdCode);
      setMessage("Код скопирован. Отправь его партнёру.");
    } catch {
      setMessage(
        "Не удалось скопировать код. Выдели его и скопируй вручную."
      );
    }
  }

  // Экран проверки авторизации
  if (checkingAuth) {
    return (
      <main className="min-h-screen bg-[#F7F5EF] flex items-center justify-center px-6 text-[#263B32]">
        <p className="text-sm text-[#77776F]">
          Проверяем авторизацию...
        </p>
      </main>
    );
  }

  // Экран с созданным приглашением
  if (createdCode) {
    return (
      <main className="min-h-screen bg-[#F7F5EF] px-6 py-12 text-[#263B32]">
        <div className="mx-auto flex min-h-[75vh] max-w-md flex-col justify-center">
          <div className="mb-10 text-center">
            <p className="mb-3 text-sm tracking-[0.35em] text-[#A58B58]">
              TWO
            </p>

            <h1 className="font-serif text-4xl">
              Ваш мир создан
            </h1>

            <p className="mt-3 text-sm text-[#77776F]">
              Теперь пригласите партнёра, чтобы быть вместе в одном пространстве.
            </p>
          </div>

          <div className="rounded-2xl bg-white p-6 text-center shadow-sm">
            <p className="text-sm text-[#77776F]">
              Ваш код приглашения
            </p>

            <div className="my-6 rounded-xl bg-[#F4F2EC] px-3 py-5 text-3xl font-semibold tracking-[0.2em]">
              {createdCode}
            </div>

            <button
              type="button"
              onClick={copyCode}
              className="w-full rounded-xl bg-[#29483A] py-3.5 text-sm text-white hover:bg-[#20392E]"
            >
              Скопировать код
            </button>

            <p className="mt-4 text-xs leading-relaxed text-[#8A8981]">
              Отправь этот код партнёру. Ему нужно зарегистрироваться
              в TWO, выбрать «Есть код» и ввести приглашение.
            </p>

            {message && (
              <p className="mt-4 text-sm">{message}</p>
            )}

            <button
              type="button"
              onClick={() => router.replace("/")}
              className="mt-6 text-sm text-[#29483A] underline"
            >
              Перейти в TWO
            </button>
          </div>
        </div>
      </main>
    );
  }

  // Основная страница создания или подключения
  return (
    <main className="min-h-screen bg-[#F7F5EF] px-6 py-12 text-[#263B32]">
      <div className="mx-auto flex min-h-[75vh] max-w-md flex-col justify-center">
        <div className="mb-10 text-center">
          <p className="mb-3 text-sm tracking-[0.35em] text-[#A58B58]">
            TWO
          </p>

          <h1 className="font-serif text-4xl">
            Ваш общий мир
          </h1>

          <p className="mt-3 text-sm text-[#77776F]">
            Создайте пространство для двоих или присоединитесь к пространству партнёра.
          </p>
        </div>

        <div className="rounded-2xl bg-white p-6 shadow-sm">
          <div className="mb-6 flex rounded-xl bg-[#F4F2EC] p-1">
            <button
              type="button"
              onClick={() => {
                setMode("create");
                setMessage("");
              }}
              className={`flex-1 rounded-lg py-3 text-sm ${
                mode === "create"
                  ? "bg-white shadow-sm"
                  : "text-[#77776F]"
              }`}
            >
              Создать
            </button>

            <button
              type="button"
              onClick={() => {
                setMode("join");
                setMessage("");
              }}
              className={`flex-1 rounded-lg py-3 text-sm ${
                mode === "join"
                  ? "bg-white shadow-sm"
                  : "text-[#77776F]"
              }`}
            >
              Есть код
            </button>
          </div>

          {mode === "create" ? (
            <div>
              <label className="block text-sm">
                Название вашего пространства

                <input
                  value={coupleName}
                  onChange={(e) => setCoupleName(e.target.value)}
                  maxLength={60}
                  placeholder="Например, Наш TWO"
                  className="mt-2 w-full rounded-xl border border-[#E7E4DC] px-4 py-3 outline-none focus:border-[#718477]"
                />
              </label>

              <button
                type="button"
                onClick={handleCreate}
                disabled={loading}
                className="mt-5 w-full rounded-xl bg-[#29483A] py-3.5 text-sm text-white hover:bg-[#20392E] disabled:opacity-50"
              >
                {loading ? "Создаём..." : "Создать пространство"}
              </button>
            </div>
          ) : (
            <div>
              <label className="block text-sm">
                Код приглашения от партнёра

                <input
                  value={inviteCode}
                  onChange={(e) => setInviteCode(e.target.value)}
                  maxLength={12}
                  autoCapitalize="characters"
                  placeholder="Введите код"
                  className="mt-2 w-full rounded-xl border border-[#E7E4DC] px-4 py-3 uppercase outline-none focus:border-[#718477]"
                />
              </label>

              <button
                type="button"
                onClick={handleJoin}
                disabled={loading || !inviteCode.trim()}
                className="mt-5 w-full rounded-xl bg-[#29483A] py-3.5 text-sm text-white hover:bg-[#20392E] disabled:opacity-50"
              >
                {loading ? "Подключаем..." : "Присоединиться"}
              </button>
            </div>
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

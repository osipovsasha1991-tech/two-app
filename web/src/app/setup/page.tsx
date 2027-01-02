
"use client";

import { useEffect, useState } from "react";
import { useUpdateBlocker } from "../pwa-activity";
import { useRouter } from "next/navigation";
import { OfflineProvider,OfflineStatus } from "../space/offline-provider";
import { FriendsButton, FriendsDialog } from "../space/friends";

type ApiResponse = {
  error?: string;
  couple?: { id: string; name: string } | null;
  code?: string;
  invite?: { code: string; link: string; expiresInDays: number };
};

export default function SetupPage() {
  const router = useRouter();

  const [actor,setActor]=useState<string>();
  const [checkingAuth, setCheckingAuth] = useState(true);
  const [mode, setMode] = useState<"create" | "join">("create");
  const [coupleName, setCoupleName] = useState("Наш TWO");
  const [inviteCode, setInviteCode] = useState("");
  const [createdCode, setCreatedCode] = useState("");
  const [createdLink, setCreatedLink] = useState("");
  const [createdName, setCreatedName] = useState("");
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(false);
  useUpdateBlocker(loading || !!createdCode || !!inviteCode || coupleName !== "Наш TWO");

  useEffect(() => {
    let active = true;

    async function checkAuth() {
      try {
        const authResponse = await fetch("/api/auth/me", {
          cache: "no-store",
        });

        if (!authResponse.ok) {
          router.replace("/auth?next=/setup");
          return;
        }

        const auth=await authResponse.json();
        const coupleResponse = await fetch("/api/couples/mine", {
          cache: "no-store",
        });

        if (!coupleResponse.ok) {
          throw new Error("Не удалось проверить общее пространство.");
        }

        const data = await coupleResponse.json();

        if (!active) return;

        if (data.couple) {
          router.replace("/space");
          return;
        }

        setActor(auth.user?.id);
        setCheckingAuth(false);
      } catch {
        if (!active) return;
        setMessage("Не удалось проверить аккаунт. Обновите страницу.");
        setCheckingAuth(false);
      }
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
      const createResponse = await fetch("/api/couples/create", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: coupleName.trim() || "Наш TWO",
        }),
      });

      const createData: ApiResponse = await createResponse.json();

      if (!createResponse.ok) {
        throw new Error(
          createData.error || "Не удалось создать пространство."
        );
      }

      if (!createData.invite) throw new Error("Приглашение не было создано.");
      setCreatedName(createData.couple?.name || "Наш TWO");
      setCreatedCode(createData.invite.code);
      setCreatedLink(createData.invite.link);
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
      const response = await fetch("/api/couples/join", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          code: inviteCode.trim().toUpperCase(),
        }),
      });

      const data: ApiResponse = await response.json();

      if (!response.ok) {
        throw new Error(
          data.error || "Не удалось принять приглашение."
        );
      }

      router.replace("/space");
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

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(createdLink);
      setMessage("Ссылка скопирована. Отправьте её партнёру.");
    } catch {
      setMessage("Не удалось скопировать ссылку. Выделите её и скопируйте вручную.");
    }
  }

  if (checkingAuth) {
    return (
      <main className="min-h-screen bg-[var(--color-background)] flex items-center justify-center px-6 text-[var(--color-text-primary)]">
        <p className="text-sm text-[var(--color-text-secondary)]">
          Проверяем авторизацию...
        </p>
      </main>
    );
  }

  if (createdCode) {
    return (
      <main className="min-h-screen bg-[var(--color-background)] px-6 py-12 text-[var(--color-text-primary)]">
        <div className="mx-auto flex min-h-[75vh] max-w-md flex-col justify-center">
          <div className="mb-10 text-center">
            <p className="mb-3 text-sm tracking-[0.35em] text-[var(--color-accent)]">
              TWO
            </p>

            <h1 className="font-serif text-4xl">
              Ваш мир создан
            </h1>
            <p className="mt-3 text-sm text-[var(--color-text-secondary)]">{createdName}</p>

            <p className="mt-3 text-sm text-[var(--color-text-secondary)]">
              Теперь пригласите партнёра, чтобы быть вместе в одном пространстве.
            </p>
          </div>

          <div className="rounded-2xl bg-white p-6 text-center shadow-sm">
            <p className="text-sm text-[var(--color-text-secondary)]">
              Ваш код приглашения
            </p>

            <div className="my-6 rounded-xl bg-[#F4F2EC] px-3 py-5 text-3xl font-semibold tracking-[0.2em]">
              {createdCode}
            </div>

            <button data-button-variant="primary"
              type="button"
              onClick={copyCode}
              className="w-full rounded-xl bg-[var(--color-primary)] py-3.5 text-sm font-medium text-white hover:bg-[var(--color-primary-hover)]"
            >
              Скопировать код
            </button>

            <p className="mt-6 text-left text-sm text-[var(--color-text-secondary)]">Персональная ссылка действует 7 дней</p>
            <div className="my-2 break-all rounded-xl bg-[#F4F2EC] p-4 text-left text-sm">{createdLink}</div>
            <button type="button" onClick={copyLink} className="w-full rounded-xl border border-[#29483A] py-3.5 text-sm font-medium text-[var(--color-primary)] hover:bg-[#F4F2EC]">Скопировать ссылку</button>
            <p className="mt-4 text-xs leading-relaxed text-[var(--color-text-muted)]">Партнёр должен создать аккаунт, подтвердить email и открыть эту ссылку либо ввести код приглашения.</p>

            <p className="mt-4 text-xs leading-relaxed text-[var(--color-text-muted)]">
              Отправь этот код партнёру. Ему нужно зарегистрироваться
              в TWO, выбрать «Есть код» и ввести приглашение.
            </p>

            {message && (
              <p className="mt-4 text-sm">{message}</p>
            )}

            <button
              type="button"
              onClick={() => router.replace("/space")}
              className="mt-6 text-sm text-[var(--color-primary)] underline"
            >
              Перейти в TWO
            </button>
          </div>
        </div>
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-[var(--color-background)] px-6 py-12 text-[var(--color-text-primary)]">
      <div className="mx-auto flex min-h-[75vh] max-w-md flex-col justify-center">
        <div className="mb-10 text-center">
          <p className="mb-3 text-sm tracking-[0.35em] text-[var(--color-accent)]">
            TWO
          </p>

          <h1 className="font-serif text-4xl">
            Ваш общий мир
          </h1>

          <p className="mt-3 text-sm text-[var(--color-text-secondary)]">
            Создайте пространство для двоих или присоединитесь к пространству партнёра.
          </p>
          <FriendsButton/>
          {actor?<OfflineProvider scope={actor+":"}><OfflineStatus/><FriendsDialog account={actor}/></OfflineProvider>:<FriendsDialog/>}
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
                  ? "bg-white text-[var(--color-text-primary)] shadow-sm"
                  : "text-[var(--color-text-secondary)]"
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
                  ? "bg-white text-[var(--color-text-primary)] shadow-sm"
                  : "text-[var(--color-text-secondary)]"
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
                  className="mt-2 w-full rounded-xl border border-[var(--color-control-border)] px-4 py-3 outline-none focus:border-[var(--color-focus-ring)]"
                />
              </label>

              <button data-button-variant="primary"
                type="button"
                onClick={handleCreate}
                disabled={loading}
                className="mt-5 w-full rounded-xl bg-[var(--color-primary)] py-3.5 text-sm font-medium text-white hover:bg-[var(--color-primary-hover)] disabled:opacity-50"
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
                  className="mt-2 w-full rounded-xl border border-[var(--color-control-border)] px-4 py-3 uppercase outline-none focus:border-[var(--color-focus-ring)]"
                />
              </label>

              <button data-button-variant="primary"
                type="button"
                onClick={handleJoin}
                disabled={loading || !inviteCode.trim()}
                className="mt-5 w-full rounded-xl bg-[var(--color-primary)] py-3.5 text-sm font-medium text-white hover:bg-[var(--color-primary-hover)] disabled:opacity-50"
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

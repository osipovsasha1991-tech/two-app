
"use client";

import { useState, useEffect, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import Image from "next/image";
import CoupleEntries from "@/app/space/couple-entries";
import InvitePanel from "@/app/space/invite-panel";
import CouplePhotos from "@/app/space/couple-photos";

const tabs = [
  { id: "home", icon: "⌂", label: "Главная" },
  { id: "plans", icon: "▦", label: "Планы" },
  { id: "memories", icon: "♡", label: "Воспоминания" },
  { id: "collection", icon: "◇", label: "Коллекция" },
  { id: "us", icon: "∞", label: "Мы" },
];

type CoupleMember = {
  user_id: string;
  role: string;
  display_name: string | null;
  avatar_url: string | null;
};

type CoupleData = {
  id: string;
  name: string;
  role: string;
  created_at: string;
};

export default function Home() {
  const router = useRouter();

  const [activeTab, setActiveTab] = useState("home");
  const [daysTogether, setDaysTogether] = useState<number | null>(null);
  const [checkingAuth, setCheckingAuth] = useState(true);
  const [signingOut, setSigningOut] = useState(false);
  const [couple, setCouple] = useState<CoupleData | null>(null);
  const [members, setMembers] = useState<CoupleMember[]>([]);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [passwordMessage, setPasswordMessage] = useState("");
  const [changingPassword, setChangingPassword] = useState(false);
  const [coupleNameDraft, setCoupleNameDraft] = useState("");
  const [coupleNameMessage, setCoupleNameMessage] = useState("");
  const [savingCoupleName, setSavingCoupleName] = useState(false);
  const [leavingCouple, setLeavingCouple] = useState(false);
  const [leaveMessage, setLeaveMessage] = useState("");
  const [profileId, setProfileId] = useState("");
  const [profileName, setProfileName] = useState("");
  const [profileMessage, setProfileMessage] = useState("");
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileAvatar, setProfileAvatar] = useState<string | null>(null);
  const [avatarMessage, setAvatarMessage] = useState("");
  const [uploadingAvatar, setUploadingAvatar] = useState(false);

  const firstName = members[0]?.display_name || "Вы";
  const secondName = members[1]?.display_name || "Ваша пара";
  const coupleNames = `${firstName} & ${secondName}`;
  const coupleCreatedDate = couple?.created_at
    ? new Date(couple.created_at).toISOString().slice(0, 10).split("-").reverse().join(".")
    : "—";

  async function handleSignOut() {
    setSigningOut(true);

    try {
      const response = await fetch("/api/auth/logout", {
        method: "POST",
      });

      if (!response.ok) {
        throw new Error("Не удалось выйти из аккаунта.");
      }

      router.replace("/auth");
      router.refresh();
    } catch {
      alert("Не удалось выйти из аккаунта. Попробуй ещё раз.");
      setSigningOut(false);
    }
  }

  async function handlePasswordChange(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setChangingPassword(true);
    setPasswordMessage("");
    try {
      const response = await fetch("/api/auth/change-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Не удалось изменить пароль.");
      setCurrentPassword("");
      setNewPassword("");
      setPasswordMessage(result.message || "Пароль изменён.");
    } catch (error) {
      setPasswordMessage(error instanceof Error ? error.message : "Не удалось изменить пароль.");
    } finally {
      setChangingPassword(false);
    }
  }

  async function handleCoupleNameChange(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSavingCoupleName(true);
    setCoupleNameMessage("");
    try {
      const response = await fetch("/api/couples/mine", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: coupleNameDraft }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Не удалось изменить название.");
      setCouple(result.couple);
      setCoupleNameMessage("Название сохранено.");
    } catch (error) {
      setCoupleNameMessage(error instanceof Error ? error.message : "Не удалось изменить название.");
    } finally {
      setSavingCoupleName(false);
    }
  }

  async function handleLeaveCouple() {
    const solo = members.length === 1;
    const confirmation = solo
      ? "Вы единственный участник. Пространство, приглашения и все общие записи будут удалены без возможности восстановления. Продолжить?"
      : "Выйти из пары? Пространство и общие записи останутся партнёру. Если вы владелец, партнёр станет владельцем.";
    if (!window.confirm(confirmation)) return;

    setLeavingCouple(true);
    setLeaveMessage("");
    try {
      const response = await fetch("/api/couples/leave", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirmSoloSpaceDeletion: solo }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Не удалось выйти из пространства.");
      router.replace("/setup");
      router.refresh();
    } catch (error) {
      setLeaveMessage(error instanceof Error ? error.message : "Не удалось выйти из пространства.");
      setLeavingCouple(false);
    }
  }

  async function handleProfileChange(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSavingProfile(true);
    setProfileMessage("");
    try {
      const response = await fetch("/api/profile", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ displayName: profileName }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Не удалось сохранить имя.");
      setProfileName(result.profile.displayName);
      setMembers((current) => current.map((member) => member.user_id === profileId ? { ...member, display_name: result.profile.displayName } : member));
      setProfileMessage("Имя сохранено.");
    } catch (error) {
      setProfileMessage(error instanceof Error ? error.message : "Не удалось сохранить имя.");
    } finally {
      setSavingProfile(false);
    }
  }

  async function handleAvatarChange(file: File | undefined) {
    if (!file) return;
    setUploadingAvatar(true);
    setAvatarMessage("");
    try {
      const start = await fetch("/api/profile/avatar", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "upload", contentType: file.type }) });
      const upload = await start.json();
      if (!start.ok) throw new Error(upload.error || "Не удалось начать загрузку.");
      const form = new FormData();
      for (const [key, value] of Object.entries(upload.fields as Record<string, string>)) form.append(key, value);
      form.append("file", file);
      const stored = await fetch(upload.url as string, { method: "POST", body: form });
      if (!stored.ok) throw new Error("Хранилище не приняло файл. Проверьте CORS bucket.");
      const complete = await fetch("/api/profile/avatar", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "complete", id: upload.id }) });
      const result = await complete.json();
      if (!complete.ok) throw new Error(result.error || "Не удалось сохранить фото.");
      setProfileAvatar(`${result.avatarUrl}?v=${Date.now()}`);
      setMembers((current) => current.map((member) => member.user_id === profileId ? { ...member, avatar_url: `${result.avatarUrl}?userId=${encodeURIComponent(profileId)}&v=${Date.now()}` } : member));
      setAvatarMessage("Фото профиля обновлено.");
    } catch (error) {
      setAvatarMessage(error instanceof Error ? error.message : "Не удалось обновить фото профиля.");
    } finally { setUploadingAvatar(false); }
  }

  async function handleAvatarRemove() {
    setUploadingAvatar(true);
    setAvatarMessage("");
    try {
      const response = await fetch("/api/profile/avatar", { method: "DELETE" });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Не удалось удалить фото профиля.");
      setProfileAvatar(null);
      setMembers((current) => current.map((member) => member.user_id === profileId ? { ...member, avatar_url: null } : member));
      setAvatarMessage("Фото профиля удалено.");
    } catch (error) {
      setAvatarMessage(error instanceof Error ? error.message : "Не удалось удалить фото профиля.");
    } finally { setUploadingAvatar(false); }
  }

  useEffect(() => {
    let active = true;

    async function checkAccess() {
      try {
        const authResponse = await fetch("/api/auth/me", {
          cache: "no-store",
        });

        if (!authResponse.ok) {
          router.replace("/auth?next=/");
          return;
        }

        const coupleResponse = await fetch("/api/couples/mine", {
          cache: "no-store",
        });

        if (!coupleResponse.ok) {
          router.replace("/setup");
          return;
        }

        const data = await coupleResponse.json();
        const profileResponse = await fetch("/api/profile", { cache: "no-store" });
        if (!profileResponse.ok) throw new Error("Не удалось загрузить профиль.");
        const profileData = await profileResponse.json();

        if (!active) return;

        if (!data.couple) {
          router.replace("/setup");
          return;
        }

        setCouple(data.couple);
        setCoupleNameDraft(data.couple.name);
        setMembers(data.members || []);
        setProfileId(profileData.profile.id);
        setProfileName(profileData.profile.displayName);
        setCheckingAuth(false);
      } catch {
        if (!active) return;
        router.replace("/auth");
      }
    }

    checkAccess();

    return () => {
      active = false;
    };
  }, [router]);

  useEffect(() => {
    if (!couple?.created_at) return;
    const now = new Date();
    const created = new Date(couple.created_at);
    const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
    const startDay = Date.UTC(created.getFullYear(), created.getMonth(), created.getDate());
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setDaysTogether(Math.max(1, Math.floor((today - startDay) / 86400000) + 1));
  }, [couple]);

  if (checkingAuth) {
    return (
      <main className="app-shell">
        <div className="content">
          <p className="eyebrow">TWO · ВАШ ОБЩИЙ МИР</p>
          <p>Загружаем ваше пространство...</p>
        </div>
      </main>
    );
  }

  return (
    <main className="app-shell">
      <header className="topbar">
        <div className="brand">TWO<span>.</span></div>

        <button
          type="button"
          onClick={handleSignOut}
          disabled={signingOut}
          aria-label="Выйти из аккаунта"
          style={{
            border: "1px solid #d8d2c5",
            borderRadius: "20px",
            padding: "9px 16px",
            background: "transparent",
            cursor: signingOut ? "wait" : "pointer",
            color: "inherit",
            fontSize: "13px",
          }}
        >
          {signingOut ? "Выходим..." : "Выйти"}
        </button>
      </header>

      <div className="content">
        {activeTab === "home" ? (
          <>
            <section className="welcome">
              <p className="eyebrow">ВАШЕ ОБЩЕЕ ПРОСТРАНСТВО</p>
              <h1>
                {firstName} <span className="gold-amp">&</span> {secondName}
                <br />
                <em>Всё самое важное — вместе.</em>
              </h1>
              <p className="subtitle">
                {couple?.name || "Маленький мир, который принадлежит только вам двоим."}
              </p>
            </section>

            <section className="days-card">
              <p className="eyebrow light">ВАША ИСТОРИЯ</p>
              <div className="days-number">{daysTogether ?? "—"}</div>
              <h2>Дней в TWO</h2>
              <p>Общее пространство создано {coupleCreatedDate}</p>
              <div className="card-decoration">TWO</div>
            </section>

            <section className="quick-section">
              <div className="section-heading">
                <p className="eyebrow">ВАШ МИР</p>
                <h2>Что создадим сегодня?</h2>
              </div>

              <div className="quick-grid">
                <button onClick={() => setActiveTab("plans")} className="quick-card">
                  <span>▦</span>
                  <strong>Планы</strong>
                  <small>Ваши общие идеи</small>
                </button>

                <button onClick={() => setActiveTab("memories")} className="quick-card">
                  <span>♡</span>
                  <strong>Воспоминания</strong>
                  <small>Моменты вместе</small>
                </button>

                <button onClick={() => setActiveTab("collection")} className="quick-card">
                  <span>◇</span>
                  <strong>Коллекция</strong>
                  <small>То, что нравится</small>
                </button>

                <button onClick={() => setActiveTab("us")} className="quick-card">
                  <span>∞</span>
                  <strong>Мы</strong>
                  <small>Всё о вас двоих</small>
                </button>
              </div>
            </section>
          </>
        ) : activeTab === "plans" ? (
          <CoupleEntries kind="plan" title="Наши планы" />
        ) : activeTab === "collection" ? (
          <CoupleEntries kind="collection" title="Наша коллекция" />
        ) : activeTab === "memories" ? (
          <CoupleEntries kind="memory" title="Наши воспоминания" />
        ) : activeTab === "us" ? (
          <section className="couple-page">
            <p className="eyebrow">ВАШЕ ОБЩЕЕ ПРОСТРАНСТВО</p>

            <h1 className="couple-title">
              Это <em>мы.</em>
            </h1>

            <div className="member-profile-grid" aria-label="Участники пары">
              {members.map((member) => (
                <article className="member-profile" key={member.user_id}>
                  {member.avatar_url ? <Image unoptimized width={76} height={76} className="member-avatar" src={member.avatar_url} alt={`Фото профиля: ${member.display_name || "участник TWO"}`} /> : <div className="member-avatar" aria-hidden="true">{(member.display_name || "?").trim().slice(0, 1).toLocaleUpperCase("ru-RU")}</div>}
                  <h2>{member.display_name || "Участник TWO"}</h2>
                  <p>{member.role === "owner" ? "Владелец пространства" : "Участник пространства"}</p>
                </article>
              ))}
            </div>

            <div className="couple-names">
              <h2>{coupleNames}</h2>
              <p>Два человека. Один общий мир.</p>
            </div>

            {couple?.role === "owner" && (
              <form onSubmit={handleCoupleNameChange} className="mt-5 grid gap-2 rounded-2xl border border-[#e4dfd4] bg-white/70 p-5">
                <label className="grid gap-1 text-sm">Название пространства
                  <input required maxLength={60} value={coupleNameDraft} onChange={(event) => setCoupleNameDraft(event.target.value)} className="rounded-xl border border-[#d8d2c5] bg-[#fbfaf7] px-3 py-3" />
                </label>
                <button disabled={savingCoupleName} className="rounded-xl bg-[#29483A] px-4 py-3 text-sm font-medium text-white disabled:opacity-60">{savingCoupleName ? "Сохраняем..." : "Сохранить"}</button>
                {coupleNameMessage && <p role="status" className="text-sm text-[#29483A]">{coupleNameMessage}</p>}
              </form>
            )}

            <form onSubmit={handleProfileChange} className="mt-5 grid gap-2 rounded-2xl border border-[#e4dfd4] bg-white/70 p-5">
              <p className="eyebrow">ВАШ ПРОФИЛЬ</p>
              {profileAvatar ? <Image unoptimized width={76} height={76} src={profileAvatar} alt="Ваше фото профиля" className="member-avatar" /> : <div className="member-avatar" aria-hidden="true">{(profileName || "?").trim().slice(0, 1).toLocaleUpperCase("ru-RU")}</div>}
              <label className="grid gap-1 text-sm">Ваше имя
                <input required maxLength={60} value={profileName} onChange={(event) => setProfileName(event.target.value)} className="rounded-xl border border-[#d8d2c5] bg-[#fbfaf7] px-3 py-3" />
              </label>
              <button disabled={savingProfile} className="rounded-xl bg-[#29483A] px-4 py-3 text-sm font-medium text-white disabled:opacity-60">{savingProfile ? "Сохраняем..." : "Сохранить имя"}</button>
              {profileMessage && <p role="status" className="text-sm text-[#29483A]">{profileMessage}</p>}
              <label className="grid gap-1 text-sm">Фото профиля (JPEG, PNG или WebP, до 10 МБ)<input type="file" accept="image/jpeg,image/png,image/webp" disabled={uploadingAvatar} onChange={(event) => void handleAvatarChange(event.target.files?.[0])} className="rounded-xl border border-[#d8d2c5] bg-[#fbfaf7] p-3" /></label>
              {profileAvatar && <button type="button" disabled={uploadingAvatar} onClick={handleAvatarRemove} className="justify-self-start text-sm text-[#8b3c30] underline">Удалить фото профиля</button>}
              {avatarMessage && <p role="status" className="text-sm text-[#29483A]">{avatarMessage}</p>}
              <p className="text-xs text-[#77776f]">Файлы хранятся приватно и доступны участникам вашей пары.</p>
            </form>

            <div className="couple-counter">
              <p className="eyebrow light">КАЖДЫЙ ДЕНЬ — ВАШ</p>
              <div className="couple-number">{daysTogether ?? "—"}</div>
              <h3>дней в TWO</h3>
              <p>С {coupleCreatedDate}</p>
            </div>

            <section className="story-section">
              <p className="eyebrow">ВАША ИСТОРИЯ</p>
              <h2>Важные даты</h2>

              <div className="date-row">
                <div className="date-symbol">♡</div>
                <div>
                  <strong>Начало вашего пространства</strong>
                  <small>Дата создания TWO</small>
                </div>
                <span>{coupleCreatedDate}</span>
              </div>
            </section>

            <div className="couple-note">
              <span>∞</span>
              <p>Самые важные моменты ещё впереди.</p>
            </div>

            <section className="mt-8 rounded-2xl border border-[#e4dfd4] bg-white/70 p-5">
              <p className="eyebrow">БЕЗОПАСНОСТЬ</p>
              <h2 className="mt-2 text-xl">Изменить пароль</h2>
              <form onSubmit={handlePasswordChange} className="mt-4 grid gap-3">
                <label className="grid gap-1 text-sm">
                  Текущий пароль
                  <input autoComplete="current-password" type="password" required value={currentPassword} onChange={(event) => setCurrentPassword(event.target.value)} className="rounded-xl border border-[#d8d2c5] bg-[#fbfaf7] px-3 py-3" />
                </label>
                <label className="grid gap-1 text-sm">
                  Новый пароль
                  <input autoComplete="new-password" type="password" minLength={6} maxLength={72} required value={newPassword} onChange={(event) => setNewPassword(event.target.value)} className="rounded-xl border border-[#d8d2c5] bg-[#fbfaf7] px-3 py-3" />
                </label>
                <button disabled={changingPassword} className="rounded-xl bg-[#29483A] px-4 py-3 text-sm font-medium text-white disabled:opacity-60">
                  {changingPassword ? "Сохраняем..." : "Сохранить новый пароль"}
                </button>
              </form>
              {passwordMessage && <p role="status" className="mt-3 text-sm text-[#29483A]">{passwordMessage}</p>}
            </section>
            <CoupleEntries kind="note" title="Общие заметки" compact />
            <CoupleEntries kind="goal" title="Общие цели" compact />
            <CoupleEntries kind="habit" title="Привычки вместе" compact />
            <CouplePhotos />
            {couple?.role === "owner" && <InvitePanel />}
            <section className="mt-8 rounded-2xl border border-[#e7d8d1] bg-white/70 p-5">
              <p className="eyebrow">СОСТАВ ПАРЫ</p>
              <h2 className="mt-2 text-xl">Выйти из пространства</h2>
              <p className="mt-2 text-sm text-[#77776f]">{members.length === 1 ? "Без второго участника выход удалит это пространство и все его записи." : "Если вы покинете пару, второй участник сохранит доступ ко всем общим данным."}</p>
              <button type="button" disabled={leavingCouple} onClick={handleLeaveCouple} className="mt-4 rounded-xl border border-[#8b3c30] px-4 py-3 text-sm text-[#8b3c30] disabled:opacity-60">{leavingCouple ? "Выходим..." : "Выйти из пары"}</button>
              {leaveMessage && <p role="alert" className="mt-3 text-sm text-[#8b3c30]">{leaveMessage}</p>}
            </section>
          </section>
        ) : (
          <section className="placeholder">
            <p className="eyebrow">TWO · ВАШ ОБЩИЙ МИР</p>
            <h1>{tabs.find((tab) => tab.id === activeTab)?.label}</h1>
            <p>Здесь скоро появится что-то особенное.</p>
            <button className="back-button" onClick={() => setActiveTab("home")}>
              На главную
            </button>
          </section>
        )}
      </div>

      <nav className="bottom-nav">
        {tabs.map((tab) => (
          <button
            type="button"
            key={tab.id}
            className={`nav-item ${activeTab === tab.id ? "active" : ""}`}
            onClick={() => setActiveTab(tab.id)}
          >
            <span className="nav-icon">{tab.icon}</span>
            <span>{tab.label}</span>
          </button>
        ))}
      </nav>
    </main>
  );
}

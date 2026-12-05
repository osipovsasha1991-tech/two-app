
"use client";

import { useState, useEffect } from "react";
import { useRouter } from "next/navigation";
import { supabase } from "@/lib/supabase";

const tabs = [
  { id: "home", icon: "⌂", label: "Главная" },
  { id: "plans", icon: "▦", label: "Планы" },
  { id: "memories", icon: "♡", label: "Фото" },
  { id: "collection", icon: "◇", label: "Коллекция" },
  { id: "us", icon: "∞", label: "Мы" },
];

export default function Home() {
  const router = useRouter();

  const [activeTab, setActiveTab] = useState("home");
  const [daysTogether, setDaysTogether] = useState(0);
  const [checkingAuth, setCheckingAuth] = useState(true);
const [signingOut, setSigningOut] = useState(false);

async function handleSignOut() {
  setSigningOut(true);

  const { error } = await supabase.auth.signOut();

  if (error) {
    alert("Не удалось выйти из аккаунта. Попробуй ещё раз.");
    setSigningOut(false);
    return;
  }

  router.replace("/auth");
  router.refresh();
}
  useEffect(() => {
    let active = true;

    async function checkAccess() {
      const { data: { user }, error } = await supabase.auth.getUser();

      if (!active) return;

      if (error || !user) {
        router.replace("/auth?next=/");
        return;
      }

      const { data: membership, error: membershipError } = await supabase
        .from("couple_members")
        .select("couple_id")
        .eq("user_id", user.id)
        .maybeSingle();

      if (!active) return;

      if (membershipError || !membership) {
        router.replace("/setup");
        return;
      }

      setCheckingAuth(false);
    }

    checkAccess();

    return () => {
      active = false;
    };
  }, [router]);

  useEffect(() => {
    const startDate = Date.UTC(2026, 1, 20);
    const now = new Date();

    const today = Date.UTC(
      now.getFullYear(),
      now.getMonth(),
      now.getDate()
    );

    setDaysTogether(
      Math.floor((today - startDate) / 86400000) + 1
    );
  }, []);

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
                Саша <span className="gold-amp">&</span> Настя
                <br />
                <em>Всё самое важное — вместе.</em>
              </h1>
              <p className="subtitle">
                Маленький мир, который принадлежит только вам двоим.
              </p>
            </section>

            <section className="days-card">
              <p className="eyebrow light">ВАША ИСТОРИЯ</p>
              <div className="days-number">{daysTogether}</div>
              <h2>Дней вместе</h2>
              <p>Ваша история началась 20 февраля 2026</p>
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
        ) : activeTab === "us" ? (
          <section className="couple-page">
            <p className="eyebrow">ВАШЕ ОБЩЕЕ ПРОСТРАНСТВО</p>

            <h1 className="couple-title">
              Это <em>мы.</em>
            </h1>

            <div className="couple-photo">
              <img
                src="/couple.jpg"
                alt="Саша и Настя"
                className="couple-image"
              />
            </div>

            <div className="couple-names">
              <h2>Саша <span>&</span> Настя</h2>
              <p>Два человека. Один общий мир.</p>
            </div>

            <div className="couple-counter">
              <p className="eyebrow light">КАЖДЫЙ ДЕНЬ — ВАШ</p>
              <div className="couple-number">{daysTogether}</div>
              <h3>дней вместе</h3>
              <p>С 20 февраля 2026 года</p>
            </div>

            <section className="story-section">
              <p className="eyebrow">ВАША ИСТОРИЯ</p>
              <h2>Важные даты</h2>

              <div className="date-row">
                <div className="date-symbol">♡</div>
                <div>
                  <strong>Начало отношений</strong>
                  <small>День, с которого всё началось</small>
                </div>
                <span>20.02.2026</span>
              </div>

              <div className="date-row">
                <div className="date-symbol">✧</div>
                <div>
                  <strong>Первая годовщина</strong>
                  <small>Ваш первый год вместе</small>
                </div>
                <span>20.02.2027</span>
              </div>
            </section>

            <div className="couple-note">
              <span>∞</span>
              <p>Самые важные моменты ещё впереди.</p>
            </div>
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

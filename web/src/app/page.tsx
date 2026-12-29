
import Link from "next/link";
import Image from "next/image";
import { ResumeShopping } from "./space/shopping-provider";
import { ResumeSpace } from "./space/offline-provider";

const features = [
  {
    number: "01",
    icon: "▦",
    title: "Общие планы",
    description:
      "Свидания, путешествия, важные события и маленькие идеи на каждый день.",
  },
  {
    number: "02",
    icon: "♡",
    title: "Ваши воспоминания",
    description:
      "Особенные даты, маленькие истории и моменты, к которым захочется возвращаться.",
  },
  {
    number: "03",
    icon: "◇",
    title: "Коллекция желаний",
    description:
      "Места, подарки, фильмы, рестораны и всё, что хочется попробовать вместе.",
  },
  {
    number: "04",
    icon: "∞",
    title: "Ваш общий мир",
    description:
      "Личное пространство, в котором ваша история собирается в одном месте.",
  },
];

export default function LandingPage() {
  return (
    <main className="landing">
      <ResumeShopping/><ResumeSpace/>
      <header className="landing-header">
        <Link href="/" className="landing-logo">
          TWO<span>.</span>
        </Link>

        <nav className="landing-nav">
          <a href="#about">О TWO</a>
          <a href="#features">Возможности</a>
        </nav>

        <Link href="/auth" className="header-login">
          Войти <span>↗</span>
        </Link>
      </header>

      <section className="landing-hero">
        <div className="hero-copy">
          <p className="landing-eyebrow">
            ТОЛЬКО ДЛЯ ДВОИХ
          </p>

          <h1>
            Двое.
            <br />
            Один <em>общий мир.</em>
          </h1>

          <p className="hero-description">
            Место, где живёт ваша история. Планы, воспоминания,
            мечты и всё самое важное — в одном пространстве.
          </p>

          <div className="hero-actions">
            <Link href="/auth" className="primary-cta">
              Создать наше пространство <span>→</span>
            </Link>

            <Link href="/auth" className="secondary-cta">
              Уже есть аккаунт? Войти
            </Link>
          </div>

          <div className="hero-note">
            <span>♡</span>
            Только для вас двоих
          </div>
        </div>

        <div className="hero-visual">
          <Image
            src="/landing-couple.png"
            alt="Двое вместе"
            className="hero-photo"
            width={1000}
            height={1200}
            sizes="(max-width: 900px) 100vw, 45vw"
            priority
          />
          <div className="photo-caption">
            <span>ВАША ИСТОРИЯ</span>
            <span>01 — ∞</span>
          </div>
          <div className="hero-stamp">together<br />is a place</div>
        </div>

        <div className="hero-bottom">
          <span>ВАША ИСТОРИЯ НАЧИНАЕТСЯ ЗДЕСЬ</span>
                  </div>
      </section>

      <section className="landing-intro" id="about">
        <p className="landing-eyebrow">ВОЗМОЖНОСТИ TWO</p>

        <h2>
          Не просто приложение.
          <br />
          <em>Ваше место быть вместе.</em>
        </h2>

        <p>
          У каждой пары есть свой маленький мир. Свои шутки,
          планы, любимые места и воспоминания. TWO помогает
          сохранить всё это — в одном красивом и личном пространстве.
        </p>
      </section>

      <section className="landing-features" id="features">
        <div className="features-heading">
          <div>
            <p className="landing-eyebrow">ДЛЯ ВАС ДВОИХ</p>
            <h2>
              Всё ваше.
              <br />
              <em>В одном месте.</em>
            </h2>
          </div>

          <p>
            Пространство, которое вы наполняете вместе —
            день за днём, момент за моментом.
          </p>
        </div>

        <div className="features-grid">
          {features.map((feature) => (
            <article className="feature-card" key={feature.number}>
              <div className="feature-top">
                <span>{feature.number}</span>
                <span className="feature-icon">{feature.icon}</span>
              </div>

              <h3>{feature.title}</h3>
              <p>{feature.description}</p>
            </article>
          ))}
        </div>
      </section>

      <section className="landing-quote">
        <span className="quote-mark">“</span>
        <h2>
          Самое ценное —
          <br />
          то, что <em>создаётся вместе.</em>
        </h2>
        <p>TWO — ВАШ МИР ДЛЯ ДВОИХ.</p>
      </section>

      <section className="landing-final">
        <p className="landing-eyebrow">ПЕРВЫЙ ШАГ</p>
        <h2>
          Создайте
          <br />
          <em>ваш общий мир.</em>
        </h2>
        <p>
          Это пространство начинается с вас двоих.
          Остальное вы создадите вместе.
        </p>

        <Link href="/auth" className="primary-cta final-cta">
          Начать вашу историю <span>→</span>
        </Link>
      </section>

      <footer className="landing-footer">
        <Link href="/" className="landing-logo">
          TWO<span>.</span>
        </Link>
        <p>Два человека. Один общий мир.</p>
        <span>© TWO 2026</span>
      </footer>
    </main>
  );
}

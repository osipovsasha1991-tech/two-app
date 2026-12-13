import { useEffect, useState, type FormEvent } from "react";
import AppDialog from "@/components/app-dialog";
import { api, ios, type Privacy } from "./api";
import { syncWidgets } from "./device";
import { notificationStatus, setNotifications } from "./notifications";

export function PrivacyPolicy() {
  const [open, setOpen] = useState(false);
  return <>
    <button className="policy-link" type="button" onClick={() => setOpen(true)}>Политика конфиденциальности</button>
    {open && <AppDialog title="Политика конфиденциальности" onClose={() => setOpen(false)}>
      <article className="two-copy">
        <p>Проект для тестирования TWO 1.0</p>
        <h3>Что хранит TWO</h3>
        <p>Email нужен для входа и восстановления доступа. Профиль, фотографии, документы, совместные даты, записи, места, планы и расходы хранятся на сервере TWO и в файловом хранилище. Содержимое общих разделов доступно партнёру.</p>
        <h3>На этом iPhone</h3>
        <p>Сеанс хранится в Связке ключей. Face ID проверяет система. TWO не получает биометрические данные. Камера и медиатека используются по вашему выбору. У снимков могут сохраняться исходные метаданные.</p>
        <p>В календарь iPhone попадает только подтверждённое вами событие. После экспорта файлов и событий их копии остаются в выбранных приложениях.</p>
        <p>Виджеты получают только даты после вашего согласия. Их можно отключить в настройках TWO. Для доставки включённых уведомлений системе Apple нужен идентификатор устройства для уведомлений.</p>
        <h3>Доступ и удаление</h3>
        <p>Для выхода или запроса удаления откройте «Профиль» → «Настройки аккаунта». Выход удаляет сохранённый вход на этом iPhone. Удаление аккаунта и связанных данных требует отдельного подтверждения. Срок обработки показывается до отправки заявки.</p>
      </article>
    </AppDialog>}
  </>;
}

const deletion = "/api/auth/delete-account";

function DeleteAccount({ close }: { close: () => void }) {
  const [days, setDays] = useState<number | null>(null);
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    void fetch(deletion, { cache: "no-store", signal: controller.signal }).then(async reply => {
      if (!reply.ok) throw new Error();
      const info = await reply.json();
      setDays(info.available === true && Number.isSafeInteger(info.days) && info.days > 0 ? info.days : 0);
    }).catch(() => { if (!controller.signal.aborted) setDays(0); });
    return () => controller.abort();
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!days || busy) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    const body = JSON.stringify({ confirm: data.has("confirm"), currentPassword: data.get("password"), days });
    setBusy(true);
    setMessage("");
    form.reset();
    try {
      const reply = await fetch(deletion, { method: "POST", headers: { "Content-Type": "application/json" }, body });
      if (reply.status === 202 && (await reply.json()).accepted === true) setSent(true);
      else if (reply.status === 403) setMessage("Проверьте текущий пароль.");
      else if (reply.status === 429) setMessage("Слишком много попыток. Попробуйте позже.");
      else setMessage("Заявка не подтверждена. Заново откройте условия удаления.");
    } catch { setMessage("Нет подтверждения от сервера. Проверьте подключение."); }
    finally { setBusy(false); }
  }

  return <AppDialog title="Удалить аккаунт" onClose={close} closeDisabled={busy}>
    <div className="two-copy">
      {days === null ? <p role="status">Проверяем условия удаления…</p>
        : !days ? <p role="alert">Приём заявок на удаление временно недоступен. Попробуйте позже.</p>
        : sent ? <p role="status">Заявка принята. Аккаунт пока активен. Мы сообщим об удалении по email. Срок обработки в днях — {days}.</p>
        : <form onSubmit={submit} className="two-copy">
          <p>Аккаунт, личные записи и загруженные файлы будут удалены без возможности восстановления. Партнёр может потерять доступ к общим материалам. Сохраните нужные копии заранее.</p>
          <p>Заявку обработает команда TWO. Максимальный срок в днях — {days}. Подтверждение придёт по email.</p>
          <label>Текущий пароль<input name="password" autoComplete="current-password" type="password" required /></label>
          <label><input type="checkbox" name="confirm" required /> Подтверждаю удаление аккаунта и данных</label>
          {message && <p role="alert">{message}</p>}
          <button type="submit" className="two-primary" disabled={busy}>{busy ? "Отправляем…" : "Подтвердить удаление"}</button>
        </form>}
    </div>
  </AppDialog>;
}

function DeviceSettings() {
  const [state, setState] = useState<Privacy>();
  const [push, setPush] = useState({ available: false, subscribed: false });
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  useEffect(() => {
    void api.privacy({ action: "status" }).then(setState).catch(() => setMessage("Настройки устройства недоступны."));
    void notificationStatus().then(setPush).catch(() => setMessage("Не удалось проверить доступность уведомлений."));
  }, []);

  async function toggle(feature: "face" | "widgets" | "push") {
    if (!state || busy) return;
    setBusy(true);
    setMessage("");
    try {
      if (feature === "face") setState(await api.privacy({ action: "face", enabled: !state.face }));
      if (feature === "widgets") setState(state.widgets
        ? await api.privacy({ action: "clearWidgets" }) : await syncWidgets(true));
      if (feature === "push") {
        await setNotifications(!push.subscribed);
        setPush({ ...push, subscribed: !push.subscribed });
      }
    } catch {
      setMessage("Не удалось сохранить настройку. Проверьте доступ на iPhone и подключение к TWO.");
    } finally { setBusy(false); }
  }

  return <>
    <h3>На этом iPhone</h3>
    <p>Face ID защищает сохранённый вход после сворачивания. Для восстановления понадобится пароль.</p>
    <button disabled={!state || busy} aria-pressed={state?.face} onClick={() => void toggle("face")}>
      {state?.face ? "Выключить Face ID" : "Включить Face ID"}
    </button>
    <p>Виджеты покажут число дней вместе и даты ближайшего общего события и годовщины. Их могут увидеть другие люди на экране iPhone.</p>
    <button disabled={!state || busy} aria-pressed={state?.widgets} onClick={() => void toggle("widgets")}>
      {state?.widgets ? "Скрыть даты в виджетах" : "Разрешить показ дат в виджетах"}
    </button>
    {push.available ? <button disabled={!state || busy} aria-pressed={push.subscribed} onClick={() => void toggle("push")}>
      {push.subscribed ? "Отключить уведомления TWO" : "Включить уведомления TWO"}
    </button> : <p>Уведомления iPhone пока недоступны.</p>}
    {message && <p role="alert">{message}</p>}
  </>;
}

export function AccountSettings() {
  const [deleting, setDeleting] = useState(false);
  return <section className="two-settings two-copy">
    {ios && <DeviceSettings />}
    <PrivacyPolicy />
    <button type="button" className="two-danger" onClick={() => setDeleting(true)}>Удалить аккаунт</button>
    {deleting && <DeleteAccount close={() => setDeleting(false)} />}
  </section>;
}

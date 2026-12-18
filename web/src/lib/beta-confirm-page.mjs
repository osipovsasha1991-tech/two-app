import { randomBytes } from "node:crypto";

// Standalone HTML keeps the email fragment outside the PWA, analytics and server logs.
export function betaConfirmPage() {
  const nonce = randomBytes(18).toString("base64");
  const headers = {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Security-Policy": [
      "default-src 'none'", "base-uri 'none'", "object-src 'none'", "frame-ancestors 'none'",
      "form-action 'none'", "connect-src 'self'", `script-src 'nonce-${nonce}'`, `style-src 'nonce-${nonce}'`,
    ].join("; "),
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=()",
    "Cross-Origin-Opener-Policy": "same-origin",
    "Cross-Origin-Resource-Policy": "same-origin",
    "X-Robots-Tag": "noindex, nofollow, noarchive, nosnippet",
  };
  return new Response(`<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>TWO Stage · Вход</title>
<script nonce="${nonce}">
(() => {
  let link = /^#(verify|reset)=([a-f0-9]{64})$/.exec(location.hash);
  history.replaceState(null, "", "/api/beta/confirm");
  if (!link) return;
  const reset = link[1] === "reset";
  let token = link[2];
  link = null;
  document.addEventListener("DOMContentLoaded", () => {
    const byId = id => document.getElementById(id);
    const title = byId("title"), note = byId("note"), error = byId("error");
    const fields = byId("fields"), password = byId("password"), repeat = byId("repeat");
    const button = byId("submit");
    title.textContent = reset ? "Новый пароль" : "Подтвердите почту";
    note.textContent = reset
      ? "Введите новый пароль дважды. После смены пароля нужно будет войти заново."
      : "Подтвердите адрес, чтобы войти в приложение TWO Stage.";
    fields.hidden = !reset;
    button.textContent = reset ? "Сохранить пароль" : "Подтвердить адрес";
    button.hidden = false;

    function clear() {
      token = password.value = repeat.value = "";
      fields.hidden = button.hidden = true;
      error.textContent = "";
    }
    window.addEventListener("pagehide", () => {
      if (!token) return;
      clear();
      title.textContent = "Откройте письмо";
      note.textContent = "Перейдите по ссылке из письма ещё раз.";
    });
    button.addEventListener("click", async event => {
      if (!event.isTrusted || !token || button.disabled) return;
      if (reset) {
        const value = password.value;
        if (value.length < 6 || value.length > 72 || new TextEncoder().encode(value).length > 72) {
          error.textContent = "Пароль должен содержать от 6 до 72 символов и занимать до 72 байт в UTF-8.";
          return;
        }
        if (value !== repeat.value) {
          error.textContent = "Пароли не совпадают. Введите их ещё раз.";
          return;
        }
      }
      error.textContent = "";
      button.disabled = password.disabled = repeat.disabled = true;
      try {
        const response = await fetch(reset ? "/api/auth/reset-password" : "/api/auth/verify-email", {
          method: "POST", mode: "same-origin", credentials: "omit", cache: "no-store", redirect: "error",
          // Allow same-origin POST checks only after the URL has been cleaned.
          referrerPolicy: "same-origin",
          headers: { "Content-Type": "application/json", "X-TWO-Beta": "1" },
          body: JSON.stringify(reset ? { token, password: password.value } : { token }),
        });
        if (response.status === 400) {
          clear();
          title.textContent = "Ссылка недействительна";
          note.textContent = "Запросите новое письмо в TWO Stage.";
        } else if (response.status === 429) {
          error.textContent = "Слишком много попыток. Попробуйте позже.";
        } else if (response.ok && (await response.json())?.success === true) {
          clear();
          title.textContent = reset ? "Пароль изменён" : "Почта подтверждена";
          note.textContent = reset
            ? "Вернитесь в TWO Stage и войдите с новым паролем."
            : "Вернитесь в TWO Stage и войдите в свой аккаунт.";
        } else {
          throw new Error();
        }
      } catch {
        error.textContent = "Не удалось получить подтверждение. Проверьте соединение и попробуйте ещё раз.";
      } finally {
        button.disabled = password.disabled = repeat.disabled = false;
      }
    });
  }, { once: true });
})();
</script>
<style nonce="${nonce}">
* { box-sizing: border-box }
body { margin: 0; min-height: 100svh; padding: 28px 16px; display: grid; place-items: center;
  background: #f8f6f0; color: #252923; font: 16px/1.5 -apple-system, system-ui, sans-serif }
main { width: min(100%, 26rem); padding: 36px 24px; border: 1px solid #e9e5dc; border-radius: 24px;
  background: #fffefa; text-align: center; box-shadow: 0 12px 32px rgb(27 52 40 / 8%) }
strong { color: #806536; font-size: 13px; letter-spacing: .35em }
h1 { margin: 20px 0 12px; font: 2rem/1.1 Georgia, serif; overflow-wrap: anywhere }
p { color: #62655b; margin: 0 }
label { display: block; margin-top: 16px; font-size: 15px; text-align: left }
input, button { width: 100%; padding: 13px 15px; font: inherit; border-radius: 12px }
input { font-size: 16px; margin-top: 6px; border: 1px solid #898a81 }
button { margin-top: 24px; color: white; background: #254638; border: 0; cursor: pointer }
button:disabled { opacity: .6 }
:focus-visible { outline: 3px solid #806536; outline-offset: 3px }
#error:not(:empty) { margin-top: 16px; color: #8b3c30 }
</style>
</head>
<body>
<main>
  <strong>TWO</strong>
  <div role="status" aria-atomic="true">
    <h1 id="title">Откройте письмо</h1>
    <p id="note">Перейдите по полной ссылке из последнего письма TWO Stage.</p>
  </div>
  <noscript>Для подтверждения включите JavaScript в браузере.</noscript>
  <div id="fields" hidden>
    <label>Новый пароль<input id="password" type="password" autocomplete="new-password" minlength="6" maxlength="72"></label>
    <label>Повторите пароль<input id="repeat" type="password" autocomplete="new-password" minlength="6" maxlength="72"></label>
  </div>
  <p id="error" role="alert"></p>
  <button id="submit" type="button" hidden></button>
</main>
</body>
</html>`, { headers });
}

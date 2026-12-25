const tracker = "https://task-tracker-ir2t.onrender.com";

export function GET() {
  // Keep the public tracker on its own origin, isolated from TWO sessions.
  return new Response(`<!doctype html>
<html lang="ru">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Трекер задач</title>
  <style>
    body { margin: 0; background: #fafafa; font: 16px system-ui; }
    iframe { display: block; width: 100%; height: 100vh; height: 100dvh; border: 0; }
    aside { position: fixed; inset: 45% 0 auto; text-align: center; pointer-events: none; }
    span { display: inline-block; padding: 1em; background: white; border-radius: 12px; pointer-events: auto; }
  </style>
</head>
<body>
  <aside><span>Загрузка задач… <a href="${tracker}/" rel="noreferrer">Открыть на Render</a></span></aside>
  <iframe src="${tracker}/" title="Трекер задач" referrerpolicy="no-referrer"
    onload="document.querySelector('aside')?.remove()"></iframe>
</body>
</html>`, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "X-Robots-Tag": "noindex, nofollow",
    },
  });
}

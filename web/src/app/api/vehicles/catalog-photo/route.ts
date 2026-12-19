import catalog from "@/lib/car-catalog.json";
import { getCurrentUser } from "@/lib/session";
import { consumeRateLimit, jsonTooManyRequests } from "@/lib/security";

const makes: Record<string, string[]> = catalog;
const headers = { "User-Agent": "TWO-CarPreview/1.0 (https://only-two.ru)" };
const unavailable = () => new Response(null,{status:404});
const aliases: Record<string,string> = {
  "Lada (ВАЗ)":"Lada", "Li Auto (Lixiang)":"Li", "Omoda C5":"Omoda 5", "УАЗ Патриот":"UAZ Patriot", "УАЗ Хантер":"UAZ Hunter",
  "Lada (ВАЗ) 2121 (4x4)":"Lada Niva", "ГАЗ Volga Siber":"Volga Siber",
};

// Only catalog names leave this server. Never forward cookies, user photos,
// free-form entries, nicknames or a browser-supplied image URL.
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const make = params.get("make") ?? "";
  const model = params.get("model") ?? "";
  if (!Object.hasOwn(makes,make) || !makes[make].includes(model)) return unavailable();
  const user = await getCurrentUser();
  if (!user) return new Response(null,{status:401});
  if (!await consumeRateLimit("car-preview:"+user.id,300,3600)) return jsonTooManyRequests();
  const name = make + " " + model;
  let series = model.replace(/ \([^()]+\)$/, "");
  if (make === "BMW") series = series.replace(" серии"," Series").replace(/^([1-8])\d\d\w*$/,"$1 Series");
  if (make === "Mercedes-Benz") series = series.replace("-Класс","-Class").replace(/ AMG$/,"");
  const title = aliases[name] ?? (aliases[make] ?? make) + " " + series;
  for (const lang of /[а-яё]/iu.test(title) ? ["ru","en"] : ["en","ru"]) {
    try {
      const slug = encodeURIComponent((lang === "ru" && make === "Lada (ВАЗ)" && /^\d{4}$/.test(model)
        ? "ВАЗ-" + model : title).replaceAll(" ","_"));
      const article = await fetch("https://" + lang + ".wikipedia.org/api/rest_v1/page/summary/" + slug, {
        headers, signal: AbortSignal.timeout(4000), next:{revalidate:604800},
      });
      if (!article.ok) continue;
      const data = await article.json();
      if (data.type !== "standard" || !data.thumbnail?.source || !data.originalimage?.source) continue;
      const image = new URL(data.thumbnail.source);
      const original = new URL(data.originalimage.source);
      if (!["https://upload.wikimedia.org","https://thumb.wikimedia.org"].includes(image.origin) ||
          !image.pathname.startsWith("/wikipedia/commons/thumb/") ||
          !["https://upload.wikimedia.org","https://thumb.wikimedia.org"].includes(original.origin) || !original.pathname.startsWith("/wikipedia/commons/") ||
          !/\.(jpe?g|png|webp)$/i.test(original.pathname) || /logo|emblem/i.test(original.pathname)) continue;
      const photo = await fetch(image, { headers, redirect:"error", signal:AbortSignal.timeout(5000), next:{revalidate:604800} });
      const type = photo.headers.get("content-type") ?? "";
      if (!photo.ok || !/^image\/(jpeg|png|webp)$/.test(type)) continue;
      return new Response(photo.body,{ headers:{
        "Content-Type":type,"Cache-Control":"private, max-age=86400",
        "X-Photo-Source":"https://commons.wikimedia.org/wiki/File:" + original.pathname.split("/").at(original.pathname.includes("/thumb/") ? -2 : -1),
      }});
    } catch { /* Try the other language, then leave the personal upload available. */ }
  }
  return unavailable();
}

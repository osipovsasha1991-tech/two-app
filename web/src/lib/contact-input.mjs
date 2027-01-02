export const avatars = ["🌿","☀️","🌙","🌊","🐈","🍋","🌷","🦊"];
export const codePattern = /^[0-9a-f]{64}$/;
export const handlePattern = /^[a-z0-9_]{3,24}$/;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

export function contactLookup(value) {
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (codePattern.test(text)) return {code:text};
  const handle = text.replace(/^@/,"").toLowerCase();
  return handlePattern.test(handle) ? {handle} : null;
}

export function contactLink(value,origin) {
  const prefix = origin+"/space#friend=";
  const code = value.startsWith(prefix) ? value.slice(prefix.length) : "";
  return codePattern.test(code) ? code : null;
}

export function contactProfile(data) {
  if (!data || typeof data.name!=="string" || typeof data.handle!=="string") return null;
  const name=data.name.trim().normalize("NFC"), handle=data.handle.trim().replace(/^@/,"").toLowerCase();
  const {inbox,avatar}=data;
  if (!name || [...name].length>48 || /[\p{Cc}\p{Cf}<>]/u.test(name) || !avatars.includes(avatar)) return null;
  if (!["open","links","closed"].includes(inbox) || ((handle||inbox==="open")&&!handlePattern.test(handle))) return null;
  return {name,handle,avatar,inbox};
}

export function validContactCommand(data) {
  if (!data || typeof data.account!=="string" || !uuid.test(data.account)) return false;
  if (["save","issue","revoke","lookup"].includes(data.action)) return true;
  if (typeof data.id!=="string" || !uuid.test(data.id)) return false;
  if (data.action==="pair") return typeof data.enabled==="boolean";
  return ["request","accept","decline","cancel","remove","block","unblock","report"].includes(data.action);
}

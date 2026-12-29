import type { ChatSnapshot } from "@/lib/messaging/offline";
import type { Space,MediaFile } from "@/lib/offline-contract";
import type { Snapshot } from "@/lib/shopping-sync";

const store = "snapshots";
const encoder = new TextEncoder();
type Sealed = {key: CryptoKey; iv: Uint8Array<ArrayBuffer>; data: ArrayBuffer};

export function selectedShopping() {
  const selector=document.cookie.match(/(?:^|;\s*)two_shopping=([a-f0-9]{64})(?:;|$)/)?.[1];
  const epoch=document.cookie.match(/(?:^|;\s*)two_offline_epoch=([^;]+)/)?.[1];
  const binding=document.cookie.match(/(?:^|;\s*)two_offline_snapshot=([^;]+)/)?.[1];
  if ((epoch||binding) && (!epoch||binding!==epoch+"."+selector)) return;
  return selector;
}

export async function selectorFor(scope: string) {
  const bytes = await crypto.subtle.digest("SHA-256", encoder.encode(scope));
  return Array.from(new Uint8Array(bytes), x => x.toString(16).padStart(2,"0")).join("");
}

function database() {
  return new Promise<IDBDatabase>((resolve,reject) => {
    const request = indexedDB.open("two-shopping-v1", 1);
    request.onupgradeneeded = () => request.result.createObjectStore(store);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function transaction<T>(mode: IDBTransactionMode, work: (table:IDBObjectStore) => IDBRequest<T>) {
  const db = await database();
  try {
    return await new Promise<T>((resolve,reject) => {
      const tx = db.transaction(store, mode);
      const request = work(tx.objectStore(store));
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = () => reject(tx.error);
    });
  } finally { db.close(); }
}

export function requireSelected(selector: string) {
  if (selector !== selectedShopping()) throw Error("Сеанс изменился. Откройте TWO заново.");
}

// Keep large ciphertexts separate from the JSON snapshot. The descriptor and
// the ciphertext are committed together, so a failed write cannot lose a file
// or leave a pending operation pointing to a missing body.
export type PreparedFile={file:MediaFile;sealed:Sealed};
const mediaSlot=(selector:string,slot:string)=>selector+":file:"+slot;
export async function sealFile(selector:string,blob:Blob,type:string):Promise<PreparedFile> {
  requireSelected(selector);
  const file={slot:crypto.randomUUID(),size:blob.size,type,saved:Date.now()};
  const key=await crypto.subtle.generateKey({name:"AES-GCM",length:256},false,["encrypt","decrypt"]);
  const iv=crypto.getRandomValues(new Uint8Array(12));
  const additionalData=encoder.encode(mediaSlot(selector,file.slot));
  const data=await crypto.subtle.encrypt({name:"AES-GCM",iv,additionalData},key,await blob.arrayBuffer());
  requireSelected(selector);
  return {file,sealed:{key,iv,data}};
}
export async function readFileBlob(selector:string,file:MediaFile) {
  requireSelected(selector);
  const slot=mediaSlot(selector,file.slot);
  const sealed:Sealed|undefined=await transaction("readonly",t=>t.get(slot));
  if(!sealed) return;
  const bytes=await crypto.subtle.decrypt({name:"AES-GCM",iv:sealed.iv,additionalData:encoder.encode(slot)},sealed.key,sealed.data);
  requireSelected(selector);
  return new Blob([bytes],{type:file.type});
}
function mediaSlots(value?:{scope:string}) {
  const snapshot=value as Space|ChatSnapshot|undefined;
  if(snapshot&&!("pages" in snapshot)) return new Set(snapshot.pending.flatMap(p=>p.uploads.map(file=>file.slot)));
  const space=snapshot;
  return new Set([...Object.values(space?.media??{}).map(f=>f.slot),
    ...(space?.pending??[]).flatMap(op=>op.upload?[op.upload.slot]:[])]);
}

// Serialize read/decrypt/edit/encrypt across tabs without holding an IDB
// transaction over a crypto await. Network requests never hold this lock.
async function encryptedStorage<T extends {scope:string}>(selector:string, slot:string, change?: (old?: T) => T,write?:PreparedFile|PreparedFile[]): Promise<T | undefined> {
  return await navigator.locks.request("two-shopping:data:"+selector, async () => {
    requireSelected(selector);
    const sealed: Sealed | undefined = await transaction("readonly", t => t.get(slot));
    const additionalData = encoder.encode(slot);
    let previous: T | undefined;
    if (sealed) {
      const bytes = await crypto.subtle.decrypt({name:"AES-GCM",iv:sealed.iv,additionalData}, sealed.key, sealed.data);
      previous = JSON.parse(new TextDecoder().decode(bytes));
    }
    requireSelected(selector);
    if (!change) return previous;
    const next = change(previous);
    if (await selectorFor(next.scope) !== selector) throw Error("Пространство изменилось.");
    if (previous && JSON.stringify(next) === JSON.stringify(previous)) return previous;
    const key = sealed?.key ?? await crypto.subtle.generateKey({name:"AES-GCM",length:256}, false, ["encrypt","decrypt"]);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const data = await crypto.subtle.encrypt({name:"AES-GCM",iv,additionalData}, key, encoder.encode(JSON.stringify(next)));
    requireSelected(selector);
    await transaction("readwrite", t => {
      if(slot!==selector) {
        const keep=mediaSlots(next);
        for(const old of mediaSlots(previous)) if(!keep.has(old)) t.delete(mediaSlot(selector,old));
        if(write) for(const entry of Array.isArray(write)?write:[write])
          if(keep.has(entry.file.slot)) t.put(entry.sealed,mediaSlot(selector,entry.file.slot));
      }
      return t.put({key, iv, data}, slot);
    });
    return next;
  });
}

export function shoppingStorage(selector: string, change?: (old?: Snapshot) => Snapshot) {
  return encryptedStorage(selector,selector,change);
}

export function spaceStorage(selector:string, change?: (old?: Space) => Space,write?:PreparedFile) {
  return encryptedStorage(selector,selector+":space",change,write);
}

export function chatStorage(selector:string,change?:(old?:ChatSnapshot)=>ChatSnapshot,files?:PreparedFile[]) {
  return encryptedStorage(selector,selector+":chat",change,files);
}

export async function confirmShoppingExit() {
  const selector = selectedShopping();
  if (!selector || !navigator.locks) return true;
  const pending = await Promise.all([shoppingStorage(selector),spaceStorage(selector),chatStorage(selector)])
    .then(snapshots=>snapshots.some(s=>s?.pending.length)).catch(()=>true);
  return !pending || window.confirm(
    "Часть изменений ещё не отправлена. При выходе эти изменения будут удалены с устройства. Выйти?");
}

export async function forgetShopping(selector?: string) {
  if (selector && navigator.locks) {
    await navigator.locks.request("two-shopping:data:"+selector, () =>
      transaction("readwrite", t => {
        t.delete(IDBKeyRange.bound(mediaSlot(selector,""),mediaSlot(selector,"\uffff")));
        t.delete(selector+":chat");
        t.delete(selector+":space");
        return t.delete(selector);
      })).catch(() => undefined);
  }
  window.dispatchEvent(new Event("two:shopping-exit"));
  if (typeof BroadcastChannel === "function") {
    const channel = new BroadcastChannel("two-shopping");
    channel.postMessage("exit");
    channel.close();
  }
}

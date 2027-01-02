"use client";

import {useEffect,useState} from "react";
import {ConfirmationProvider} from "@/components/confirmation";
import {NotificationDeviceProvider} from "../space/notification-device";
import Messenger from "../space/messenger";
import CouplePhotos from "../space/couple-photos";
import CalendarView from "../space/calendar-view";
import {FinanceVisibility} from "../space/plan-preview";
import CollectionWorkspace from "../space/collection-workspace";
import {FriendsButton,FriendsDialog} from "../space/friends";
import {CircleButton} from "../space/circles";
import {OfflineProvider,OfflineStatus,useOfflineState} from "../space/offline-provider";
import {Shopping} from "../space/shopping";
import {ShoppingProvider} from "../space/shopping-provider";

const links=[
  ["Календарь","calendar"],["Дела","collection"],["Покупки","collection&module=shopping"],
  ["Финансы","collection&module=finance"],["Путешествия","collection&module=trips"],["Фото","memories"]
];

const noop=()=>{};

function Sections() {
  const state=useOfflineState();
  const [params,setParams]=useState<URLSearchParams>();
  useEffect(()=>{
    const read=()=>setParams(new URLSearchParams(location.search));
    const navigate=(event:Event)=>{
      const {tab,tripId,entryId,eventId,eventDate,photoId}=(event as CustomEvent).detail;
      if(tab!=="collection"&&tab!=="calendar"&&tab!=="memories") return;
      const next=new URLSearchParams({tab});
      if(photoId) next.set("photo",photoId);
      if(tripId) next.set("trip",tripId);
      if(entryId) next.set("entry",entryId);
      if(eventId) next.set("event",eventId);
      if(eventDate) next.set("date",eventDate);
      history.pushState({...history.state,twoTab:tab},"","/space?"+next);
      setParams(next);
    };
    read();
    window.addEventListener("popstate",read);
    window.addEventListener("two:navigate",navigate);
    return ()=>{
      window.removeEventListener("popstate",read);
      window.removeEventListener("two:navigate",navigate);
    };
  },[]);
  const [user,couple]=state?.scope?.split(":")??[];
  const tab=params?.get("tab");
  return <>
    {user&&<nav aria-label="Доступно офлайн" className="flex flex-wrap gap-2">
      {links.slice(0,couple?links.length:1).map(([label,path])=>
        <a key={path} href={"/space?tab="+path} className="rounded-full border border-[var(--line)] bg-[var(--paper)] px-4 py-3 text-sm text-[var(--forest)]">{label}</a>)}
      {state?.chat&&<a href="/space?tab=chats" className="rounded-full border border-[var(--line)] bg-[var(--paper)] px-4 py-3 text-sm text-[var(--forest)]">Чаты</a>}
    </nav>}
    <OfflineStatus/>
    {user&&<><FriendsDialog account={user}/><div className="my-3 grid gap-2"><FriendsButton/><CircleButton/></div></>}
    {user&&tab==="profile"&&(state?.disconnected?
      <p className="py-4 text-sm">Для профиля и настроек нужен интернет. Пока можно открыть сохранённые разделы.</p>:
      <a href="/space?tab=profile" className="block py-4 underline">Открыть профиль</a>)}
    {user&&tab==="home"&&<p className="py-4 text-sm">Для сводки на главной нажмите «Открыть TWO» после подключения. Сейчас доступны сохранённые разделы.</p>}
    {params&&tab!=="profile"&&tab!=="home"&&(user&&tab==="chats"?(state?.chat?
      <Messenger key={user} account={user} push={false} active badge={noop} invite={noop}/>:
      <p className="py-4 text-sm">{state?.chatLoading?"Открываем переписку…":"Чтобы сохранить переписку, откройте чат с интернетом."}</p>):user&&(tab==="calendar"||!couple)?
      <CalendarView accountKey={state!.scope!} hasCouple={!!couple} focusEventId={params.get("event")} focusEventDate={params.get("date")}/>:
      user&&tab==="memories"?<CouplePhotos focusPhotoId={params.get("photo")}/>:
      user&&tab==="collection"&&params.get("module")!=="shopping"?
        <CollectionWorkspace currentUserId={user} members={state!.members} focusTripId={params.get("trip")} focusEntryId={params.get("entry")}/>:
        <Shopping/>)}
  </>;
}

export default function OfflineShell() {
  return <OfflineProvider><ShoppingProvider><ConfirmationProvider><FinanceVisibility>
    <NotificationDeviceProvider account="" onSettings={noop}><Sections/></NotificationDeviceProvider>
  </FinanceVisibility></ConfirmationProvider></ShoppingProvider></OfflineProvider>;
}

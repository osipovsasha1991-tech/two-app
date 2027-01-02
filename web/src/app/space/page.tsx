"use client";
import {ShoppingProvider} from "./shopping-provider";
import {confirmShoppingExit,forgetShopping,selectedShopping} from "./shopping-storage";
import {OfflineProvider,OfflineStatus} from "./offline-provider";
import BudgetPanel from "./budget";
import { FinanceVisibility, HomePlan } from "./plan-preview";
import { Shortcuts, openSection } from "./home-design";
import {ConfirmationProvider} from "@/components/confirmation";
import { Shopping } from "./shopping";
import { DEFAULT_DESIGN, HomeDesignPicker, StyledHome, readHomeDesign, type HomeDesign } from "./home-design";
import "./space-themes.css";
import { useUpdateBlocker } from "../pwa-activity";
import { APP_VERSION } from "../pwa-version";
import {ShareProvider} from "./smart-cards";

import { useState, useEffect, useCallback, useRef, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import Image from "next/image";
import RetryablePhotoImage from "@/components/retryable-photo-image";
import CoupleEntries from "@/app/space/couple-entries";
import CollectionWorkspace from "@/app/space/collection-workspace";
import InvitePanel from "@/app/space/invite-panel";
import Messenger from "./messenger";
import { FriendsButton, FriendsDialog, rememberFriendInvitation } from "./friends";
import CouplePhotos from "@/app/space/couple-photos";
import CalendarView from "@/app/space/calendar-view";
import ProfilePanels from "@/app/space/profile-panels";
import VehiclesPanel from "@/app/space/vehicles-panel";
import NotificationCenter from "@/app/space/notification-center";
import { NotificationDeviceProvider } from "./notification-device";
import AppDialog from "@/components/app-dialog";
import { imageContentType, uploadPresignedImage } from "@/lib/image-upload-client.mjs";
import { CALENDAR_DATA_UPDATED_EVENT, notifyCalendarDataUpdated } from "@/lib/calendar-refresh.mjs";
import { currentHomeEvent, russianDayCount, russianDayNoun, russianDuration } from "@/lib/home-summary-core.mjs";

const tabs = [
  { id: "home", label: "Сегодня" },
  { id: "calendar", label: "Календарь" },
  { id: "chats", label: "Чат" },
  { id: "memories", label: "Фото" },
  { id: "collection", label: "Дела" },
  { id: "profile", label: "Профиль" },
];

const tabIcons: Record<string, string> = {
  home: "M3.5 10 12 3l8.5 7v9a2 2 0 0 1-2 2H15v-7H9v7H5.5a2 2 0 0 1-2-2Z",
  calendar: "M6 5h12a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V8a3 3 0 0 1 3-3ZM8 3v4m8-4v4M3 10h18M8 14h.2m3.8 0h.2m3.8 0h.2M8 17.5h.2m3.8 0h.2",
  memories: "M6 4h15v14H6z M3 7v14h15M6 15l4-4 4 3 3-4 4 5M11 8h.1",
  collection: "M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z",
  chats: "M21.5 11.6a9.3 8.8 0 0 1-9.5 8.8 11 11 0 0 1-4.4-.9L3 21l1.2-4.6a8.6 8.6 0 0 1-1.7-4.8 9.5 8.8 0 0 1 19 0ZM8 10h8m-8 4h5",
  profile: "M16 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0ZM4 21a8 7 0 0 1 16 0",
};
const profileSections = [
  ["basic", "Участники", tabIcons.profile],
  ["preferences", "Предпочтения", "M5 3h14v18H5zM9 8h6M9 12h4"],
  ["wishlist", "Желания и сюрпризы", "M3 9h18v4H3zM5 13v8h14v-8M12 9v12M12 9c-8 0-7-7-3-6 2 0 3 4 3 6s8-1 6-5c-3-4-6 1-6 5"],
  ["dates", "Памятные даты", tabIcons.calendar],
  ["we", "Наше пространство", "M12 20H2a5 5 0 0 1 10 0ZM10 9a3 3 0 1 1-6 0 3 3 0 1 1 6 0ZM14 20h8a5 5 0 0 0-8-4M20 9a3 3 0 1 1-6 0 3 3 0 1 1 6 0Z"]
] as const;

export type CoupleMember = {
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

export type HomeSummary = {
  couple: { id: string; name: string; role: string; coverPhotoUrl: string | null } | null;
  daysTogether?: number | null;
  daysInTwo?: number | null;
  daysFromRelationshipStart?: boolean;
  relationshipDuration?: { years: number; months: number; days: number } | null;
  relationshipStartDate?: string | null;
  nextEvents?: Array<{ id: string; title: string; startsAt: string; endsAt?: string | null; allDay: boolean; category: string; relativeDate?: string }>;
  nextTrip?: { id: string; tripId: string; calendarEventId: string | null; title: string; startsAt: string; allDay: boolean; category: string; daysUntil: number } | null;
  nextTasks?: Array<{ id: string; title: string; dueDate: string; priority: string; assignee: string }>;
  partnerWishlist?: Array<{ id: string; title: string; category: string; priority: number }>;
  suggestions?: Array<{ category: string; answer: string }>;
  memoryPeriod?: "day" | "month" | "random";
  recentMemories?: Array<{ id: string; caption: string; taken_at: string | null; url: string }>;
  onThisDay?: Array<{ id: string; caption: string; taken_at: string; url: string }>;
  financeOverview?: Array<{ currency: string; amount: string; expenseCount: number }>;
  errors?: string[];
};

export default function Home() {
  const router = useRouter();

  const [activeTab, setActiveTab] = useState("home");
  const activeTabRef = useRef(activeTab);
  activeTabRef.current = activeTab;
  const [visitedTabs, setVisitedTabs] = useState<string[]>(["home"]);
  const [profileSection, setProfileSection] = useState<(typeof profileSections)[number][0]>("basic");
  const [profileSettings, setProfileSettings] = useState(false);
  const [vehicleTarget, setVehicleTarget] = useState<string | null>(null);
  const [checkingAuth, setCheckingAuth] = useState(true);
  const [chatPush,setChatPush]=useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [chatAccount,setChatAccount]=useState("");
  const [unread,setUnread]=useState(0);

  const [signOutError, setSignOutError] = useState(false);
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
  const [homeDesign, setHomeDesign] = useState<HomeDesign>(DEFAULT_DESIGN);
  useEffect(() => {
    const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    if (checkingAuth || !meta || homeDesign === "classic") return;
    const original = meta.content;
    meta.content = getComputedStyle(document.documentElement).getPropertyValue("--color-background").trim();
    return () => { meta.content = original; };
  }, [homeDesign, checkingAuth]);

  const [profileName, setProfileName] = useState("");
  const [profileBirthday, setProfileBirthday] = useState("");
  const [profileBirthdayVisibility, setProfileBirthdayVisibility] = useState<"private" | "partner">("partner");
  const [profileGender, setProfileGender] = useState("");
  const [profileCity, setProfileCity] = useState("");
  const [profileMessage, setProfileMessage] = useState("");
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileAvatar, setProfileAvatar] = useState<string | null>(null);
  const [avatarPreview, setAvatarPreview] = useState<string | null>(null);
  const [selectedAvatarFile, setSelectedAvatarFile] = useState<File | null>(null);
  const [avatarProgress, setAvatarProgress] = useState(0);
  const [avatarStage, setAvatarStage] = useState<"uploading" | "processing" | null>(null);
  const [avatarMessage, setAvatarMessage] = useState("");
  const [uploadingAvatar, setUploadingAvatar] = useState(false);
  useUpdateBlocker(uploadingAvatar || !!selectedAvatarFile || savingProfile);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [blockTarget, setBlockTarget] = useState("");
  const partnerToBlock = profileId && members.length === 2 && members.some(m => m.user_id === profileId)
    ? members.find(m => m.user_id !== profileId)?.user_id : undefined;
  const [savedSummary, setHomeSummary] = useState<HomeSummary | null>(null);
  const [homeTime, setHomeTime] = useState(() => Date.now());
  const homeToday = new Date(homeTime - new Date(homeTime).getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  const homeSummary = savedSummary?.nextEvents ? { ...savedSummary,
    nextEvents: savedSummary.nextEvents.filter(event => currentHomeEvent(event, homeTime, homeToday)),
  } : savedSummary;
  const homeSummaryRef = useRef<HomeSummary | null>(null);
  const [homeSummaryLoadError, setHomeSummaryLoadError] = useState(false);
  const [homeSummaryRetryCount, setHomeSummaryRetryCount] = useState(0);
  const [tripAlbumBusy, setTripAlbumBusy] = useState(false);
  const [tripAlbumMessage, setTripAlbumMessage] = useState("");
  const [focusCollectionEntryId, setFocusCollectionEntryId] = useState<string | null>(null);
  const [focusTripId, setFocusTripId] = useState<string | null>(null);
  const [focusWishlistItemId, setFocusWishlistItemId] = useState<string | null>(null);
  const [focusPhotoId, setFocusPhotoId] = useState<string | null>(null);
  const [reminderMissing,setReminderMissing]=useState(false);
  const [focusCalendarEventId, setFocusCalendarEventId] = useState<string | null>(null);
  const [focusCalendarEventDate, setFocusCalendarEventDate] = useState<string | null>(null);
  const [calendarCreateEventRequested, setCalendarCreateEventRequested] = useState(false);
  const tabScrollPositions = useRef(new Map<string, number>());
  const pendingScrollRestore = useRef<number | null>(null);

  const clearCollectionFocus = useCallback(() => setFocusCollectionEntryId(null), []);
  const clearCalendarFocus = useCallback(() => { setFocusCalendarEventId(null); setFocusCalendarEventDate(null); }, []);
  const clearCalendarCreateEventRequest = useCallback(() => setCalendarCreateEventRequested(false), []);

  function retryHomeSummary() {
    setHomeSummaryLoadError(false);
    setHomeSummaryRetryCount((current) => current + 1);
  }

  function activateTab(tab: string, updateUrl = true) {
    if (!tabs.some((item) => item.id === tab)) return;
    if (typeof window !== "undefined") {
      tabScrollPositions.current.set(activeTabRef.current, window.scrollY);
      pendingScrollRestore.current = tabScrollPositions.current.get(tab) ?? 0;
    }
    if (tab !== "profile") setFocusWishlistItemId(null);
    if (tab !== "memories") setFocusPhotoId(null);
    setProfileSettings(false);
    setVehicleTarget(null);
    setActiveTab(tab);
    setVisitedTabs((current) => current.includes(tab) ? current : [...current, tab]);
    if (updateUrl && typeof window !== "undefined") {
      window.history.pushState({ ...(window.history.state ?? {}), twoTab: tab, twoProfileSettings: false, twoScrollY: tabScrollPositions.current.get(activeTab) ?? window.scrollY }, "", `/space?tab=${encodeURIComponent(tab)}`);
    }
  }

  useEffect(() => {
    const scrollY = pendingScrollRestore.current;
    pendingScrollRestore.current = null;
    // A vehicle deep link scrolls to its panel on mount, including the list-only
    // link (empty string). Restoring the tab position would undo that scroll.
    if (scrollY === null || vehicleTarget !== null) return;
    const frame = requestAnimationFrame(() => window.scrollTo({ top: scrollY, behavior: "instant" }));
    return () => cancelAnimationFrame(frame);
  }, [activeTab, vehicleTarget]);

  function openPartnerWishlistItem(itemId: string) {
    setProfileSection("wishlist");
    setFocusWishlistItemId(itemId);
    activateTab("profile");
  }

  function openRecentMemory(photoId: string) {
    setFocusPhotoId(photoId);
    activateTab("memories");
  }

  const coupleNames = members.map((member) => member.display_name?.trim()).filter((name): name is string => Boolean(name)).join(" & ");
  const coupleCreatedDate = couple?.created_at
    ? new Date(couple.created_at).toISOString().slice(0, 10).split("-").reverse().join(".")
    : "—";

  async function handleSignOut() {
    if (!await confirmShoppingExit()) return;
    const shopping = selectedShopping();
    setSigningOut(true);
    setSignOutError(false);

    try {
      if ("serviceWorker" in navigator) {
        try {
          const registration = await navigator.serviceWorker.getRegistration();
          const subscription = await registration?.pushManager.getSubscription();
          if (subscription) {
            await fetch("/api/notifications/push-subscription", {
              method: "DELETE",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ endpoint: subscription.endpoint }),
              cache: "no-store",
            });
            await subscription.unsubscribe();
          }
        } catch {
          // A signed-out device should stop local push where possible; stale endpoints are removed on delivery.
        }
      }

      const response = await fetch("/api/auth/logout", {
        method: "POST",
      });

      if (!response.ok) {
        throw new Error("Не удалось выйти из аккаунта.");
      }

      await forgetShopping(shopping);
      setUnread(0);
      void navigator.clearAppBadge?.().catch(()=>{});
      setChatAccount("");
      if (typeof BroadcastChannel==="function") {
        const channel=new BroadcastChannel("two-session");
        channel.postMessage("logout");
        channel.close();
      }
      router.replace("/auth");
      router.refresh();
    } catch {
      setSignOutError(true);
      setSigningOut(false);
    }
  }

  async function createTripAlbum() {
    const trip = homeSummary?.nextTrip;
    if (!trip) return;
    setTripAlbumBusy(true);
    setTripAlbumMessage("");
    try {
      const response = await fetch("/api/couples/albums", {
        method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: trip.title, description: "Воспоминания о путешествии", calendarEventId: trip.calendarEventId }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Не удалось создать альбом.");
      activateTab("memories");
    } catch (error) {
      setTripAlbumMessage(error instanceof Error ? error.message : "Не удалось создать альбом.");
    } finally { setTripAlbumBusy(false); }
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
    if (!await confirmShoppingExit()) return;
    const shopping = selectedShopping();
    const solo = members.length === 1;
    setLeavingCouple(true);
    setLeaveMessage("");
    try {
      const response = await fetch(blockTarget ? "/api/safety/block" : "/api/couples/leave", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(blockTarget ? {partnerId:blockTarget,confirm:true} : { confirmSoloSpaceDeletion: solo }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Не удалось выйти из пространства.");
      await forgetShopping(shopping);
      setConfirmLeave(false);
      setBlockTarget("");
      setCouple(null);
      setMembers([]);
      setActiveTab("home");
      window.history.replaceState(null, "", "/space");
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
        body: JSON.stringify({ displayName: profileName, birthday: profileBirthday || null, birthdayVisibility: profileBirthdayVisibility, gender: profileGender || null, city: profileCity || null }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Не удалось сохранить имя.");
      setProfileName(result.profile.displayName);
      setProfileBirthday(result.profile.birthday ?? "");
      setProfileBirthdayVisibility(result.profile.birthdayVisibility ?? "partner");
      setProfileGender(result.profile.gender ?? "");
      setProfileCity(result.profile.city ?? "");
      setMembers((current) => current.map((member) => member.user_id === profileId ? { ...member, display_name: result.profile.displayName } : member));
      notifyCalendarDataUpdated();
      setProfileMessage("Имя сохранено.");
    } catch (error) {
      setProfileMessage(error instanceof Error ? error.message : "Не удалось сохранить имя.");
    } finally {
      setSavingProfile(false);
    }
  }

  async function handleAvatarChange(file: File | undefined) {
    if (!file) return;
    setSelectedAvatarFile(file);
    setAvatarPreview(URL.createObjectURL(file));
    await uploadAvatarFile(file);
  }

  async function uploadAvatarFile(file: File) {
    const contentType = imageContentType(file);
    if (!contentType || file.size < 1 || file.size > 40 * 1024 * 1024) {
      setAvatarMessage("Выберите JPEG, PNG, WebP, HEIC или HEIF размером до 40 МБ.");
      return;
    }
    setUploadingAvatar(true);
    setAvatarMessage("");
    setAvatarProgress(0);
    setAvatarStage("uploading");
    let uploadId: string | null = null;
    try {
      const start = await fetch("/api/profile/avatar", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "upload", contentType }) });
      const upload = await start.json();
      if (!start.ok) throw new Error(upload.error || "Не удалось начать загрузку.");
      uploadId = upload.id as string;
      await uploadPresignedImage(upload.url as string, upload.fields as Record<string, string>, file, { onProgress: setAvatarProgress });
      setAvatarStage("processing");
      const complete = await fetch("/api/profile/avatar", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "complete", id: upload.id }) });
      const result = await complete.json();
      if (!complete.ok) throw new Error(result.error || "Не удалось сохранить фото.");
      setProfileAvatar(`${result.avatarUrl}?v=${Date.now()}`);
      setAvatarPreview(null);
      setSelectedAvatarFile(null);
      setAvatarProgress(100);
      setMembers((current) => current.map((member) => member.user_id === profileId ? { ...member, avatar_url: `${result.avatarUrl}?userId=${encodeURIComponent(profileId)}&v=${Date.now()}` } : member));
      setAvatarMessage("Фото профиля обновлено.");
    } catch (error) {
      if (uploadId) await fetch("/api/profile/avatar", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "cancel", id: uploadId }) }).catch(() => undefined);
      setAvatarMessage(error instanceof Error ? error.message : "Не удалось обновить фото профиля.");
    } finally { setUploadingAvatar(false); setAvatarStage(null); }
  }

  async function handleAvatarRemove() {
    setUploadingAvatar(true);
    setAvatarMessage("");
    try {
      const response = await fetch("/api/profile/avatar", { method: "DELETE" });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Не удалось удалить фото профиля.");
      setProfileAvatar(null);
      setAvatarPreview(null);
      setSelectedAvatarFile(null);
      setMembers((current) => current.map((member) => member.user_id === profileId ? { ...member, avatar_url: null } : member));
      setAvatarMessage("Фото профиля удалено.");
    } catch (error) {
      setAvatarMessage(error instanceof Error ? error.message : "Не удалось удалить фото профиля.");
    } finally { setUploadingAvatar(false); }
  }

  useEffect(() => {
    let active = true;

    rememberFriendInvitation();
    async function checkAccess() {
      try {
        const authResponse = await fetch("/api/auth/me", {
          cache: "no-store",
        });

        if (!authResponse.ok) {
          const hint=new URLSearchParams(location.search).get("push");
          const reminder=new URLSearchParams(location.search).get("reminder");
          if (reminder && /^two-[a-f0-9]{24}$/.test(reminder)) {
            router.replace("/auth?next="+encodeURIComponent("/space?tab=calendar&reminder="+reminder));
            return;
          }
          router.replace(hint && /^[a-f0-9]{32}$/.test(hint)?"/auth?next="+encodeURIComponent("/space?tab=chats&push="+hint):"/auth?next=/");
          return;
        }

        const account=await authResponse.json();
        if (active) {
          setProfileId(account.user.id);
          setHomeDesign(readHomeDesign(account.user.id));
        }
        if(active && account.messagingEnabled){setChatAccount(account.user.id);setChatPush(account.messengerPush===true);}
        const coupleResponse = await fetch("/api/couples/mine", {
          cache: "no-store",
        });

        if (!coupleResponse.ok) {
          router.replace("/setup");
          return;
        }

        const data = await coupleResponse.json();
        if (!active) return;

        setCouple(data.couple);
        setCoupleNameDraft(data.couple?.name ?? "");
        setMembers(data.members || []);
        setCheckingAuth(false);

        try {
          const profileResponse = await fetch("/api/profile", { cache: "no-store" });
          if (!profileResponse.ok) throw new Error("profile_unavailable");
          const profileData = await profileResponse.json();
          if (!active) return;
          setProfileId(profileData.profile.id);
          setProfileName(profileData.profile.displayName);
          setProfileAvatar(profileData.profile.avatarUrl);
          setProfileBirthday(profileData.profile.birthday ?? "");
          setProfileBirthdayVisibility(profileData.profile.birthdayVisibility ?? "partner");
          setProfileGender(profileData.profile.gender ?? "");
          setProfileCity(profileData.profile.city ?? "");
        } catch {
          if (active) setProfileMessage("Не удалось загрузить профиль. Попробуйте открыть раздел позже.");
        }
      } catch {
        if (!active) return;
        if (selectedShopping()) {
          window.location.replace("/offline-shopping" + window.location.search);
          return;
        }
        router.replace("/auth");
      }
    }

    checkAccess();

    return () => {
      active = false;
    };
  }, [router]);

  useEffect(() => {
    let resolving: AbortController | undefined;
    const syncTab = (event?: PopStateEvent) => {
      resolving?.abort();
      const params = new URLSearchParams(window.location.search);
      const reminder = params.get("reminder");
      if (reminder && /^two-[a-f0-9]{24}$/.test(reminder)) {
        resolving = new AbortController();
        const {signal} = resolving;
        const original = location.href;
        void fetch("/api/notifications?reminder=" + reminder, {cache:"no-store",signal})
          .then(response => response.ok ? response.json() : null)
          .then(data => {
            if (signal.aborted || original !== location.href) return;
            if (!data?.target) { setReminderMissing(true); return; }
            setReminderMissing(false);
            const target = new URLSearchParams(data.target);
            history.replaceState(history.state, "", "/space?" + target);
            syncTab();
          }).catch(() => { if (!signal.aborted) setReminderMissing(true); });
      }
      const requested = params.get("tab") || "home";
      const vehicle = (requested === "profile" || requested === "collection") && params.get("vehicles") === "1";
      const tab = vehicle ? "collection" : requested;
      if (vehicle && requested === "profile") {
        params.set("tab", tab);
        params.delete("section");
        params.delete("settings");
        window.history.replaceState({ ...window.history.state, twoTab: tab, twoProfileSettings: false }, "", "/space?" + params);
      }
      if (!reminder) setReminderMissing(false);
      const nextTab = tabs.some((item) => item.id === tab) ? tab : "home";
      pendingScrollRestore.current = typeof event?.state?.twoScrollY === "number"
        ? event.state.twoScrollY
        : tabScrollPositions.current.get(nextTab) ?? 0;
      if (tabs.some((item) => item.id === tab)) setActiveTab(tab);
      setVisitedTabs((current) => current.includes(nextTab) ? current : [...current, nextTab]);
      setFocusCollectionEntryId(params.get("entry"));
      setFocusTripId(params.get("trip"));
      setFocusCalendarEventId(params.get("event"));
      setFocusCalendarEventDate(params.get("eventDate"));
      setFocusPhotoId(params.get("photo"));
      const wish=params.get("wish");
      const section=params.get("section");
      const profileTab = profileSections.find(([id]) => id === section);
      if (tab === "profile" && profileTab) setProfileSection(profileTab[0]);
      if(tab==="profile"&&wish){setProfileSection("wishlist");setFocusWishlistItemId(wish);}
      // Legacy calendar links also include settings=1.
      setProfileSettings(!vehicle && (event?.state?.twoProfileSettings === true || params.get("settings") === "1"));
      // Empty string opens the vehicle list without targeting a particular car.
      setVehicleTarget(vehicle ? (params.get("car") ?? "") : null);
      // Consume deep links before AppDialog pushes its own history entry.
      const requestEditor = params.get("createEvent") === "1";
      if (requestEditor) {
        const url = new URL(window.location.href);
        url.searchParams.delete("createEvent");
        window.history.replaceState(window.history.state, "", url);
      }
      setCalendarCreateEventRequested(requestEditor && tab === "calendar");
    };
    syncTab();
    window.addEventListener("popstate", syncTab);
    return () => { resolving?.abort(); window.removeEventListener("popstate", syncTab); };
  }, []);

  useEffect(() => {
    function rememberSection() {
      if (activeTab !== "profile") return;
      const url = new URL(location.href);
      url.searchParams.set("section", profileSection);
      history.replaceState(history.state, "", url);
    }
    window.addEventListener("two:before-update", rememberSection);
    return () => window.removeEventListener("two:before-update", rememberSection);
  }, [activeTab, profileSection]);

  useEffect(() => {
    const navigate = (event: Event) => {
      const detail = (event as CustomEvent<unknown>).detail;
      if (!detail || typeof detail !== "object") return;
      const data = detail as Record<string, unknown>;
      const vehicle = (data.tab === "collection" || data.tab === "profile") &&
        typeof data.vehicleId === "string" && /^[a-f0-9-]{36}$/u.test(data.vehicleId) ? data.vehicleId : null;
      const tab = vehicle ? "collection" : data.tab;
      if (typeof tab !== "string" || !tabs.some((item) => item.id === tab)) return;
      const entryId = typeof data.entryId === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(data.entryId) ? data.entryId : null;
      const tripId = typeof data.tripId === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(data.tripId) ? data.tripId : null;
      const eventId = typeof data.eventId === "string" && (
        /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(data.eventId) ||
        /^auto-vehicle-[a-f0-9-]{36}-(osago|kasko|service)-\d{4}-\d{2}-\d{2}$/u.test(data.eventId)
      ) ? data.eventId : null;
      const photoId = typeof data.photoId === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(data.photoId) ? data.photoId : null;
      const eventDate = typeof data.eventDate === "string" && Number.isFinite(Date.parse(data.eventDate)) ? data.eventDate : null;
      tabScrollPositions.current.set(activeTabRef.current, window.scrollY);
      pendingScrollRestore.current = 0;
      setActiveTab(tab);
      setVisitedTabs((current) => current.includes(tab) ? current : [...current, tab]);
      setFocusPhotoId(tab === "memories" ? photoId : null);
      setFocusCollectionEntryId(entryId);
      setFocusTripId(tab === "collection" ? tripId : null);
      setFocusCalendarEventId(eventId);
      setFocusCalendarEventDate(eventDate);
      setCalendarCreateEventRequested(data.createEvent === true);
      const params = new URLSearchParams({ tab });
      if (entryId) params.set("entry", entryId);
      if (tripId && tab === "collection") params.set("trip", tripId);
      const direct=tab==="collection"&&typeof data.module==="string";
      if(direct&&data.module)params.set("module",String(data.module));
      if (eventId) params.set("event", eventId);
      if (eventDate) params.set("eventDate", eventDate);
      if (photoId && tab === "memories") params.set("photo", photoId);
      // Opening the editor is a one-shot action, not the underlying calendar URL.
      if (vehicle) {
        params.set("vehicles", "1");
        params.set("car", vehicle);
      }
      setProfileSettings(false);
      setVehicleTarget(vehicle);
      window.history.pushState({ ...(window.history.state ?? {}), twoTab: tab, twoProfileSettings: false, twoScrollY: tabScrollPositions.current.get(activeTabRef.current) ?? window.scrollY }, "", `/space?${params.toString()}`);
      if(direct)window.dispatchEvent(new Event("two:collection-link"));
    };
    window.addEventListener("two:navigate", navigate);
    return () => window.removeEventListener("two:navigate", navigate);
  }, []);

  useEffect(() => {
    const updateCover = (event: Event) => {
      const detail = (event as CustomEvent<unknown>).detail;
      if (!detail || typeof detail !== "object") return;
      const photoId = (detail as Record<string, unknown>).photoId;
      if (typeof photoId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(photoId)) return;
      setHomeSummary((current) => current?.couple ? { ...current, couple: { ...current.couple, coverPhotoUrl: `/api/couples/photos/${photoId}` } } : current);
    };
    window.addEventListener("two:couple-cover-updated", updateCover);
    return () => window.removeEventListener("two:couple-cover-updated", updateCover);
  }, []);

  useEffect(() => {
    if (checkingAuth) return;
    let active = true;
    let request = 0;
    const refresh = async () => {
      const current = ++request;
      setHomeTime(Date.now());
      try {
        const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
        const response = await fetch("/api/home/summary", { cache: "no-store", headers: { "X-Two-Time-Zone": timeZone } });
        const result = await response.json();
        if (!response.ok) throw new Error("home_summary_unavailable");
        if (active && current === request) {
          setHomeTime(Date.now());
          const summary = result as HomeSummary;
          homeSummaryRef.current = summary;
          setHomeSummary(summary);
          setHomeSummaryLoadError(false);
        }
      } catch {
        if (active && !homeSummaryRef.current) setHomeSummaryLoadError(true);
      }
    };
    void refresh();
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") void refresh(); }, 60000);
    const resume = () => { if (!document.hidden) void refresh(); };
    document.addEventListener("visibilitychange", resume);
    window.addEventListener("focus", refresh);
    window.addEventListener(CALENDAR_DATA_UPDATED_EVENT, refresh);
    return () => { active = false; window.clearInterval(timer); document.removeEventListener("visibilitychange", resume); window.removeEventListener("focus", refresh); window.removeEventListener(CALENDAR_DATA_UPDATED_EVENT, refresh); };
  }, [checkingAuth, couple?.id, homeSummaryRetryCount]);

  const anniversary = !!homeSummary?.onThisDay?.length;
  const memories = anniversary ? homeSummary?.onThisDay : homeSummary?.recentMemories;
  const memoryTitle = anniversary ? "В этот день год назад" :
    homeSummary?.memoryPeriod === "month" ? "В этом месяце год назад" : "Недавние воспоминания";
  const memorySection = homeSummary?.errors?.includes("recentMemories") ? (
    <section role="status" className="home-section-error"><p>Не удалось загрузить воспоминания.</p>
      <button type="button" onClick={retryHomeSummary}>Повторить</button></section>
  ) : memories?.length ? (
    <section className="rounded-[1.75rem] border border-[var(--line)] p-5">
      <div className="flex items-center justify-between gap-3">
        <h2 className="font-serif text-2xl">{memoryTitle}</h2>
        <button type="button" onClick={() => activateTab("memories")} className="text-sm">Все фото</button>
      </div>
      <div className="mt-4 grid grid-cols-3 gap-2">
        {memories.map((photo) => <RetryablePhotoImage key={photo.id} src={photo.url} alt={photo.caption || "Момент из вашей истории"}
          width={240} height={240} onOpen={() => openRecentMemory(photo.id)}
          containerClassName="aspect-square overflow-hidden rounded-xl" imageClassName="aspect-square w-full object-cover" />)}
      </div>
    </section>
  ) : null;
  const firstEvent = homeSummary?.nextEvents?.[0];
  useEffect(() => {
    if (!firstEvent || firstEvent.allDay) return;
    const deadline = Math.max(Date.parse(firstEvent.endsAt || firstEvent.startsAt), Date.parse(firstEvent.startsAt));
    const delay = deadline - Date.now() + 1;
    if (!Number.isFinite(delay) || delay > 86_400_000) return;
    const timer = window.setTimeout(() => setHomeTime(Date.now()), Math.max(0, delay));
    return () => window.clearTimeout(timer);
  }, [firstEvent]);

  useEffect(() => () => { if (avatarPreview?.startsWith("blob:")) URL.revokeObjectURL(avatarPreview); }, [avatarPreview]);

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

  const createEventButton = <button data-button-variant="primary" type="button" onClick={() => window.dispatchEvent(new CustomEvent("two:navigate", { detail: { tab: "calendar", createEvent: true } }))} className="w-full rounded-xl bg-[var(--forest)] px-4 py-3 text-sm font-medium text-white hover:bg-[var(--forest-light)]">Создать событие</button>;
  const noPlans = homeSummary && !homeSummary.errors?.includes("nextEvents") && !homeSummary.nextEvents?.length;
  return (
    <main className="app-shell" data-home-design={homeDesign} data-current={activeTab}>

      <OfflineProvider key={profileId+":"+(couple?.id??"")} scope={profileId+":"+(couple?.id??"")}>
      <ShoppingProvider scope={couple && profileId ? profileId+":"+couple.id : ""}>
      <NotificationDeviceProvider account={signingOut ? "" : profileId} onSettings={() => {
        activateTab("profile", false);
        setProfileSettings(true);
        window.history.pushState({ ...window.history.state, twoTab: "profile", twoProfileSettings: true, twoScrollY: 0 }, "", "/space?tab=profile&settings=1");
      }}>
      <ConfirmationProvider>
        <FinanceVisibility key={profileId}>
        <header className="topbar">
          {activeTab==="home"&&<div className="two-profile"><button type="button" aria-label="Открыть профиль" onClick={()=>activateTab("profile")}>
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.55" aria-hidden="true"><circle cx="12" cy="12" r="9.5"/><circle cx="12" cy="9" r="3" fill="currentColor"/><path d="M5 18q7-8 14 0a10 10 0 0 1-14 0" fill="currentColor"/></svg>
          </button></div>}
          {activeTab==="home" && <button type="button" aria-label="Добавить событие" onClick={() => window.dispatchEvent(new CustomEvent("two:navigate", { detail: { tab: "calendar", createEvent: true } }))} className="relative inline-flex min-h-11 min-w-11 items-center justify-center rounded-full border border-[var(--line)] bg-[var(--paper)] text-xl text-[var(--ink)] shadow-sm transition hover:border-[var(--gold)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--gold)]">
            <svg aria-hidden="true" viewBox="0 0 24 24" className="h-5 w-5 fill-none stroke-current" strokeWidth="1.7" strokeLinecap="round"><path d="M12 4v16M4 12h16"/></svg>
          </button>}
          <div className="brand">TWO<span>.</span></div>
          {activeTab==="home" && <NotificationCenter />}
        </header>
        <ShareProvider account={!signingOut&&members.length===2?chatAccount:""}><div className="content">
        <OfflineStatus/>
        {profileId&&!signingOut&&<FriendsDialog key={profileId} account={profileId}/>}
        {!chatAccount && activeTab==="chats" && <FriendsButton/>}
        {chatAccount && !signingOut && <Messenger push={chatPush} key={chatAccount} account={chatAccount} active={activeTab==="chats"} badge={setUnread}
          invite={()=>{if(!couple){router.push("/setup");return;}activateTab("profile");setProfileSection("we");}} />}
        {!chatAccount && activeTab==="chats" && <button onClick={()=>activateTab("home")}>Чаты недоступны · На главную</button>}
        {visitedTabs.includes("home") && <div data-space-tab="home" hidden={activeTab !== "home"}>
            {homeDesign !== "classic" ? (
              <StyledHome design={homeDesign} key={profileId+":"+couple?.id} account={profileId} active={activeTab==="home"} summary={homeSummary} failed={homeSummaryLoadError}
                retry={retryHomeSummary} navigate={activateTab} setup={() => router.push("/setup")}
                hasCouple={!!couple} name={coupleNames || couple?.name || profileName || "Ваше пространство"} />
            ) : <div className="home-overview">
              <section className="welcome relative has-[img]:pr-16">
                <p className="eyebrow">{couple ? "ВАШЕ ОБЩЕЕ ПРОСТРАНСТВО" : "ВАШ ЛИЧНЫЙ МИР"}</p>
                <h1>{couple ? coupleNames || couple.name || "Ваше пространство" : <>{profileName || "Добро пожаловать"}, <em>это TWO.</em></>}</h1>

                {homeSummary?.couple?.coverPhotoUrl && <Image src={homeSummary.couple.coverPhotoUrl} alt="Общая фотография пары" width={1200} height={600} unoptimized className="absolute right-0 top-0 size-14 rounded-2xl object-cover" />}
              </section>

              {couple&&<Shortcuts/>}
              <div className="home-feature-grid">
                {couple ? <section className="days-card">
                  <details className="relative z-10">
                    <summary className="flex min-h-11 cursor-pointer flex-wrap items-baseline gap-x-3">
                  <div className="days-number">{homeSummary && Object.hasOwn(homeSummary, "daysTogether") ? homeSummary.daysTogether ?? "—" : "—"}</div>
                  <h2 className="first-letter:uppercase">{russianDayNoun(homeSummary?.daysTogether ?? 0)} {homeSummary?.daysFromRelationshipStart ? "вместе" : "в TWO"}</h2>
                      <span className="ml-auto text-sm underline underline-offset-4">Даты</span>
                    </summary>
                  <p>{homeSummary?.errors?.includes("relationship") ? "Не удалось обновить счётчик." : homeSummary?.daysFromRelationshipStart ? `С ${homeSummary.relationshipStartDate ? new Intl.DateTimeFormat("ru-RU", { dateStyle: "long", timeZone: "UTC" }).format(new Date(`${homeSummary.relationshipStartDate}T12:00:00.000Z`)) : "даты начала отношений"}${homeSummary.relationshipDuration ? ` · ${russianDuration(homeSummary.relationshipDuration)}` : ""}` : `Общее пространство создано ${coupleCreatedDate}`}</p>
                  {homeSummary?.daysFromRelationshipStart && homeSummary.daysInTwo !== null && homeSummary.daysInTwo !== undefined && <p className="mt-1 text-xs text-white/75">Пространству TWO — {russianDayCount(homeSummary.daysInTwo)}</p>}
                  </details>
                  {homeSummary?.errors?.includes("relationship") && <button type="button" onClick={retryHomeSummary} className="mt-2 text-sm text-white underline">Повторить</button>}
                  <div className="card-decoration">TWO</div>
                </section> : <section className="days-card"><p className="eyebrow light">НАЧНИТЕ СВОЮ ИСТОРИЮ</p><h2 className="mt-3 text-2xl">Общее пространство для двоих</h2><p className="mt-2">Пригласите партнёра или присоединитесь по приглашению.</p><button type="button" onClick={() => router.push("/setup")} className="mt-4 rounded-xl bg-white px-5 py-3 text-sm font-medium text-[var(--color-primary)]">Создать или присоединиться</button></section>}

                <section aria-label="Ближайшее событие" className="next-event-card relative rounded-[1.5rem] border border-[var(--line)] bg-[var(--paper)] p-4 shadow-sm sm:p-5">
                {!noPlans && <p className="eyebrow">СЛЕДУЮЩЕЕ СОБЫТИЕ</p>}
                  {homeSummary?.errors?.includes("nextEvents") ? <div className="mt-2 text-sm text-[var(--muted)]"><p>Не удалось загрузить ближайшее событие.</p><button type="button" onClick={retryHomeSummary} className="mt-2 text-[var(--forest)] underline">Повторить</button></div>
                    : homeSummary?.nextEvents?.[0] ? (() => {
                      const event = homeSummary.nextEvents[0];
                      const eventDate = new Date(event.startsAt);
                      return <button type="button" onClick={() => window.dispatchEvent(new CustomEvent("two:navigate", { detail: { tab: "calendar", eventId: event.id, eventDate: event.startsAt } }))} className="mt-2 block w-full rounded-xl bg-[var(--ivory)] px-3 py-3 text-left hover:bg-[var(--color-surface-secondary)] after:absolute after:inset-0">
                        <span className="block truncate font-medium">{event.title}</span>
                        <span className="mt-1 block text-sm text-[var(--muted)]">{event.relativeDate && event.relativeDate+" · "}{eventDate.toLocaleString("ru-RU", { day: "numeric", month: "long", ...(event.allDay ? {} : {hour:"2-digit", minute:"2-digit"}), timeZone: event.allDay ? "UTC" : undefined })}</span>
                      </button>;
                    })() : homeSummary ? <div className="flex flex-wrap items-center justify-between gap-2"><p className="text-sm text-[var(--muted)]">Планов пока нет</p><div>{createEventButton}</div></div>
                      : homeSummaryLoadError ? <div className="mt-2 text-sm text-[var(--muted)]"><p>Не удалось обновить главную.</p><button type="button" onClick={retryHomeSummary} className="mt-2 text-[var(--forest)] underline">Повторить</button></div>
                        : <p className="mt-2 text-sm text-[var(--muted)]">Загружаем событие…</p>}
                </section>
              </div>

              {couple&&<HomePlan summary={homeSummary} active={activeTab==="home"} account={profileId} open={()=>openSection("finance")}/>}
              {!noPlans && <div className="home-actions-grid">
                <div className="create-event-prompt sm:col-span-full">
                  {createEventButton}
                </div>
              </div>}
            </div>}

            <div className="home-content-grid">
              {homeSummary?.errors?.includes("nextTrip") ? <section role="status" className="home-section-error"><p>Не удалось загрузить ближайшие путешествия.</p><button type="button" onClick={retryHomeSummary}>Повторить</button></section>
                : homeSummary?.nextTrip && <section data-home-trip>
                  <h2>Поездка</h2>
                  <div className="two-home-trip">
                    <button type="button" aria-label={"Открыть путешествие · "+homeSummary.nextTrip.title} onClick={() => window.dispatchEvent(new CustomEvent("two:navigate", { detail: { tab: "collection", tripId: homeSummary.nextTrip?.tripId } }))}>
                      <svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="currentColor"><path d="M1 9l5 2 4-1-4-8h3l6 8h5q5 2 0 4h-5l-6 8H6l4-8-4-1-5 2 1-3Z"/></svg>
                      <span>{homeSummary.nextTrip.title}<small>{homeSummary.nextTrip.startsAt&&new Date(homeSummary.nextTrip.startsAt).toLocaleDateString("ru-RU",{day:"numeric",month:"long",year:"numeric",timeZone:"UTC"})+" · "}{homeSummary.nextTrip.daysUntil===0?"Сегодня":`Через ${homeSummary.nextTrip.daysUntil} дн.`}</small></span>
                    </button>
                    {homeSummary.nextTrip.calendarEventId && <button type="button" aria-label="Создать альбом воспоминаний" title="Создать альбом воспоминаний" disabled={tripAlbumBusy} onClick={() => void createTripAlbum()} className="trip-album-action">
                      <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" width="21" height="21"><path d="M19 11v9H3V5h10M3 17l5-5 4 4 3-3 4 4M18 2v7m-3.5-3.5h7"/><circle cx="9" cy="9" r="1"/></svg>
                    </button>}
                  </div>{tripAlbumMessage && <p role="status" className="mt-2 text-sm text-white/85">{tripAlbumMessage}</p>}</section>}
              {homeSummary?.errors?.includes("nextTasks") ? <section role="status" className="home-section-error"><p>Не удалось загрузить ближайшие задачи.</p><button type="button" onClick={retryHomeSummary}>Повторить</button></section>
                : !!homeSummary?.nextTasks?.length && <section data-home-tasks>
                  <div className="two-section-title"><h2>Дела</h2><button onClick={()=>openSection("task")}>Все дела</button></div><div className="mt-4 grid gap-2">{homeSummary.nextTasks.map((task) => <button key={task.id} type="button" onClick={() => window.dispatchEvent(new CustomEvent("two:navigate", { detail: { tab: "collection", entryId: task.id } }))} className="flex items-center gap-3 rounded-xl bg-[var(--paper)] p-3 text-left">
                    <svg aria-hidden="true" width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"><circle cx="12" cy="12" r="8"/><path d="M12 8v5m0 3h.01"/></svg>
                    <span className="min-w-0 flex-1"><span className="block truncate text-base font-medium">{task.title}</span><span className="text-xs text-[var(--color-text-secondary)]">До {new Date(`${task.dueDate}T00:00:00`).toLocaleDateString("ru-RU", { day: "numeric", month: "long" })}{task.priority === "high" ? " · высокий приоритет" : task.priority === "low" ? " · низкий приоритет" : ""}</span></span><span aria-hidden="true">›</span></button>)}</div></section>}
              {couple && activeTab==="home" && <Shopping home/>}
              {homeSummary?.errors?.includes("partnerWishlist") ? <section role="status" className="home-section-error"><p>Не удалось загрузить желания партнёра.</p><button type="button" onClick={retryHomeSummary}>Повторить</button></section>
                : !!homeSummary?.partnerWishlist?.length && <section className="rounded-[1.75rem] border border-[#e4dfd4] bg-white/70 p-5"><p className="eyebrow">ИДЕИ ДЛЯ ПАРТНЁРА</p><h2 className="mt-2 font-serif text-2xl">Что может порадовать</h2><div className="mt-4 grid gap-2">{homeSummary.partnerWishlist.map((item) => <button key={item.id} type="button" onClick={() => openPartnerWishlistItem(item.id)} className="rounded-xl bg-[var(--color-background)] p-3 text-left"><span className="block text-sm font-medium">{item.title}</span><span className="text-xs text-[var(--color-text-secondary)]">{item.category} · желание партнёра</span></button>)}</div></section>}
              {memorySection}
              {couple && <CoupleEntries kind="plan" title="В планах" compact />}
              {homeSummary?.errors?.includes("suggestions") ? <section role="status" className="home-section-error"><p>Не удалось загрузить подсказку.</p><button type="button" onClick={retryHomeSummary}>Повторить</button></section>
                : !!homeSummary?.suggestions?.length && <section className="rounded-[1.75rem] border border-[#e4dfd4] bg-[var(--color-primary)] p-5 text-white"><p className="text-[10px] font-semibold tracking-[0.2em] text-[var(--color-accent-on-primary)]">ТВОЯ ПОДСКАЗКА</p><h2 className="mt-2 font-serif text-2xl">Узнай, что любит твоя половинка</h2><p className="mt-3 text-sm text-white/85">{homeSummary.suggestions[0].category}: {homeSummary.suggestions[0].answer}</p></section>}

            </div>
        </div>}
        {visitedTabs.includes("calendar") && <div data-space-tab="calendar" hidden={activeTab !== "calendar"}>
          {reminderMissing && <p role="status" className="mb-3 text-sm text-[var(--muted)]">Событие больше недоступно.</p>}
          <CalendarView accountKey={profileId+":"+(couple?.id??"")} hasCouple={Boolean(couple)} focusEventId={focusCalendarEventId} focusEventDate={focusCalendarEventDate} onFocused={clearCalendarFocus} openCreateEvent={calendarCreateEventRequested} onCreateEventHandled={clearCalendarCreateEventRequest} />
        </div>}
        {visitedTabs.includes("collection") && <div data-space-tab="collection" hidden={activeTab !== "collection"}>
            {couple ? <CollectionWorkspace key={profileId + ":" + couple.id + ":" + vehicleTarget}
              onWishlist={()=>{activateTab("profile");setProfileSection("wishlist")}} vehicleTarget={vehicleTarget} focusEntryId={focusCollectionEntryId} focusTripId={focusTripId}
              onFocused={clearCollectionFocus} currentUserId={profileId} members={members} /> :
              <section className="placeholder"><h1>Дела</h1>
                <BudgetPanel key={profileId}/>
                <VehiclesPanel key={profileId + ":" + vehicleTarget} hasCouple={false} initialOpen={vehicleTarget !== null} focusId={vehicleTarget} />
                <p>Создайте пространство, чтобы собирать общие идеи и планы.</p><button className="back-button" onClick={() => router.push("/setup")}>Создать или присоединиться</button></section>}
        </div>}
        {visitedTabs.includes("memories") && <div data-space-tab="memories" hidden={activeTab !== "memories"}>
          {couple ? <CouplePhotos focusPhotoId={focusPhotoId} canManageCoupleCover={couple.role === "owner"} /> : <section className="placeholder"><h1>Воспоминания вдвоём</h1><p>Создайте общее пространство, чтобы собирать ваши фотографии и истории.</p><button className="back-button" onClick={() => router.push("/setup")}>Создать или присоединиться</button></section>}
        </div>}
        {visitedTabs.includes("profile") && <div data-space-tab="profile" hidden={activeTab !== "profile"}>
          <section className="couple-page">
            <header className="flex items-start justify-between gap-4">
              <h1 className="couple-title">Профиль</h1>
              <button type="button" onClick={() => {
                setProfileSettings(true);
                const params = new URLSearchParams(window.location.search);
                params.set("tab", "profile");
                params.delete("vehicles");
                params.delete("car");
                setVehicleTarget(null);
                params.set("settings", "1");
                window.history.pushState({ ...(window.history.state ?? {}), twoTab: "profile", twoProfileSettings: true }, "", `/space?${params.toString()}`);
              }} aria-label="Настройки аккаунта" title="Настройки аккаунта" className="grid size-12 shrink-0 place-items-center rounded-full border border-[var(--line)] bg-[var(--paper)] text-[var(--ink)] transition hover:bg-[var(--ivory)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--forest)]">
                <svg aria-hidden="true" viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .34 1.88l.06.06-1.7 2.94-.09-.03a1.7 1.7 0 0 0-1.78.4l-.07.07h-3.4l-.02-.1a1.7 1.7 0 0 0-1.3-1.3l-.1-.02-1.7-2.94.07-.06A1.7 1.7 0 0 0 9.6 14l-.03-.09-2.94-1.7v-.42l2.94-1.7.03-.09a1.7 1.7 0 0 0-.4-1.78L9.13 8.16l1.7-2.94.1.02a1.7 1.7 0 0 0 1.3-1.3l.02-.1h3.4l.07.07a1.7 1.7 0 0 0 1.78.4l.09-.03 1.7 2.94-.06.06A1.7 1.7 0 0 0 19.4 9l.03.09 2.94 1.7v.42l-2.94 1.7-.03.09z" transform="translate(-2 -1)"/></svg>
              </button>
            </header>

            {!profileSettings && profileSection === "basic" && <>
              {couple && <div className="two-profile-space">
                <Image src={homeSummary?.couple?.coverPhotoUrl || "/home/lake.webp"} width={82} height={92} unoptimized alt=""/>
                <div><p className="eyebrow">Наше пространство</p><strong>{couple.name}</strong></div>
              </div>}
              <div className="two-profile-friends"><FriendsButton/></div>
            </>}
            {profileSettings ? <section className="settings-panel mt-4 rounded-2xl border border-[var(--line)] bg-[var(--paper)] p-4 shadow-sm">
              <button type="button" onClick={() => {
                const state = window.history.state;
                if (state && typeof state === "object" && (state as Record<string, unknown>).twoProfileSettings === true) window.history.back();
                else {
                  setProfileSettings(false);
                  const params = new URLSearchParams(window.location.search);
                  params.delete("settings");
                  params.delete("vehicles");
                  params.delete("car");
                  setVehicleTarget(null);
                  window.history.replaceState({ ...(window.history.state ?? {}), twoProfileSettings: false }, "", `/space?${params.toString()}`);
                }
              }} className="mb-3 min-h-11 text-sm text-[var(--forest)] underline underline-offset-4">← Назад в профиль</button>
              <p className="eyebrow">НАСТРОЙКИ TWO</p><h2 className="mt-1 font-serif text-xl">Настройки</h2>
              <HomeDesignPicker account={profileId} value={homeDesign} onChange={setHomeDesign} />
              <section className="settings-group settings-notifications mt-4 flex items-center justify-between gap-3 rounded-xl bg-[var(--ivory)] p-3">
                <div className="min-w-0"><h3 className="font-medium">Уведомления</h3><p className="mt-1 text-xs text-[var(--muted)]">Напоминания, сообщения и настройки устройства</p></div>
                {activeTab!=="home" && <NotificationCenter />}
              </section>
              <section className="settings-group mt-5 border-t border-[var(--line)] pt-4">
              <p className="eyebrow">АККАУНТ</p><h3 className="mt-1 font-serif text-lg">Безопасность аккаунта</h3>
              <form onSubmit={handlePasswordChange} className="mt-3 grid gap-3">
                <label className="grid gap-1 text-sm">Текущий пароль<input autoComplete="current-password" type="password" required value={currentPassword} onChange={(event) => setCurrentPassword(event.target.value)} className="rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-3" /></label>
                <label className="grid gap-1 text-sm">Новый пароль<input autoComplete="new-password" type="password" minLength={6} maxLength={72} required value={newPassword} onChange={(event) => setNewPassword(event.target.value)} className="rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-3" /></label>
                <button data-button-variant="primary" disabled={changingPassword} className="rounded-xl bg-[var(--forest)] px-4 py-3 text-sm font-medium text-white disabled:opacity-60">{changingPassword ? "Сохраняем…" : "Сохранить новый пароль"}</button>
              </form>
              {passwordMessage && <p role="status" className="mt-3 text-sm text-[var(--forest)]">{passwordMessage}</p>}
              </section>
              <div className="settings-signout mt-5 border-t border-[var(--line)] pt-4">
                <button type="button" onClick={() => void handleSignOut()} disabled={signingOut} className="min-h-11 w-full rounded-xl border border-[var(--color-error)] px-4 py-2 text-sm font-medium text-[var(--color-error)] disabled:opacity-60">{signingOut ? "Выходим…" : "Выйти из аккаунта"}</button>
              </div>
              <p className="mt-4 text-center text-xs text-[var(--muted)]">Версия приложения {APP_VERSION}</p>
            </section> : <>
              {profileSection === "basic" && <div id="profile-panel-basic" role="tabpanel" aria-label="Участники">
                <h2 className="eyebrow">Участники</h2>
                <details className="two-profile-card">
                  <summary>
                    {profileAvatar?<Image src={profileAvatar} alt="" width={60} height={60} unoptimized/>:<i aria-hidden="true">{profileName.slice(0,1).toUpperCase()||"♡"}</i>}
                    <span><strong>{profileName||"Мой профиль"}</strong>
                      {(profileCity || profileBirthday) && <small>{[profileCity, profileBirthday && new Date(profileBirthday + "T12:00:00").toLocaleDateString("ru-RU", { day: "numeric", month: "long", year: "numeric" })].filter(Boolean).join(" · ")}</small>}
                      <span>Изменить профиль</span>
                    </span><span aria-hidden="true">›</span>
                  </summary>
                <form onSubmit={handleProfileChange} className="profile-basic-form mt-4 grid gap-3 rounded-2xl border border-[var(--line)] bg-[var(--paper)] p-4 shadow-sm">
                  <p className="eyebrow">ОСНОВНОЕ</p>
                  {avatarPreview || profileAvatar ? <Image unoptimized width={76} height={76} src={avatarPreview || profileAvatar || ""} alt="Предварительный просмотр фото профиля" className="member-avatar" /> : <div className="member-avatar" aria-hidden="true">{(profileName || "?").trim().slice(0, 1).toLocaleUpperCase("ru-RU")}</div>}
                  <label className="grid gap-1 text-sm">Ваше имя<input required maxLength={60} value={profileName} onChange={(event) => setProfileName(event.target.value)} className="rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-3" /></label>
                <label className="grid min-w-0 gap-1 text-sm">Дата рождения<span className="date-time-field rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3"><input type="date" value={profileBirthday} onChange={(event) => setProfileBirthday(event.target.value)} /></span></label>
                  <label className="grid gap-1 text-sm">Кому виден день рождения<select value={profileBirthdayVisibility} onChange={(event) => setProfileBirthdayVisibility(event.target.value as "private" | "partner")} className="rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-3"><option value="partner">Мне и партнёру</option><option value="private">Только мне</option></select></label>
                  <label className="grid gap-1 text-sm">Пол (необязательно)<select value={profileGender} onChange={(event) => setProfileGender(event.target.value)} className="rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-3"><option value="">Не указывать</option><option value="woman">Женщина</option><option value="man">Мужчина</option><option value="non_binary">Небинарная персона</option><option value="unspecified">Другое</option></select></label>
                  <label className="grid gap-1 text-sm">Город<input maxLength={120} value={profileCity} onChange={(event) => setProfileCity(event.target.value)} className="rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-3" /></label>
                  <button data-button-variant="primary" disabled={savingProfile} className="rounded-xl bg-[var(--forest)] px-4 py-3 text-sm font-medium text-white disabled:opacity-60">{savingProfile ? "Сохраняем…" : "Сохранить профиль"}</button>
                  {profileMessage && <p role="status" className="text-sm text-[var(--forest)]">{profileMessage}</p>}
                  <label className="grid gap-1 text-sm">Фото профиля · JPEG, PNG, WebP, HEIC или HEIF · до 40 МБ<input type="file" accept="image/jpeg,image/png,image/webp,image/heic,image/heif,.heic,.heif" disabled={uploadingAvatar} onChange={(event) => void handleAvatarChange(event.target.files?.[0])} className="rounded-xl border border-[var(--line)] bg-[var(--paper)] p-3 file:mr-3 file:cursor-pointer file:rounded-full file:border-0 file:bg-[var(--forest)] file:px-4 file:py-2 file:text-sm file:font-medium file:text-white" /></label>
                  {selectedAvatarFile && avatarStage && <div className="rounded-xl bg-[var(--ivory)] p-3 text-sm" role="status">{avatarStage === "processing" ? "Проверяем и сохраняем фотографию…" : `Загружаем фотографию · ${avatarProgress}%`}<progress aria-label="Прогресс загрузки фото профиля" max={100} value={avatarStage === "processing" ? 100 : avatarProgress} className="mt-2 h-2 w-full accent-[var(--forest)]" /></div>}
                  {selectedAvatarFile && !uploadingAvatar && avatarMessage && <button type="button" onClick={() => void uploadAvatarFile(selectedAvatarFile)} className="justify-self-start rounded-xl border border-[var(--line)] px-4 py-2 text-sm text-[var(--forest)]">Повторить загрузку фото</button>}
                  {profileAvatar && <button type="button" disabled={uploadingAvatar} onClick={handleAvatarRemove} className="justify-self-start text-sm text-[var(--color-error)] underline">Удалить фото профиля</button>}
                  {avatarMessage && <p role="status" className="text-sm text-[var(--forest)]">{avatarMessage}</p>}
                  <p className="text-xs text-[var(--muted)]">Файлы хранятся приватно и доступны участникам вашей пары.</p>
                </form>
                </details>
                {members.filter(member => member.user_id !== profileId).map(member =>
                  <div key={member.user_id} className="two-profile-partner">
                    {member.avatar_url ? <Image src={member.avatar_url} alt="" width={60} height={60} unoptimized/> : <i aria-hidden="true">{member.display_name?.slice(0,1).toUpperCase() || "♡"}</i>}
                    <div><strong>{member.display_name || "Участник TWO"}</strong><small>Партнёр</small></div>
                  </div>)}
              </div>}

              <div role="tablist" aria-label="Разделы профиля" aria-orientation="vertical" className="two-profile-sections">
                {profileSections.map(([id, label, icon]) =>
                  <button key={id} id={`profile-tab-${id}`} role="tab" type="button" className={profileSection === "basic" && id === "basic" ? "sr-only focus:not-sr-only" : undefined}
                    aria-selected={profileSection === id} aria-controls={profileSection === id ? `profile-panel-${id}` : undefined}
                    onClick={() => setProfileSection(id)}>
                    <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" strokeLinecap="round"><path d={icon}/></svg>
                    {label}<span aria-hidden="true">›</span>
                  </button>)}
              </div>
              {profileSection === "dates" && <ProfilePanels hasCouple={Boolean(couple)} gender={profileGender} initialTab="shared" showTabs={false} panelId="profile-panel-dates" labelId="profile-tab-dates" />}

              {(profileSection === "preferences" || profileSection === "wishlist") && <ProfilePanels key={profileSection} hasCouple={Boolean(couple)} gender={profileGender} initialTab={profileSection} showTabs={false} panelId={`profile-panel-${profileSection}`} labelId={`profile-tab-${profileSection}`} focusWishlistItemId={profileSection === "wishlist" ? focusWishlistItemId : null} />}
              {profileSection === "we" && <div id="profile-panel-we" role="tabpanel" aria-labelledby="profile-tab-we" className="mt-5 grid gap-5">
                {couple && <>
                  <div className="member-profile-grid" aria-label="Участники пары">{members.map((member) => <article className="member-profile" key={member.user_id}>{member.avatar_url ? <Image unoptimized width={76} height={76} className="member-avatar" src={member.avatar_url} alt={`Фото профиля: ${member.display_name || "участник TWO"}`} /> : <div className="member-avatar" aria-hidden="true">{(member.display_name || "?").trim().slice(0, 1).toLocaleUpperCase("ru-RU")}</div>}<h2>{member.display_name || "Участник TWO"}</h2><p>{member.role === "owner" ? "Владелец пространства" : "Участник пространства"}</p></article>)}</div>
                  <div className="couple-names"><h2>{coupleNames || couple.name}</h2>{coupleNames && coupleNames !== couple.name && <p>{couple.name}</p>}</div>
                  <form onSubmit={handleCoupleNameChange} className="grid gap-2 rounded-2xl border border-[var(--line)] bg-[var(--paper)] p-5"><label className="grid gap-1 text-sm">Название пространства<input required maxLength={60} value={coupleNameDraft} onChange={(event) => setCoupleNameDraft(event.target.value)} className="rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-3" /></label><button data-button-variant="primary" disabled={savingCoupleName} className="rounded-xl bg-[var(--forest)] px-4 py-3 text-sm font-medium text-white disabled:opacity-60">{savingCoupleName ? "Сохраняем…" : "Сохранить название"}</button>{coupleNameMessage && <p role="status" className="text-sm text-[var(--forest)]">{coupleNameMessage}</p>}</form>
                  <div className="couple-counter"><p className="eyebrow light">{homeSummary?.daysFromRelationshipStart ? "ВАШЕ ВРЕМЯ ВМЕСТЕ" : "КАЖДЫЙ ДЕНЬ — ВАШ"}</p><div className="couple-number">{russianDayCount(homeSummary?.daysFromRelationshipStart ? homeSummary.daysTogether ?? -1 : homeSummary?.daysInTwo ?? -1)}</div><h3>{homeSummary?.daysFromRelationshipStart ? "вместе" : "в TWO"}</h3><p>{homeSummary?.daysFromRelationshipStart ? `С ${homeSummary.relationshipStartDate ? new Intl.DateTimeFormat("ru-RU", { dateStyle: "long", timeZone: "UTC" }).format(new Date(`${homeSummary.relationshipStartDate}T12:00:00.000Z`)) : "даты начала отношений"}${homeSummary.relationshipDuration ? ` · ${russianDuration(homeSummary.relationshipDuration)}` : ""}` : `Общее пространство создано ${coupleCreatedDate}`}</p></div>
                  {homeSummary?.daysFromRelationshipStart && <div className="couple-counter"><p className="eyebrow light">ВРЕМЯ В TWO</p><div className="couple-number">{russianDayCount(homeSummary.daysInTwo ?? -1)}</div><h3>своё пространство</h3><p>Создано {coupleCreatedDate}</p></div>}
                  <ProfilePanels hasCouple gender={profileGender} initialTab="shared" showTabs={false} />
                  {couple.role === "owner" && (members.length < 2 ? <InvitePanel /> : <p className="rounded-xl bg-[var(--ivory)] p-4 text-sm text-[var(--muted)]">В паре уже два участника — приглашение недоступно.</p>)}
                  <section className="rounded-2xl border border-[var(--line)] bg-[var(--paper)] p-5"><p className="eyebrow">СОСТАВ ПАРЫ</p><h2 className="mt-2 text-xl">Выйти из пространства</h2><p className="mt-2 text-sm text-[var(--muted)]">{members.length === 1 ? "Без второго участника выход удалит это пространство и все его записи." : "Если вы покинете пару, второй участник сохранит доступ ко всем общим данным."}</p><button type="button" disabled={leavingCouple} onClick={() => {setBlockTarget("");setConfirmLeave(true);}} className="mt-4 rounded-xl border border-[var(--color-error)] px-4 py-3 text-sm text-[var(--color-error)] disabled:opacity-60">Выйти из пары</button>{partnerToBlock && <button type="button" className="mt-3 block min-h-11 text-sm text-[var(--color-error)]" disabled={leavingCouple} onClick={()=>{setBlockTarget(partnerToBlock);setLeaveMessage("");setConfirmLeave(true);}}>Заблокировать партнёра</button>}{leaveMessage && <p role="alert" className="mt-3 text-sm text-[var(--color-error)]">{leaveMessage}</p>}</section>
                </>}
                {!couple && <ProfilePanels hasCouple={false} gender={profileGender} initialTab="shared" showTabs={false} />}
              </div>}
            </>}
          </section>
        </div>}
      </div>

      <nav className="bottom-nav" aria-label="Основная навигация">
        <div className="nav-rail">
          {tabs.filter(tab=>tab.id!==(chatAccount?"profile":"chats")).map((tab) => (
            <button
              type="button"
              key={tab.id}
              className={`nav-item ${activeTab === tab.id ? "active" : ""}`}
              data-button-variant={activeTab === tab.id ? "primary" : "secondary"}
              aria-current={activeTab === tab.id ? "page" : undefined}
              onClick={() => {
                activateTab(tab.id);
                if (homeDesign === "night" && activeTab !== tab.id) navigator.vibrate?.(8);
              }}
            >
              <span className="nav-icon">
                <svg aria-hidden="true" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                    strokeWidth="1.55" strokeLinecap="round" strokeLinejoin="round">
                    <path d={tabIcons[tab.id]} />
                  </svg>
                {tab.id==="chats" && unread>0 && <b className="chat-badge">{unread>99?"99+":unread}</b>}
              </span>
              <span>{tab.label}</span>
            </button>
          ))}
        </div>
      </nav>
      {confirmLeave && couple && <AppDialog
        title={blockTarget ? "Заблокировать партнёра?" : "Выйти из пары?"}
        description={blockTarget ? "Вы выйдете из пары. Общие записи останутся у партнёра, переписка перейдёт в архив. Этот аккаунт больше не сможет написать вам или снова создать с вами пару. Отменить блокировку в приложении нельзя." : members.length === 1
          ? "Вы единственный участник. Пространство, приглашения и общие записи будут удалены без возможности восстановления."
          : "Общие данные останутся партнёру. Если вы владелец, партнёр станет владельцем пространства."}
        onClose={() => setConfirmLeave(false)}
        closeDisabled={leavingCouple}
      >
        <div className="grid gap-3">
          {leaveMessage && <p role="alert">{leaveMessage}</p>}
          <button type="button" disabled={leavingCouple} onClick={() => void handleLeaveCouple()} className="rounded-xl bg-[var(--color-error)] px-4 py-3 text-sm font-medium text-white">{leavingCouple ? "Выходим…" : blockTarget ? "Заблокировать" : members.length === 1 ? "Удалить пространство и выйти" : "Подтвердить выход"}</button>
          <button type="button" disabled={leavingCouple} onClick={() => setConfirmLeave(false)} className="rounded-xl border border-[var(--line)] px-4 py-3 text-sm">Отмена</button>
        </div>
      </AppDialog>}
      {signOutError && <AppDialog title="Не удалось выйти" description="Попробуйте ещё раз. Ваш аккаунт пока остаётся открытым на этом устройстве." onClose={() => setSignOutError(false)}><button data-button-variant="primary" type="button" onClick={() => void handleSignOut()} className="w-full rounded-xl bg-[var(--forest)] px-4 py-3 text-sm font-medium text-white">Повторить выход</button></AppDialog>}
      </ShareProvider></FinanceVisibility></ConfirmationProvider>
      </NotificationDeviceProvider>
      </ShoppingProvider>
      </OfflineProvider>
    </main>
  );
}

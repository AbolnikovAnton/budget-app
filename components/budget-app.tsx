"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { signIn, signOut } from "next-auth/react";
import { ArrowDownLeft, ArrowUpRight, Check, ChevronRight, CircleHelp, CreditCard, Home, LayoutDashboard, List, LoaderCircle, LogOut, Moon, MoreHorizontal, Pencil, Plus, RefreshCw, ShieldCheck, Sun, Trash2, Users, Wallet, X, History, Search, Copy, Leaf, Repeat } from "lucide-react";
import {
  categories, currencies, type Category, type Currency, type Expense, type Family, type Language,
  type Person, type Role, type Snapshot, type RawSnapshot, type InstallmentPlan, type ScheduledPayment, canAdd, canChangeMember, canEdit, canManage, canManagePlans,
  minorInput, money, todayLocal, toMinor, budgetMonthForDate, budgetPeriod, planSchema
} from "@/lib/domain";
import { translate } from "@/lib/i18n";
import { demoRawSnapshot, demoUser } from "@/lib/demo";
import { calculateSnapshot, paymentAmount, paymentDate } from "@/lib/calculators";
import PaymentPlans from "@/components/payment-plans";
import PlanFields from "@/components/plan-fields";
import ProfileDialog, { ProfileAvatar } from "@/components/profile-dialog";
import { avatarUrl } from "@/lib/avatar";
import { canRestore, canQueueOperation, commitSnapshot, operationFor, projectSnapshot, reconcileAccount, type Account } from "@/lib/offline";
import { activeId, changeAccount, lockActive, readAccount, readActive } from "@/lib/offline-store";
import { runSync } from "@/lib/sync-runtime.mjs";
import { isApiResponse } from "@/lib/validation.mjs";
import { timeoutSignal } from "@/lib/web-compat.mjs";
import { canReviewUnconfirmed, chooseOnlineAttempt, clearOnlineMarker, definitiveRejection, readOnlineMarker, rememberOnlineMarker, type OnlineAttempt } from "@/lib/online-operation";

type Tab = "overview" | "expenses" | "budgets" | "plans" | "family" | "history";
type Dialog = { kind: "plan"; plan?: InstallmentPlan } | { kind: "cancelPlan"; plan: InstallmentPlan } | { kind: "expense"; expense?: Expense } | { kind: "budget" } | { kind: "settings" } | { kind: "invite" } | { kind: "create" } |
  { kind: "deleteExpense"; expense: Expense } | { kind: "removeMember"; userId: string; name: string };

class ApiError extends Error { constructor(public code: string, public status: number) { super(code); } }
async function api<T>(path: string, method = "GET", body?: unknown, expectedUser?: string, operationId?: string): Promise<T> {
  if (method !== "GET" && !expectedUser) throw new ApiError("signInRequired",401);
  const response = await fetch(`/api/budget/${path}`, { method, cache: "no-store", credentials: "same-origin", signal: timeoutSignal(20_000),
    headers: { ...(method !== "GET" ? { "Content-Type": "application/json" } : {}), ...(expectedUser ? { "X-Budget-User": expectedUser } : {}), ...(operationId ? { "X-Budget-Operation": operationId } : {}) },
    ...(method !== "GET" ? { body: JSON.stringify(body ?? {}) } : {}) });
  let data: unknown;
  try { data = await response.json(); } catch { throw new ApiError("connectionError", response.status); }
  if (!response.ok) {
    const code = data && typeof data === "object" && "error" in data && typeof data.error === "string" && data.error.length <=100 ? data.error : "connectionError";
    throw new ApiError(code,response.status);
  }
  if (!isApiResponse(path,method,data,expectedUser,operationId)) throw new ApiError("invalidResponse",response.status);
  return data as T;
}

async function fetchCompleteSnapshot(id: string, identity: string) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const data = await api<RawSnapshot>(`families/${id}/snapshot`, "GET", undefined, identity);
      const seenCursors = new Set<string>(), seenExpenses = new Set(data.expenses.map(item => item._id));
      while (data.nextCursor) {
        if (seenCursors.has(data.nextCursor)) throw new ApiError("invalidResponse",502);
        seenCursors.add(data.nextCursor);
        const page = await api<{ expenses: Expense[]; nextCursor: string | null; dataRevision: number }>(`families/${id}/expenses?dataRevision=${data.dataRevision}&cursor=${encodeURIComponent(data.nextCursor)}`, "GET", undefined, identity);
        if (page.dataRevision !== data.dataRevision || page.expenses.some(item => seenExpenses.has(item._id))) throw new ApiError("invalidResponse",502);
        for (const item of page.expenses) seenExpenses.add(item._id);
        data.expenses.push(...page.expenses); data.nextCursor = page.nextCursor;
      }
      return data;
    } catch (issue) { if (!(issue instanceof ApiError && issue.code === "refreshRequired" && attempt < 2)) throw issue; }
  }
  throw new ApiError("refreshRequired",409);
}

export default function BudgetApp({ authConfigured, initialMonth, demo = false }: { authConfigured: boolean; initialMonth: string; demo?: boolean }) {
  const [language, setLanguage] = useState<Language>("ru");
  const [theme, setTheme] = useState<"dark" | "light">("dark");
  const [preferencesReady, setPreferencesReady] = useState(false);
  const [user, setUser] = useState<Person | null>(demo ? demoUser : null);
  const [authLoading, setAuthLoading] = useState(!demo && authConfigured);
  const [families, setFamilies] = useState<Family[]>([]);
  const [familyId, setFamilyId] = useState(demo ? "demo-family" : "");
  const [month, setMonth] = useState(initialMonth);
  const [rawSnapshot, setRawSnapshot] = useState<RawSnapshot | null>(demo ? demoRawSnapshot(initialMonth) : null);
  const [tab, setTab] = useState<Tab>("overview");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [syncedAt, setSyncedAt] = useState<Date | null>(null);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [profileOpen, setProfileOpen] = useState(false);
  const [demoAvatar, setDemoAvatar] = useState("");
  const [inviteToken, setInviteToken] = useState("");
  const [joinBusy, setJoinBusy] = useState(false);
  const [memberBusy, setMemberBusy] = useState("");
  const [search, setSearch] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("");
  const [payerFilter, setPayerFilter] = useState("");
  const [visibleCount, setVisibleCount] = useState(100);
  const [demoStartDay, setDemoStartDay] = useState(10);
  const [offlineAccount, setOfflineAccount] = useState<Account | undefined>();
  const [offline, setOffline] = useState(false);
  const [offlineBusy, setOfflineBusy] = useState(false);
  const accountRef = useRef<Account | undefined>(undefined);
  const onlineAttempt = useRef<OnlineAttempt | undefined>(undefined);
  const onlineInFlight = useRef(false);
  const [onlineMarker,setOnlineMarker] = useState<string | undefined>();
  const [onlineChecking,setOnlineChecking] = useState(false);
  const userRef = useRef<Person | null>(demo ? demoUser : null);
  const updateAccount = useCallback((record: Account | undefined) => {
    accountRef.current = record; setOfflineAccount(record);
  }, []);
  const updateUser = useCallback((person: Person | null) => {
    if (userRef.current?.id !== person?.id) {
      onlineAttempt.current = undefined;
      setOnlineMarker(undefined);
    }
    userRef.current = person; setUser(person);
    if (person && !demo) void readOnlineMarker(person.id).then(marker=>{
      if(userRef.current?.id===person.id && !onlineInFlight.current) setOnlineMarker(marker?.id);
    }).catch(()=>{if(userRef.current?.id===person.id)setError("operationStorage");});
  }, [demo]);
  const sequence = useRef(0);
  const followCurrentPeriod = useRef(true);
  const previousFamilyId = useRef("");
  const projected = useMemo(() => rawSnapshot && user && offlineAccount?.user.id === user.id ? projectSnapshot(rawSnapshot, offlineAccount.queue, user.id) : rawSnapshot, [rawSnapshot, offlineAccount, user]);
  const selectedFamily = projected?.family._id === familyId ? projected.family : families.find(item => item._id === familyId);
  const startDay = demo ? demoStartDay : selectedFamily?.budgetStartDay ?? 1;
  const snapshot = useMemo(() => projected?.family._id === familyId ? calculateSnapshot(projected, month, startDay) : null, [projected, month, startDay, familyId]);
  const t = (key: string) => translate(language, key);

  useEffect(() => {
    try {
      const storedLanguage = localStorage.getItem("budget-language");
      if (storedLanguage === "ru" || storedLanguage === "en") setLanguage(storedLanguage);
      if (localStorage.getItem("budget-theme") === "light") setTheme("light");
    } catch { /* Preferences are optional when browser storage is blocked. */ }
    setPreferencesReady(true);
    const params = new URLSearchParams(window.location.search);
    const token = params.get("invite");
    if (token && /^[a-f0-9]{64}$/.test(token)) setInviteToken(token);
    if (params.has("error")) setError("loginError");
  }, []);
  useEffect(() => {
    if (!familyId) return;
    if (previousFamilyId.current !== familyId) {
      previousFamilyId.current = familyId;
      followCurrentPeriod.current = true;
    }
    if (followCurrentPeriod.current) setMonth(budgetMonthForDate(todayLocal(), startDay));
  }, [familyId, startDay]);
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.documentElement.lang = language;
    if (preferencesReady) try { localStorage.setItem("budget-theme", theme); localStorage.setItem("budget-language", language); } catch { /* Optional preference storage. */ }
  }, [theme, language, preferencesReady]);

  const loadFamilies = useCallback(async () => {
    const result = await api<{ families: Family[]; user: Person }>("families");
    const previous = userRef.current;
    if (previous && previous.id !== result.user.id) {
      // A different browser session must never inherit another account's rendered data.
      setRawSnapshot(null); setDialog(null); setProfileOpen(false); updateAccount(undefined);
    }
    updateUser(result.user); setFamilies(result.families); setOffline(false);
    setRawSnapshot(previous => {
      if (!previous || (userRef.current?.id !== result.user.id)) return null;
      const verifiedFamily = result.families.find(f => f._id === previous.family._id);
      return verifiedFamily ? { ...previous, family: { ...previous.family, members: verifiedFamily.members } } : null;
    });
    setFamilyId(current => result.families.some(family => family._id === current) ? current : result.families[0]?._id || "");
    try {
      const existing = await readAccount(result.user.id);
      if (existing) {
        const next = await changeAccount(result.user.id, latest => latest ? reconcileAccount(latest, result.user, result.families) : undefined, true);
        if (userRef.current?.id === result.user.id) updateAccount(next);
      } else {
        if (await activeId()) await lockActive();
        if (userRef.current?.id === result.user.id) updateAccount(undefined);
      }
    } catch { updateAccount(undefined); setError("offlineStorage"); /* Preserve unreadable records; never silently replace them. */ }
    return result;
  }, [updateAccount, updateUser]);
  useEffect(() => {
    if (demo || !authConfigured) return;
    let active = true;
    (async () => {
      try { await loadFamilies(); }
      catch (issue) {
        if (!active) return;
        if (issue instanceof ApiError && issue.status === 401) {
          await lockActive().catch(() => {}); updateAccount(undefined); updateUser(null);
        } else {
          const cached = await readActive().catch(() => { setError("offlineStorage"); return undefined; });
          const unavailable = !(issue instanceof ApiError) || issue.status >= 500 || issue.status === 429;
          if (unavailable && cached && canRestore(cached)) {
            updateAccount(cached); updateUser(cached.user); setFamilies(cached.families);
            setFamilyId(cached.families.find(f => cached.snapshots[f._id])?._id || cached.families[0]?._id || "");
            setOffline(true);
          } else setError(cached && !canRestore(cached) ? "offlineExpired" : issue instanceof ApiError ? issue.code : "connectionError");
        }
      } finally { if (active) setAuthLoading(false); }
    })();
    return () => { active = false; };
  }, [demo, authConfigured, loadFamilies, updateAccount, updateUser]);

  const reload = useCallback(async (silent = false) => {
    if (!familyId) return;
    const current = ++sequence.current;
    if (demo) { setRawSnapshot(demoRawSnapshot(initialMonth)); return; }
    const identity = userRef.current?.id;
    if (!identity) return;
    if (!silent) setLoading(true);
    try {
      const local = await readAccount(identity).catch(() => { updateAccount(undefined); setError("offlineStorage"); return undefined; });
      if (current !== sequence.current || userRef.current?.id !== identity) return;
      const trustedId = await activeId().catch(() => undefined);
      if (local && trustedId !== identity && accountRef.current?.user.id === identity) {
        updateAccount(undefined); setRawSnapshot(null);
      }
      if (local && canRestore(local) && trustedId === identity) {
        updateAccount(local);
        if (local.snapshots[familyId]) setRawSnapshot(old => old?.family._id === familyId && old.dataRevision > local.snapshots[familyId].dataRevision ? old : local.snapshots[familyId]);
      }
      const verified = await loadFamilies();
      if (current !== sequence.current || verified.user.id !== identity || !verified.families.some(f => f._id === familyId)) return;
      if (accountRef.current?.user.id === identity) {
        const synced = await runSync(identity);
        if (synced === "auth") throw new ApiError("signInRequired", 401);
        const next = await readAccount(identity);
        if (current !== sequence.current || userRef.current?.id !== identity) return;
        updateAccount(next);
      }
      const acknowledged = accountRef.current?.queue.filter(op => op.familyId === familyId && op.status === "sent").map(op => op.id) ?? [];
      const result = await fetchCompleteSnapshot(familyId, identity);
      if (!result || current !== sequence.current || userRef.current?.id !== identity) return;
      if (accountRef.current?.user.id === identity) {
        const fresh = result;
        try {
          const record = await changeAccount(identity, account => account ? commitSnapshot(account, fresh, acknowledged) : undefined);
          if (current !== sequence.current || userRef.current?.id !== identity) return;
          updateAccount(record);
        } catch { setError("offlineStorage"); }
      }
      setRawSnapshot(result);
      setFamilies(items => items.map(item => item._id === result!.family._id ? result!.family : item));
      setSyncedAt(new Date()); setOffline(false);
      const cached = accountRef.current;
      if (cached?.user.id === identity) {
        const otherIds = verified.families.filter(f => f._id !== familyId && (!cached.snapshots[f._id] || cached.queue.some(op => op.familyId === f._id && op.status === "sent"))).map(f => f._id);
        if (otherIds.length) void (async () => {
          for (const id of otherIds) {
            if (userRef.current?.id !== identity || await activeId().catch(() => undefined) !== identity) return;
            const before = await readAccount(identity).catch(() => undefined);
            const acknowledged = before?.queue.filter(op => op.familyId === id && op.status === "sent").map(op => op.id) || [];
            try {
              const fresh = await fetchCompleteSnapshot(id, identity);
              if (userRef.current?.id !== identity) return;
              const saved = await changeAccount(identity, record => record ? commitSnapshot(record,fresh,acknowledged) : undefined,false,true);
              if (userRef.current?.id === identity) updateAccount(saved);
            } catch { /* Unvisited families can be downloaded on a later refresh. */ }
          }
        })();
      }
      setError(previous => ["connectionError","databaseUnavailable","offlineExpired"].includes(previous) ? "" : previous);
    } catch (issue) {
      if (current !== sequence.current) return;
      const code = issue instanceof ApiError ? issue.code : "connectionError";
      if (code === "signInRequired" || (issue instanceof ApiError && issue.status === 401)) {
        setRawSnapshot(null); updateUser(null); setFamilyId(""); updateAccount(undefined); await lockActive().catch(() => {});
        setError("signInRequired");
      } else if (code === "familyNotFound" || (issue instanceof ApiError && issue.status === 403)) {
        setRawSnapshot(null); setError(code); await loadFamilies().catch(() => {});
      } else {
        setOffline(true);
        const record = accountRef.current;
        if (record && !canRestore(record)) {
          updateUser(null); setFamilyId(""); setRawSnapshot(null); updateAccount(undefined); setError("offlineExpired");
        } else if (!record) setError(code);
      }
    } finally { if (current === sequence.current) setLoading(false); }
  }, [familyId, demo, initialMonth, loadFamilies, updateAccount, updateUser]);
  useEffect(() => {
    if (!familyId) return;
    setRawSnapshot(demo ? demoRawSnapshot(initialMonth) : null);
    void reload();
    const timer = setInterval(() => { if (document.visibilityState === "visible") void reload(true); }, 30_000);
    const focus = () => void reload(true);
    const disconnected = () => setOffline(true);
    const message = (event: MessageEvent) => { if (event.data?.type === "vmeste-sync-finished") void reload(true); };
    window.addEventListener("focus", focus); window.addEventListener("online", focus); window.addEventListener("offline", disconnected);
    navigator.serviceWorker?.addEventListener("message", message);
    return () => { sequence.current++; clearInterval(timer); window.removeEventListener("focus", focus); window.removeEventListener("online", focus); window.removeEventListener("offline", disconnected); navigator.serviceWorker?.removeEventListener("message", message); };
  }, [familyId, demo, initialMonth, reload]);
  useEffect(() => {
    if (demo || !user || familyId) return;
    const disconnected = () => setOffline(true);
    const reconnected = () => { void loadFamilies().catch(() => setOffline(true)); };
    window.addEventListener("offline", disconnected); window.addEventListener("online", reconnected);
    return () => { window.removeEventListener("offline", disconnected); window.removeEventListener("online", reconnected); };
  }, [demo, user, familyId, loadFamilies]);
  const enableOffline = async () => {
    if (!user || offlineBusy || offline || demo) return;
    if (onlineMarker || onlineInFlight.current || await readOnlineMarker(user.id).catch(()=>({id:"unknown"}))) { setError("operationPending"); return; }
    setOfflineBusy(true);
    try {
      if (offlineAccount) {
        if (offlineAccount.queue.some(op => op.status !== "sent")) { setError("pendingBeforeLogout"); return; }
        await changeAccount(user.id, latest => {
          if (latest?.queue.some(op => op.status !== "sent")) throw new ApiError("pendingBeforeLogout",409);
          return undefined;
        }); updateAccount(undefined); return;
      }
      const registration = await navigator.serviceWorker?.getRegistration("/");
      if (!registration?.active) { setError("offlinePreparing"); return; }
      if (!window.confirm(t("trustDeviceConfirm"))) return;
      const verified = await loadFamilies();
      if (verified.user.id !== user.id) throw new ApiError("signInRequired",401);
      const record = await changeAccount(user.id, existing => existing || { user: verified.user, families: verified.families, snapshots: rawSnapshot && verified.families.some(f => f._id === rawSnapshot.family._id) ? { [rawSnapshot.family._id]: { ...rawSnapshot, invitations: [] } } : {}, queue: [], verifiedAt: Date.now() }, true);
      updateAccount(record);
      void navigator.storage?.persist?.().catch(() => {});
      await reload(true);
    } catch (issue) { setError(issue instanceof ApiError ? issue.code : "offlineStorage"); }
    finally { setOfflineBusy(false); }
  };
  async function clearAttempt(identity: string, id: string, lastAttemptAt?:number) {
    try { if(!await clearOnlineMarker(identity,id,lastAttemptAt)) throw new ApiError("operationPending",409); } catch { throw new ApiError("operationStorage",503); }
    if (onlineAttempt.current?.operation.id===id) onlineAttempt.current=undefined;
    if (userRef.current?.id===identity) setOnlineMarker(undefined);
  }
  async function sendOnlineAttempt(attempt: OnlineAttempt) {
    const entry=attempt.operation, identity=entry.userId;
    if (userRef.current?.id!==identity) throw new ApiError("signInRequired",401);
    if (onlineInFlight.current) throw new ApiError("operationPending",409);
    onlineInFlight.current=true;
    onlineAttempt.current=attempt;
    attempt.attempts++;
    try {
      const marker=await rememberOnlineMarker(identity,entry.id,Date.now(),true);
      if(marker?.id!==entry.id) throw new ApiError("operationPending",409);
      const result=await api(entry.path,entry.method,entry.body,identity,entry.id);
      await clearAttempt(identity,entry.id);
      return result;
    } catch (issue) {
      // After an ambiguous attempt, even a subsequent rejection cannot prove the original write failed.
      if (attempt.attempts===1 && issue instanceof ApiError && definitiveRejection(issue.status) && issue.code!=="connectionError") {
        await clearAttempt(identity,entry.id);
        throw issue;
      }
      if (issue instanceof ApiError && issue.status===401) throw issue;
      throw new ApiError("operationUnknown",503);
    } finally { onlineInFlight.current=false; }
  }
  async function resolveOnlinePending(reviewAndClear = false) {
    const identity=user?.id;
    if (!identity || userRef.current?.id!==identity || onlineInFlight.current || onlineChecking) return;
    let marker;
    try { marker=await readOnlineMarker(identity); }
    catch { setError("operationStorage"); return; }
    if (!marker) { setOnlineMarker(undefined); return; }
    const id=marker.id;
    setOnlineChecking(true);
    try {
      const status=await api<{ acknowledgedOperation: string | null }>("operations/"+id,"GET",undefined,identity);
      if (userRef.current?.id!==identity) return;
      if (status.acknowledgedOperation===id) {
        await clearAttempt(identity,id); setError(""); setDialog(null); await reload(true); return;
      }
      if (reviewAndClear) {
        if(!canReviewUnconfirmed(marker)){setError("operationWait");return;}
        if (window.confirm(t("operationReviewConfirm"))) { await clearAttempt(identity,id,marker.lastAttemptAt); setError(""); setDialog(null); await reload(true); }
        return;
      }
      if (onlineAttempt.current?.operation.id===id) {
        await sendOnlineAttempt(onlineAttempt.current); setError(""); setDialog(null); await reload(true); return;
      }
      setError("operationUnknown");
    } catch (issue) { setError(issue instanceof ApiError ? issue.code : "operationUnknown"); }
    finally { setOnlineChecking(false); }
  }
  async function saveFinancial(path: string, method: string, body?: unknown, label = "") {
    // Use the account from the rendered form, never a newly switched session's mutable ref.
    const identity = user?.id;
    if (!identity || userRef.current?.id!==identity) throw new ApiError("signInRequired", 401);
    let entry;
    try { entry = operationFor(identity, path, method, body ?? {}, label); } catch { throw new ApiError("invalidInput",400); }
    if (!entry) throw new ApiError("invalidInput",400);
    let marker: string | undefined;
    try { marker=(await readOnlineMarker(identity))?.id; } catch { throw new ApiError("operationStorage",503); }
    if (marker || !accountRef.current || accountRef.current.user.id !== identity) {
      if (offline) throw new ApiError(marker ? "operationPending" : "trustDeviceFirst",503);
      if (onlineInFlight.current) throw new ApiError("operationPending",409);
      const attempt=chooseOnlineAttempt(marker,onlineAttempt.current,entry);
      if (!attempt) { setOnlineMarker(marker); throw new ApiError("operationPending",409); }
      try {
        const claimed=await rememberOnlineMarker(identity,attempt.operation.id);
        if(claimed?.id!==attempt.operation.id){setOnlineMarker(claimed?.id);throw new ApiError("operationPending",409);}
      } catch(issue) { if(issue instanceof ApiError)throw issue;throw new ApiError("operationStorage",503); }
      setOnlineMarker(attempt.operation.id);
      return sendOnlineAttempt(attempt);
    }
    if (!canRestore(accountRef.current) || await activeId().catch(() => undefined) !== identity) throw new ApiError("offlineExpired", 401);
    const saved = await changeAccount(identity, record => {
      if (!record || !record.families.some(f => f._id === entry.familyId)) throw new ApiError("familyNotFound", 404);
      if (!canQueueOperation(record, entry)) throw new ApiError("forbidden", 403);
      if (record.queue.length >= 500) throw new ApiError("queueLimit", 409);
      if (record.queue.some(op => op.familyId === entry.familyId && op.status === "blocked")) throw new ApiError("queueBlocked", 409);
      return { ...record, queue: [...record.queue, entry] };
    }, false, true);
    updateAccount(saved);
    // Chromium can continue in the background; all browsers retry on reopen/online/focus.
    if ("serviceWorker" in navigator) void navigator.serviceWorker.ready.then(reg => (reg as ServiceWorkerRegistration & { sync?: { register(tag: string): Promise<void> } }).sync?.register("vmeste-sync")).catch(() => {});
    return { queued: true };
  }
  async function discardBlocked(id: string) {
    const identity = userRef.current?.id;
    if (!identity || !window.confirm(t("discardChangeConfirm"))) return;
    try {
      const record = await changeAccount(identity, account => account ? { ...account, queue: account.queue.filter(op => !(op.id === id && op.status === "blocked")) } : undefined);
      updateAccount(record); await reload(true);
    } catch { setError("offlineStorage"); }
  }
  async function logout() {
    if (demo) { window.location.assign("/"); return; }
    if (offline || !navigator.onLine) { setError("onlineOnly"); return; }
    const identity = userRef.current?.id;
    if (!identity) return;
    if (onlineMarker || onlineInFlight.current || await readOnlineMarker(identity).catch(()=>({id:"unknown"}))) { setError("operationPending"); return; }
    const latest = await readAccount(identity).catch(() => undefined);
    if (latest?.queue.some(op => op.status !== "sent")) { setError("pendingBeforeLogout"); return; }
    try { await changeAccount(identity, current => {
      if (current?.queue.some(op => op.status !== "sent")) throw new ApiError("pendingBeforeLogout",409);
      return undefined;
    }); if (await activeId() === identity) await lockActive(); }
    catch (issue) { if (accountRef.current || issue instanceof ApiError) { setError(issue instanceof ApiError ? issue.code : "offlineStorage"); return; } }
    updateAccount(undefined); setRawSnapshot(null); updateUser(null);
    await signOut({ redirectTo: inviteToken ? `/?invite=${inviteToken}` : "/" });
  }
  useEffect(() => {
    const advance = () => {
      if (followCurrentPeriod.current) setMonth(budgetMonthForDate(todayLocal(), startDay));
    };
    const timer = setInterval(advance, 30_000);
    window.addEventListener("focus", advance);
    return () => { clearInterval(timer); window.removeEventListener("focus", advance); };
  }, [startDay]);
  useEffect(() => { setSearch(""); setCategoryFilter(""); setPayerFilter(""); setVisibleCount(100); setDialog(null); }, [familyId, month]);

  async function changeMember(memberId: string, nextRole?: Exclude<Role, "owner">) {
    if (demo) { setError("demoDisabled"); return; }
    if (offline) { setError("onlineOnly"); return; }
    setMemberBusy(memberId);
    try {
      await api(`families/${familyId}/members/${memberId}`, nextRole ? "PATCH" : "DELETE", nextRole ? { role: nextRole } : {}, user?.id);
      await reload();
    } catch (issue) { setError(issue instanceof ApiError ? issue.code : "connectionError"); }
    finally { setMemberBusy(""); }
  }
  async function joinFamily() {
    if (offline) { setError("onlineOnly"); return; }
    setJoinBusy(true); setError("");
    try {
      const result = await api<{ familyId: string }>("join", "POST", { token: inviteToken }, user?.id);
      await loadFamilies(); setFamilyId(result.familyId); setInviteToken("");
      window.history.replaceState(null, "", "/");
    } catch (issue) { setError(issue instanceof ApiError ? issue.code : "connectionError"); }
    finally { setJoinBusy(false); }
  }
  function loadMore() { setVisibleCount(count => count + 100); }

  const themeControls = <div className="appearance-controls">
    <button className="quiet-button language-button" onClick={() => setLanguage(language === "ru" ? "en" : "ru")} lang={language === "ru" ? "en" : "ru"} aria-label={language === "ru" ? "EN — Switch to English" : "RU — Переключить на русский"}>{language === "ru" ? "EN" : "RU"}</button>
    <button className="icon-button" onClick={() => setTheme(theme === "dark" ? "light" : "dark")} aria-label={t(theme === "dark" ? "lightTheme" : "darkTheme")}>{theme === "dark" ? <Sun size={19} /> : <Moon size={19} />}</button>
  </div>;
  const brand = <div className="brand"><span className="brand-mark"><Leaf size={22} /></span><div>{t("brand")}<small>{t("tagline")}</small></div></div>;
  const errorBox = error && <div className="error-banner" role="alert"><span>{t(error)}</span><button className="icon-button" onClick={() => setError("")} aria-label={t("close")}><X size={17} /></button></div>;

  if (authLoading) return <main className="loading-screen">{brand}<LoaderCircle className="spinner" aria-hidden="true" /><p role="status">{t("loading")}</p></main>;
  if (!user) return <div className="login-shell">
    <header className="login-header">{brand}{themeControls}</header>
    <main className="login-main"><section className="login-copy"><div className="eyebrow"><ShieldCheck size={15} /> {language === "ru" ? "Ваш общий бюджет" : "Your shared budget"}</div><h1>{inviteToken ? t("joinTitle") : t("welcome")}</h1><p className="login-description">{inviteToken ? t("joinText") : t("welcomeText")}</p>
      {errorBox}<button className="button primary google-button" disabled={!authConfigured} onClick={() => void signIn("google", { redirectTo: inviteToken ? `/?invite=${inviteToken}` : "/" })}><span className="google-letter" aria-hidden="true">G</span>{t("signIn")}</button>
      <p className="small muted">{authConfigured ? t("googlePrivacy") : t("unavailable")}</p><Link className="demo-link" href="/demo">{t("seeDemo")} <ArrowUpRight size={16} /></Link>
    </section><section className="login-preview" aria-label={t("seeDemo")}><div className="preview-top"><span className="small muted">{t("monthBudget")}</span><span className="sample-label">{language === "ru" ? "Пример · ILS" : "Sample · ILS"}</span></div><div className="preview-amount">₪12,000<span>.00</span></div><div className="preview-line"><span>{t("remaining")}</span><strong>₪6,330.50</strong></div><div className="budget-track"><span style={{ width: "47.25%" }} /></div><div className="preview-categories">{["food", "home", "transport"].map((category, i) => <div key={category}><span className={`category-symbol category-${category}`}><CategoryIcon category={category as Category} /></span><span>{t(category)}</span><div className="mini-track"><span style={{ width: `${[45, 80, 27][i]}%` }} /></div></div>)}</div><div className="preview-people"><span className="avatar">А</span><span className="avatar">А</span><span className="small muted">{language === "ru" ? "Всё складывается вместе" : "It all adds up, together"}</span></div></section></main>
  </div>;

  const family = snapshot?.family || selectedFamily;
  const role = family?.members.find(member => member.userId === user.id)?.role ?? "viewer";
  const formatMoney = (value: number) => money(value, family?.currency ?? "ILS", language);
  const personName = (id: string) => family?.members.find(member => member.userId === id)?.name || t("removedPerson");
  const displayDate = (date: string) => new Intl.DateTimeFormat(language === "ru" ? "ru-RU" : "en-GB", { day: "numeric", month: "short" }).format(new Date(`${date}T12:00:00`));
  const period = snapshot?.period || budgetPeriod(month, startDay);
  const periodDate = (date: string) => new Intl.DateTimeFormat(language === "ru" ? "ru-RU" : "en-GB", { day: "2-digit", month: "2-digit", year: "numeric" }).format(new Date(`${date}T12:00:00`));
  const expenseTitle = (expense: Expense) => demo && language === "en" ? ({ "Продукты на неделю": "Weekly groceries", "Заправка": "Fuel", "Интернет": "Internet", "Кофе вдвоём": "Coffee together", "Аренда": "Rent" }[expense.title] || expense.title) : expense.title;
  const filtered = snapshot?.expenses.filter(expense => (!search || `${expenseTitle(expense)} ${expense.title} ${expense.note} ${expense.account}`.toLocaleLowerCase().includes(search.toLocaleLowerCase())) && (!categoryFilter || expense.category === categoryFilter) && (!payerFilter || expense.payerId === payerFilter)) || [];
  const navItems: { tab: Tab; icon: typeof Home }[] = [{ tab: "overview", icon: LayoutDashboard }, { tab: "expenses", icon: List }, { tab: "budgets", icon: Wallet }, { tab: "plans", icon: Repeat }, { tab: "family", icon: Users }, { tab: "history", icon: History }];

  function renderExpenseList({ expenses, compact = false }: { expenses: Expense[]; compact?: boolean }) {
    if (!expenses.length) return <div className="empty-state"><span className="empty-icon"><Wallet size={25} /></span><h3>{search || categoryFilter || payerFilter ? t("noResults") : t("noExpenses")}</h3><p>{t("noExpensesText")}</p>{canAdd(role) && <button className="button secondary" onClick={() => setDialog({ kind: "expense" })}><Plus size={16} />{t("addExpense")}</button>}</div>;
    return <div className="expense-list">{expenses.map(expense => {
      const scheduled = "planId" in expense ? expense as ScheduledPayment : null;
      const plan = scheduled ? snapshot?.plans.find(item => item._id === scheduled.planId) : undefined;
      return <div className="expense-row" key={expense._id}>
      <span className={`category-symbol category-${expense.category}`}><CategoryIcon category={expense.category} /></span>
      <div className="expense-detail"><strong>{expenseTitle(expense)}</strong><span className="small muted">{t(expense.category)} · {personName(expense.payerId)}{!compact && ` · ${displayDate(expense.date)}`}</span>{!scheduled && offlineAccount?.queue.some(op => op.status === "pending" && op.familyId === familyId && (op.id === expense._id || op.path.endsWith("/" + expense._id))) && <span className="automatic-tag">{t("pendingSync")}</span>}{scheduled && <span className="automatic-tag">{t("automaticPayment")} · {scheduled.paymentNumber} {t("ofPayments")} {scheduled.paymentCount}</span>}{!compact && expense.note && <span className="expense-note">{expense.note}</span>}{!compact && <span className="tiny muted">{t("author")}: {personName(expense.authorId)}{expense.account && ` · ${expense.account}`}</span>}</div>
      <strong className="expense-amount">{formatMoney(expense.amountMinor)}</strong>
      {!compact && (scheduled ? Boolean(plan && canManagePlans(role) && !plan.cancelledFrom) : canEdit(role, user!.id, expense.authorId)) && <div className="row-actions"><button className="icon-button" aria-label={`${t(scheduled ? "editPlan" : "editExpense")}: ${expenseTitle(expense)}`} onClick={() => plan ? setDialog({ kind: "plan", plan }) : setDialog({ kind: "expense", expense })}><Pencil size={15} /></button><button className="icon-button" aria-label={`${t(scheduled ? "cancelPlan" : "delete")}: ${expenseTitle(expense)}`} onClick={() => plan ? setDialog({ kind: "cancelPlan", plan }) : setDialog({ kind: "deleteExpense", expense })}><Trash2 size={15} /></button></div>}
    </div>; })}</div>;
  }

  return <div className="app-shell">
    <a href="#main-content" className="skip-link">{language === "ru" ? "К основному содержанию" : "Skip to main content"}</a>
    <aside className="sidebar">{brand}<div className="family-picker"><label className="small muted" htmlFor="family-select">{t("family")}</label><select id="family-select" value={familyId} onChange={event => event.target.value === "__create__" ? setDialog({ kind: "create" }) : setFamilyId(event.target.value)}>{demo ? <option value="demo-family">{language === "ru" ? "Наш семейный бюджет" : "Our family budget"}</option> : families.map(item => <option key={item._id} value={item._id}>{item.name}</option>)}{!families.length && !demo && <option value="">—</option>}<option value="__create__">＋ {t("newFamily")}</option></select></div>
      <nav className="main-nav" aria-label={t("mobileNav")}>{navItems.map(({ tab: item, icon: Icon }) => <button key={item} className={tab === item ? "nav-item active" : "nav-item"} aria-current={tab === item ? "page" : undefined} onClick={() => setTab(item)}><Icon size={19} /><span>{t(item)}</span>{tab === item && <span className="nav-dot" />}</button>)}</nav>
      <div className="sidebar-bottom"><button className="quiet-button create-family-link" onClick={() => setDialog({ kind: "create" })}><Plus size={16} />{t("newFamily")}</button><div className="user-profile"><button type="button" className="profile-avatar-button" aria-label={t("editProfile")} title={t("editProfile")} onClick={() => setProfileOpen(true)}><ProfileAvatar name={user.name} src={demo ? demoAvatar : avatarUrl(user.id, user.avatarVersion)}/></button><div><strong>{user.name}</strong><span className="tiny muted">{t(role)}</span></div><button className="icon-button" aria-label={t("signOut")} onClick={() => void logout()}><LogOut size={16} /></button></div></div>
    </aside>
    <div className="app-content"><header className="topbar"><div className="breadcrumb"><span>{demo ? t("family") : family?.name || t("family")}</span><ChevronRight size={14} /><strong>{t(tab)}</strong></div>{themeControls}</header>
    <main className="workspace" id="main-content" tabIndex={-1}>
      {!demo && <section className="offline-banner" aria-live="polite">
        <div><strong>{offline ? t("offlineMode") : offlineAccount ? t("offlineReady") : t("offlineAvailable")}</strong>
        <p className="small muted">{offline ? t(offlineAccount ? "offlineStale" : "offlineReadOnly") : offlineAccount ? t("offlineReadyHelp") : t("offlineTrustHelp")}</p>
        {offlineAccount && <p className="small">{t("pendingChanges")}: {offlineAccount.queue.filter(op => op.status === "pending").length} · {t("blockedChanges")}: {offlineAccount.queue.filter(op => op.status === "blocked").length}</p>}</div>
        <button className="button secondary" disabled={offlineBusy || offline} onClick={() => void enableOffline()}>{t(offlineAccount ? "disableOffline" : "enableOffline")}</button>
      </section>}
      {!demo && offlineAccount && offlineAccount.queue.some(op => op.status === "blocked") && <section className="offline-conflicts" role="alert">
        <strong>{t("queueBlocked")}</strong><p className="small muted">{t("conflictHelp")}</p>
        {offlineAccount.queue.filter(op => op.status === "blocked").map(op => <div className="offline-conflict" key={op.id}><div><strong>{offlineAccount.families.some(f=>f._id===op.familyId) ? op.label : t("familyNotFound")}</strong><p className="small">{t(op.error || "conflict")}</p>{offlineAccount.families.some(f=>f._id===op.familyId) && <details><summary>{t("changeDetails")}</summary><pre>{JSON.stringify(op.body, null, 2)}</pre></details>}</div><button className="button secondary" onClick={() => void discardBlocked(op.id)}>{t("discardChange")}</button></div>)}
      </section>}
      {onlineMarker && !demo && <section className="offline-conflicts" role="alert"><p>{t("operationPending")}</p><button className="button secondary" disabled={onlineChecking || offline} onClick={() => void resolveOnlinePending()}>{t("verifyOperation")}</button> <button className="quiet-button" disabled={onlineChecking || offline || onlineInFlight.current} onClick={() => void resolveOnlinePending(true)}>{t("reviewOperation")}</button></section>}
      {demo && <div className="demo-banner"><CircleHelp size={16} /><span>{t("demo")}</span><Link href="/">{t("backLogin")}</Link></div>}{errorBox}
      {inviteToken && <section className="join-card"><Users size={24} /><div><h3>{t("joinTitle")}</h3><p className="small muted">{t("joinText")} ({user.email})</p></div><button className="button primary" disabled={joinBusy} onClick={() => void joinFamily()}>{joinBusy ? <LoaderCircle size={16} className="spinner" /> : <Plus size={16} />}{t("acceptInvite")}</button><button className="quiet-button" onClick={() => { setInviteToken(""); window.history.replaceState(null, "", "/"); }}>{t("declineInvite")}</button></section>}
      {!familyId ? <section className="onboarding"><span className="empty-icon"><Home size={30} /></span><h1>{t("createFamily")}</h1><p>{t("createText")}</p><button className="button primary" onClick={() => setDialog({ kind: "create" })}><Plus size={17} />{t("createFamily")}</button></section> : <>
      <div className="page-heading"><div><div className="eyebrow">{language === "ru" ? "Всё под контролем" : "A clear view"}</div><h1>{tab === "overview" ? t("thisMonth") : t(tab)}</h1></div><div className="heading-actions">{["overview", "expenses", "budgets"].includes(tab) && <label className="month-picker"><span className="sr-only">{t("thisMonth")}</span><input type="month" value={month} min="1999-12" max="2099-12" onChange={event => { if (/^(1999-12|20\d{2}-(0[1-9]|1[0-2]))$/.test(event.target.value)) { followCurrentPeriod.current = event.target.value === budgetMonthForDate(todayLocal(), startDay); setMonth(event.target.value); } }} /></label>}{(tab === "plans" ? canManagePlans(role) : canAdd(role)) && <button className="button primary" disabled={!snapshot} onClick={() => setDialog(tab === "plans" ? { kind: "plan" } : { kind: "expense" })}><Plus size={17} />{t(tab === "plans" ? "addPlan" : "addExpense")}</button>}</div></div>
      {["overview", "expenses", "budgets"].includes(tab) && <div className="period-toolbar"><span className="small muted">{periodDate(period.start)} — {periodDate(period.end)}</span>{month !== budgetMonthForDate(todayLocal(), startDay) && <button className="text-button" onClick={() => { followCurrentPeriod.current = true; setMonth(budgetMonthForDate(todayLocal(), startDay)); }}>{t("currentPeriod")}</button>}</div>}
      {!snapshot ? <div className="loading-panel"><LoaderCircle className="spinner" aria-hidden="true" /><p role="status">{t(offline ? "offlineNoSnapshot" : "loading")}</p><button className="button secondary" disabled={loading} onClick={() => void reload()}>{t("refresh")}</button></div> : <>
      {tab === "overview" && <>
        <div className="stats-grid"><section className="stat-card"><div className="stat-label"><span>{t("spent")}</span><ArrowUpRight size={17} /></div><div className="stat-value">{formatMoney(snapshot.totalMinor)}</div><span className="small muted">{snapshot.count} {t("operations")}</span></section><section className="stat-card"><div className="stat-label"><span>{t("monthBudget")}</span><Wallet size={17} /></div><div className={`stat-value ${!snapshot.budget ? "stat-placeholder" : ""}`}>{snapshot.budget ? formatMoney(snapshot.budget.totalMinor) : t("notSet")}</div>{canManage(role) ? <button className="stat-link" onClick={() => setDialog({ kind: "budget" })}>{snapshot.budget ? t("editBudget") : t("setBudget")}<ChevronRight size={13} /></button> : <span className="small muted">{t("perMonth")}</span>}</section><section className="stat-card remaining-card"><div className="stat-label"><span>{snapshot.budget && snapshot.committedMinor > snapshot.budget.totalMinor ? t("overBudget") : t("remaining")}</span><ArrowDownLeft size={17} /></div><div className="stat-value">{snapshot.budget ? formatMoney(Math.abs(snapshot.budget.totalMinor - snapshot.committedMinor)) : "—"}</div><span className="small muted">{snapshot.budget && snapshot.budget.totalMinor > 0 ? `${Math.round(snapshot.committedMinor / snapshot.budget.totalMinor * 100)}% ${t("used")}` : t("notSet")}</span></section></div>
        {snapshot.scheduledMinor > 0 && <section className="scheduled-strip"><Repeat size={18} /><div><strong>{t("recurringThisPeriod")}: {formatMoney(snapshot.scheduledMinor)}</strong><p className="small muted">{t("recordedExpenses")}: {formatMoney(snapshot.manualMinor)}</p><p className="small muted">{t("recurringIncluded")}</p></div><button className="text-button" onClick={() => setTab("plans")}>{t("plans")}<ChevronRight size={14} /></button></section>}
        <div className="dashboard-grid"><section className="panel category-panel"><div className="panel-heading"><h2>{snapshot.budget ? t("limits") : t("breakdown")}</h2><Wallet size={17} className="muted" /></div>{categories.filter(category => (snapshot.committedCategoryTotals[category] || 0) > 0 || (snapshot.budget?.categoryLimits[category] || 0) > 0).map(category => {
          const value = snapshot.committedCategoryTotals[category] || 0;
          const limit = snapshot.budget?.categoryLimits[category] || 0;
          const denominator = limit || snapshot.committedMinor || 1;
          return <div className="category-budget-row" key={category}><div className="category-budget-heading"><span className="category-name"><CategoryIcon category={category} />{t(category)}</span><span className="small"><strong>{formatMoney(value)}</strong>{limit > 0 && <span className="muted"> / {formatMoney(limit)}</span>}</span></div><div className={`budget-track ${limit > 0 && value > limit ? "exceeded" : ""}`} role="progressbar" aria-label={t(category)} aria-valuenow={Math.min(100, Math.round(value / denominator * 100))} aria-valuemin={0} aria-valuemax={100}><span style={{ width: `${Math.min(100, value / denominator * 100)}%` }} /></div></div>;
        })}{!snapshot.totalMinor && !snapshot.budget && <div className="empty-state compact"><h3>{t("noBudget")}</h3><p>{t("noBudgetText")}</p>{canManage(role) && <button className="button secondary" onClick={() => setDialog({ kind: "budget" })}>{t("setBudget")}</button>}</div>}</section><section className="panel recent-panel"><div className="panel-heading"><h2>{t("recent")}</h2><button className="text-button" onClick={() => setTab("expenses")}>{t("viewAll")}<ChevronRight size={14} /></button></div>{renderExpenseList({expenses:snapshot.expenses.slice(0, 5),compact:true})}</section></div>
        <section className="family-strip"><div className="family-strip-avatars">{family?.members.slice(0, 4).map(member => <ProfileAvatar key={member.userId} name={member.userId === user.id ? user.name : member.name} src={demo && member.userId === user.id ? demoAvatar : avatarUrl(member.userId, member.avatarVersion)}/>)}</div><div><strong>{t("members")}: {family?.members.length}</strong><p className="small muted">{language === "ru" ? "Каждый расход — часть общей картины." : "Every expense is part of the bigger picture."}</p></div><button className="text-button" onClick={() => setTab("family")}>{t("family")}<ChevronRight size={14} /></button></section>
      </>}
      {tab === "expenses" && <section className="panel full-panel"><div className="expense-total"><span className="muted">{t("spent")}</span><strong>{formatMoney(snapshot.totalMinor)}</strong><span className="small muted">{snapshot.count} {t("operations")}</span></div><div className="filters"><label className="search-field"><Search size={17} /><input aria-label={t("search")} placeholder={t("search")} value={search} onChange={event => setSearch(event.target.value)} /></label><select aria-label={t("category")} value={categoryFilter} onChange={event => setCategoryFilter(event.target.value)}><option value="">{t("allCategories")}</option>{categories.map(category => <option key={category} value={category}>{t(category)}</option>)}</select><select aria-label={t("payer")} value={payerFilter} onChange={event => setPayerFilter(event.target.value)}><option value="">{t("allPeople")}</option>{family?.members.map(member => <option key={member.userId} value={member.userId}>{member.name}</option>)}</select></div><p className="tiny muted filter-note">{t("filterNote")}</p>{renderExpenseList({expenses:filtered.slice(0,visibleCount)})}<div className="list-footer"><span className="small muted">{t("loaded")}: {Math.min(visibleCount,filtered.length)} / {filtered.length}</span>{visibleCount < filtered.length && <button className="button secondary" onClick={loadMore}>{t("loadMore")}</button>}</div></section>}
      {tab === "budgets" && <section className="panel cycle-panel"><div><h2>{t("cycleSettings")}</h2><p className="cycle-day">{startDay} <span className="small muted">{t("monthlyDay")}</span></p><p className="small muted">{t("cycleDescription")}</p></div>{canManage(role) && <button className="button secondary" onClick={() => setDialog({ kind: "settings" })}><Pencil size={16} />{t("changeCycle")}</button>}</section>}
      {tab === "budgets" && <section className="panel full-panel"><div className="panel-heading"><h2>{t("monthBudget")}</h2>{canManage(role) && <button className="button secondary" onClick={() => setDialog({ kind: "budget" })}><Pencil size={16} />{t("setBudget")}</button>}</div><div className="budget-summary"><div><span className="muted">{t("totalBudget")}</span><strong>{snapshot.budget ? formatMoney(snapshot.budget.totalMinor) : t("notSet")}</strong></div><div><span className="muted">{t("spent")}</span><strong>{formatMoney(snapshot.totalMinor)}</strong></div></div><p className="small muted">{canManage(role) ? t("budgetHelp") : t("readOnlyBudget")}</p>{snapshot.budget?.inheritedFromMonth && <p className="small muted">{t("inheritedBudget")}: {snapshot.budget.inheritedFromMonth}</p>}<div className="budget-category-grid">{categories.map(category => <div className="budget-category-card" key={category}><span className={`category-symbol category-${category}`}><CategoryIcon category={category} /></span><div><strong>{t(category)}</strong><span className="small muted">{t("spent")}: {formatMoney(snapshot.committedCategoryTotals[category] || 0)}</span></div><span>{snapshot.budget?.categoryLimits[category] ? formatMoney(snapshot.budget.categoryLimits[category]!) : "—"}</span></div>)}</div></section>}
      {tab === "plans" && <PaymentPlans plans={snapshot.plans} currency={snapshot.family.currency} language={language} role={role} onAdd={() => setDialog({ kind: "plan" })} onEdit={plan => setDialog({ kind: "plan", plan })} onCancel={plan => setDialog({ kind: "cancelPlan", plan })} />}
      {tab === "family" && <><section className="panel full-panel"><div className="panel-heading"><h2>{t("members")}</h2>{canManage(role) && <button className="button primary" onClick={() => setDialog({ kind: "invite" })}><Plus size={16} />{t("invite")}</button>}</div><div className="members-list">{family?.members.map(member => <div className="member-row" key={member.userId}><ProfileAvatar name={member.userId === user.id ? user.name : member.name} src={demo && member.userId === user.id ? demoAvatar : avatarUrl(member.userId, member.avatarVersion)}/><div className="member-info"><strong>{member.userId === user.id ? user.name : member.name}</strong><span className="small muted">{member.email}</span><span className="tiny muted">{t(`${member.role}Help`)}</span></div>{canChangeMember(role, member.role) ? <div className="member-actions"><select aria-label={`${t("role")}: ${member.name}`} value={member.role} disabled={memberBusy === member.userId || demo} onChange={event => void changeMember(member.userId, event.target.value as Exclude<Role, "owner">)}>{(role === "owner" ? ["admin", "contributor", "viewer"] : ["contributor", "viewer"]).map(item => <option key={item} value={item}>{t(item)}</option>)}</select><button className="icon-button" aria-label={`${t("revoke")}: ${member.name}`} disabled={memberBusy === member.userId} onClick={() => setDialog({ kind: "removeMember", userId: member.userId, name: member.name })}><Trash2 size={16} /></button></div> : <span className="role-badge"><ShieldCheck size={13} />{t(member.role)}</span>}</div>)}</div></section>{snapshot.invitations.length > 0 && <section className="panel full-panel pending-panel"><h2>{t("pendingInvites")}</h2>{snapshot.invitations.map(invitation => <div className="member-row" key={invitation._id}><div className="member-info"><strong>{invitation.email}</strong><span className="small muted">{t(invitation.role)} · {t("expires")} {displayDate(invitation.expiresAt.slice(0, 10))}</span></div>{(role === "owner" || invitation.role !== "admin") && <button className="button secondary" disabled={memberBusy === invitation._id} onClick={async () => { if (offline) { setError("onlineOnly"); return; } setMemberBusy(invitation._id); try { await api(`families/${familyId}/invitations/${invitation._id}`, "DELETE",undefined,user.id); await reload(); } catch (issue) { setError(issue instanceof ApiError ? issue.code : "connectionError"); } finally { setMemberBusy(""); } }}>{t("revoke")}</button>}</div>)}</section>}</>}
      {tab === "history" && <section className="panel full-panel"><div className="panel-heading"><h2>{t("activity")}</h2><History size={19} className="muted" /></div>{!snapshot.activity.length ? <p className="muted">{t("noActivity")}</p> : <div className="activity-list">{snapshot.activity.map(activity => <div className="activity-row" key={activity._id}><span className="activity-dot" /><div><strong>{t(activity.action)}</strong><p>{activity.title}{activity.amountMinor !== undefined && ` · ${formatMoney(activity.amountMinor)}`}</p><span className="small muted">{activity.actorName} · {new Intl.DateTimeFormat(language === "ru" ? "ru-RU" : "en-GB", { dateStyle: "medium", timeStyle: "short" }).format(new Date(activity.at))}</span></div></div>)}</div>}</section>}
      <footer className="workspace-footer"><span className="small muted"><span className="status-dot" />{loading ? t("refreshing") : syncedAt ? `${t("sync")} ${syncedAt.toLocaleTimeString(language === "ru" ? "ru-RU" : "en-GB", { hour: "2-digit", minute: "2-digit" })}` : demo ? "ILS" : ""}</span><button className="quiet-button" disabled={loading} onClick={() => void reload()}><RefreshCw size={14} className={loading ? "spinner" : ""} />{t("refresh")}</button></footer>
      </>}
      </>}
    </main></div>
    {profileOpen && <ProfileDialog user={user} language={language} initialAvatar={demo ? demoAvatar : undefined} onClose={() => setProfileOpen(false)} onSave={async (name, avatar) => {
      if (demo) { setUser({...user, name}); if (avatar !== undefined) setDemoAvatar(avatar || ""); return; }
      if (offline) throw new ApiError("onlineOnly", 503);
      const result = await api<{ user: Person }>("profile", "PATCH", { name, ...(avatar !== undefined ? { avatar } : {}) },user.id);
      if (userRef.current?.id!==user.id) throw new ApiError("signInRequired",401);
      updateUser(result.user);
      const updateFamily = (item: Family) => ({ ...item, members: item.members.map(member => member.userId === user.id ? { ...member, name: result.user.name, avatarVersion: result.user.avatarVersion } : member) });
      setFamilies(items => items.map(updateFamily));
      setRawSnapshot(previous => previous ? { ...previous, family: updateFamily(previous.family) } : null);
      void reload(true);
    }}/>}
    {dialog && <BudgetDialog dialog={dialog} language={language} demo={demo} user={user} snapshot={snapshot} month={month} role={role} offline={offline} saveFinancial={saveFinancial} onDemoSettings={setDemoStartDay} onClose={() => setDialog(null)} onSaved={async (newFamilyId) => { if (newFamilyId) { await loadFamilies(); setFamilyId(newFamilyId); } else if (accountRef.current) { void reload(true); } else await reload(); }} />}
  </div>;
}

function CategoryIcon({ category }: { category: Category }) {
  const Icon = { food: Leaf, home: Home, transport: ArrowUpRight, bills: CreditCard, health: ShieldCheck, leisure: Sun, shopping: Wallet, other: MoreHorizontal }[category];
  return <Icon size={17} aria-hidden="true" />;
}

function BudgetDialog({ dialog, language, demo, user, snapshot, month, role, onClose, onSaved, onDemoSettings, offline, saveFinancial }: {
  dialog: Dialog; language: Language; demo: boolean; user: Person; snapshot: Snapshot | null;
  month: string; role: Role; onClose: () => void; onSaved: (familyId?: string) => Promise<void>;
  onDemoSettings: (day: number) => void; offline: boolean; saveFinancial: (path: string, method: string, body?: unknown, label?: string) => Promise<unknown>;
}) {
  const t = (key: string) => translate(language, key);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [link, setLink] = useState("");
  const [copied, setCopied] = useState(false);
  const [cycleDay, setCycleDay] = useState(dialog.kind === "create" ? 10 : snapshot?.family.budgetStartDay ?? 1);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const previouslyFocused = useRef<HTMLElement | null>(null);
  const expense = dialog.kind === "expense" ? dialog.expense : undefined;
  const plan = dialog.kind === "plan" ? dialog.plan : undefined;
  const family = snapshot?.family;
  const [expenseAmount, setExpenseAmount] = useState(expense ? minorInput(expense.amountMinor) : "");
  const [expenseDate, setExpenseDate] = useState(expense?.date || todayLocal());
  const [installments, setInstallments] = useState(false);
  const [installmentCount, setInstallmentCount] = useState("2");
  const canSelectInstallments = dialog.kind === "expense" && canManagePlans(role);
  const installmentSelected = dialog.kind === "expense" && installments;
  const installmentPermissionLost = installmentSelected && !canSelectInstallments;
  let installmentPreview: { minimum: number; maximum: number; lastDate: string } | null = null;
  if (installmentSelected) {
    try {
      const minor = toMinor(expenseAmount), count = Number(installmentCount);
      if (count < 2) throw new Error("invalidPlan");
      installmentPreview = { minimum: paymentAmount(minor, count, count - 1), maximum: paymentAmount(minor, count, 0), lastDate: paymentDate(expenseDate, count - 1) };
    } catch { /* A preview requires a valid amount, count and date. */ }
  }
  const heading = dialog.kind === "expense" ? t(expense ? "editExpense" : "addExpense") : dialog.kind === "plan" ? t(plan ? "editPlan" : "addPlan") : t({ budget: "monthBudget", settings: "cycleSettings", invite: "invite", create: "createFamily", deleteExpense: "deleteExpense", removeMember: "removeMember", cancelPlan: "cancelPlan" }[dialog.kind]);
  useEffect(() => {
    previouslyFocused.current = document.activeElement as HTMLElement;
    dialogRef.current?.showModal();
    return () => {
      const trigger = previouslyFocused.current;
      // Successful conversion or deletion can remove the original edit button.
      if (trigger?.isConnected && trigger !== document.body) trigger.focus();
      else (document.querySelector<HTMLElement>(".heading-actions button.primary:not(:disabled)") ||
        document.getElementById("main-content"))?.focus();
    };
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (busy) return;
    if (installmentPermissionLost) { setError("forbidden"); return; }
    if (demo) { if (dialog.kind === "settings") { onDemoSettings(cycleDay); onClose(); } return; }
    const form = new FormData(event.currentTarget);
    setBusy(true); setError("");
    try {
      if ((dialog.kind === "plan" || dialog.kind === "cancelPlan") && !canManagePlans(role)) throw new ApiError("forbidden", 403);
      if (offline && ["create","invite","removeMember"].includes(dialog.kind)) throw new ApiError("onlineOnly", 503);
      if (dialog.kind === "create") {
        const result = await api<{ family: Family }>("families", "POST", { name: String(form.get("name")), currency: String(form.get("currency")), budgetStartDay: cycleDay }, user.id);
        await onSaved(result.family._id); onClose(); return;
      }
      if (!family) return;
      const base = `families/${family._id}`;
      if (dialog.kind === "expense") {
        const input = { title: String(form.get("title")), amountMinor: toMinor(String(form.get("amount"))), date: String(form.get("date")), category: String(form.get("category")), payerId: String(form.get("payer")), note: String(form.get("note") || ""), account: String(form.get("account") || "") };
        if (input.amountMinor <= 0) throw new Error("invalidAmount");
        if (installmentSelected) {
          if (!canManagePlans(role)) throw new ApiError("forbidden", 403);
          const paymentCount = Number(form.get("installmentCount"));
          const { amountMinor, date: firstDate, ...details } = input;
          const installment = { ...details, totalMinor: amountMinor, firstDate, paymentCount };
          if (paymentCount < 2 || !planSchema.safeParse(installment).success) throw new Error("invalidPlan");
          // A purchase is either an ordinary expense or one payment schedule, never both.
          await saveFinancial(expense ? `${base}/expenses/${expense._id}` : `${base}/plans`, "POST",
            expense ? { ...installment, revision: expense.revision } : installment, input.title);
        } else {
          await saveFinancial(`${base}/expenses${expense ? `/${expense._id}` : ""}`, expense ? "PATCH" : "POST", { ...input, ...(expense ? { revision: expense.revision } : {}) }, input.title);
        }
      } else if (dialog.kind === "budget") {
        const categoryLimits = Object.fromEntries(categories.map(category => [category, toMinor(String(form.get(category) || "0"))]));
        const totalMinor = toMinor(String(form.get("total") || "0"));
        if (Object.values(categoryLimits).reduce((a, b) => a + b, 0) > totalMinor) throw new Error("categoryBudgetExceeded");
        await saveFinancial(`${base}/budget`, "PUT", { month, totalMinor, categoryLimits, revision: snapshot?.budget?.revision || 0 }, t("monthBudget") + " " + month);
      } else if (dialog.kind === "plan") {
        const input = { title: String(form.get("title")), totalMinor: toMinor(String(form.get("total"))), paymentCount: Number(form.get("paymentCount")), firstDate: String(form.get("firstDate")), category: String(form.get("category")), payerId: String(form.get("payer")), note: String(form.get("note") || ""), account: String(form.get("account") || "") };
        if (!planSchema.safeParse(input).success) throw new Error("invalidPlan");
        await saveFinancial(`${base}/plans${plan ? `/${plan._id}` : ""}`, plan ? "PATCH" : "POST", { ...input, ...(plan ? { revision: plan.revision } : {}) }, input.title);
      } else if (dialog.kind === "cancelPlan") {
        await saveFinancial(`${base}/plans/${dialog.plan._id}`, "DELETE", { revision: dialog.plan.revision, cancelledFrom: String(form.get("cancelledFrom")) }, dialog.plan.title);
      } else if (dialog.kind === "settings") {
        await saveFinancial(`${base}/settings`, "PUT", { budgetStartDay: cycleDay, revision: family.settingsRevision ?? 0 }, t("cycleSettings"));
      } else if (dialog.kind === "invite") {
        const result = await api<{ token: string }>(`${base}/invitations`, "POST", { email: String(form.get("email")).trim().toLowerCase(), role: String(form.get("role")) },user.id);
        setLink(`${window.location.origin}/?invite=${result.token}`); await onSaved(); return;
      } else if (dialog.kind === "deleteExpense") {
        await saveFinancial(`${base}/expenses/${dialog.expense._id}`, "DELETE", { revision: dialog.expense.revision }, dialog.expense.title);
      } else if (dialog.kind === "removeMember") { await api(`${base}/members/${dialog.userId}`, "DELETE",undefined,user.id); }
      await onSaved(); onClose();
    } catch (issue) { setError(issue instanceof ApiError ? issue.code : issue instanceof Error && ["invalidAmount", "categoryBudgetExceeded", "invalidPlan"].includes(issue.message) ? issue.message : "connectionError"); }
    finally { setBusy(false); }
  }
  const moneyInput = (name: string, label: string, value = "", required = false) => <label className="field"><span>{label}</span><div className="amount-input"><input name={name} inputMode="decimal" defaultValue={value} required={required} placeholder="0.00" autoComplete="off" maxLength={12} /><span>{family?.currency || "ILS"}</span></div></label>;
  const dayField = <label className="field"><span>{t("resetDay")}</span><select name="budgetStartDay" value={cycleDay} onChange={event => setCycleDay(Number(event.target.value))}>{Array.from({ length: 31 }, (_, index) => index + 1).map(day => <option key={day} value={day}>{day}</option>)}</select></label>;
  const preview = budgetPeriod(month, cycleDay);
  const dateLabel = (date: string) => new Intl.DateTimeFormat(language === "ru" ? "ru-RU" : "en-GB", { dateStyle: "medium" }).format(new Date(`${date}T12:00:00`));

  return <dialog ref={dialogRef} className="budget-dialog" aria-labelledby="dialog-title" onCancel={event => { if (busy) event.preventDefault(); else onClose(); }} onClick={event => { if (event.target === event.currentTarget && !busy) { const rect = event.currentTarget.getBoundingClientRect(); if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) onClose(); } }}>
    <div className="dialog-heading"><h2 id="dialog-title">{heading}</h2><button className="icon-button" disabled={busy} onClick={onClose} aria-label={t("close")}><X size={20} /></button></div>
    <form onSubmit={event => void submit(event)}>
      {dialog.kind === "plan" && <PlanFields plan={plan} family={family} user={user} language={language} />}
      {dialog.kind === "cancelPlan" && <><p>{dialog.plan.title}</p><p className="small muted">{t("cancelPlanHelp")}</p><label className="field"><span>{t("cancelFrom")}</span><input name="cancelledFrom" type="date" min={todayLocal()} max="2099-12-31" defaultValue={todayLocal()} required /></label></>}
      {dialog.kind === "expense" && <><label className="field"><span>{t("title")}</span><input name="title" maxLength={100} required defaultValue={expense?.title || ""} placeholder={t("titlePlaceholder")} /></label><div className="form-grid"><label className="field"><span>{t(installmentSelected ? "totalAmount" : "amount")}</span><div className="amount-input"><input name="amount" inputMode="decimal" value={expenseAmount} onChange={event => setExpenseAmount(event.target.value)} required placeholder="0.00" autoComplete="off" maxLength={12} /><span>{family?.currency || "ILS"}</span></div></label><label className="field"><span>{t(installmentSelected ? "firstPayment" : "date")}</span><input type="date" name="date" min="2000-01-01" max="2099-12-31" required value={expenseDate} onChange={event => setExpenseDate(event.target.value)} /></label><label className="field"><span>{t("category")}</span><select name="category" defaultValue={expense?.category || "food"}>{categories.map(category => <option key={category} value={category}>{t(category)}</option>)}</select></label><label className="field"><span>{t("payer")}</span><select name="payer" defaultValue={expense?.payerId || user.id}>{family?.members.map(member => <option key={member.userId} value={member.userId}>{member.name}</option>)}{expense && !family?.members.some(member => member.userId === expense.payerId) && <option value={expense.payerId}>{t("removedPerson")}</option>}</select></label></div><label className="field"><span>{t("account")}</span><input name="account" maxLength={50} defaultValue={expense?.account || ""} placeholder={t("accountPlaceholder")} /></label>
        {canSelectInstallments && <><label className="field"><span>{t("plans")}</span><select name="paymentMode" value={installments ? "installments" : "single"} onChange={event => setInstallments(event.target.value === "installments")}><option value="single">{t("singlePayment")}</option><option value="installments">{t("installmentPurchase")}</option></select></label>
          {installmentSelected && <><label className="field"><span>{t("paymentCount")}</span><input name="installmentCount" type="number" inputMode="numeric" min={2} max={600} step={1} required value={installmentCount} onChange={event => setInstallmentCount(event.target.value)} /></label>
            <div className="cycle-preview" aria-live="polite">{installmentPreview && <><span className="small muted">{t("monthlyPayment")}</span><strong>{money(installmentPreview.minimum, family?.currency || "ILS", language)}{installmentPreview.minimum !== installmentPreview.maximum && ` – ${money(installmentPreview.maximum, family?.currency || "ILS", language)}`}</strong><span className="small muted">{t("endOfPayments")}: {dateLabel(installmentPreview.lastDate)}</span></>}<p className="small muted">{t(expense ? "convertExpenseHelp" : "installmentPurchaseHelp")}</p></div></>}
        </>}<label className="field"><span>{t("note")}</span><textarea name="note" rows={3} maxLength={500} defaultValue={expense?.note || ""} /></label></>}
      {dialog.kind === "budget" && <>{moneyInput("total", t("totalBudget"), snapshot?.budget ? minorInput(snapshot.budget.totalMinor) : "", true)}<h3 className="form-subheading">{t("categoryBudget")}</h3><div className="form-grid">{categories.map(category => <div key={category}>{moneyInput(category, t(category), minorInput(snapshot?.budget?.categoryLimits[category] || 0))}</div>)}</div><p className="small muted">{t("budgetHelp")}</p></>}
      {dialog.kind === "create" && <><p className="muted">{t("createText")}</p><label className="field"><span>{t("familyName")}</span><input name="name" maxLength={60} required placeholder={t("familyPlaceholder")} /></label><label className="field"><span>{t("currency")}</span><select name="currency" defaultValue="ILS">{currencies.map(currency => <option key={currency} value={currency}>{currency}</option>)}</select></label>{dayField}<p className="small muted">{t("shortMonthHelp")}</p></>}
      {dialog.kind === "settings" && <><p className="small muted">{t("cycleDescription")}</p>{dayField}<div className="cycle-preview"><strong>{dateLabel(preview.start)} — {dateLabel(preview.end)}</strong></div><p className="small muted">{t("shortMonthHelp")}</p><p className="small muted">{t("cycleChangeHelp")}</p></>}
      {dialog.kind === "invite" && <><p className="small muted">{t("inviteText")}</p>{link ? <div className="invite-result"><label className="field"><span>{t("invite")}</span><input value={link} readOnly onFocus={event => event.target.select()} /></label><button type="button" className="button secondary" onClick={async () => { try { await navigator.clipboard.writeText(link); setCopied(true); } catch { setCopied(false); } }}>{copied ? <Check size={16} /> : <Copy size={16} />}{t(copied ? "copied" : "copyLink")}</button></div> : <><label className="field"><span>{t("email")}</span><input name="email" type="email" required maxLength={254} placeholder="name@gmail.com" /></label><label className="field"><span>{t("role")}</span><select name="role" defaultValue="contributor">{(role === "owner" ? ["contributor", "viewer", "admin"] : ["contributor", "viewer"]).map(item => <option key={item} value={item}>{t(item)}</option>)}</select></label></>}</>}
      {dialog.kind === "deleteExpense" && <><p>{dialog.expense.title}</p><p className="muted">{t("deleteText")}</p></>}
      {dialog.kind === "removeMember" && <><p>{dialog.name}</p><p className="muted">{t("removeText")}</p></>}
      {(error || installmentPermissionLost) && <div className="form-error" role="alert">{t(error || "forbidden")}</div>}{demo && dialog.kind !== "settings" && <p className="small muted">{t("demoDisabled")}</p>}
      <div className="dialog-actions"><button type="button" className="button secondary" disabled={busy} onClick={onClose}>{t(link ? "close" : "cancel")}</button>{!link && <button className={`button ${["deleteExpense", "removeMember", "cancelPlan"].includes(dialog.kind) ? "danger" : "primary"}`} disabled={busy || installmentPermissionLost || (demo && dialog.kind !== "settings")} type="submit">{busy && <LoaderCircle size={16} className="spinner" />}{t(busy ? "saving" : demo && dialog.kind === "settings" ? "previewSettings" : dialog.kind === "invite" ? "createLink" : dialog.kind === "create" ? "create" : dialog.kind === "cancelPlan" ? "cancelPlan" : ["deleteExpense", "removeMember", "cancelPlan"].includes(dialog.kind) ? "delete" : "save")}</button>}</div>
    </form>
  </dialog>;
}

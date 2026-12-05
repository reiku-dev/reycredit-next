"use client";
import * as React from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Bell, BellOff, BellRing, X } from "lucide-react";
import { useSession } from "@/components/app/session";
import { Button } from "@/components/ui/button";
import { rpcRead } from "@/lib/client/rpc";

/** Web Push needs a service worker, the Push API and the Notification API. */
function pushSupported() {
  return typeof window !== "undefined" && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
}
function isIos() {
  return typeof navigator !== "undefined" && /iPad|iPhone|iPod/.test(navigator.userAgent);
}
function isStandalone() {
  return typeof window !== "undefined" && (window.matchMedia?.("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true);
}

function keyToBytes(base64Url: string): Uint8Array<ArrayBuffer> {
  const pad = "=".repeat((4 - (base64Url.length % 4)) % 4);
  const raw = atob((base64Url + pad).replace(/-/g, "+").replace(/_/g, "/"));
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}
function sameKey(a: ArrayBuffer | null | undefined, b: Uint8Array): boolean {
  if (!a) return false;
  const x = new Uint8Array(a);
  return x.length === b.length && x.every((v, i) => v === b[i]);
}

async function currentSubscription(): Promise<PushSubscription | null> {
  if (!pushSupported()) return null;
  const reg = await navigator.serviceWorker.ready;
  return reg.pushManager.getSubscription();
}

/**
 * Everything push-related for the signed-in borrower on this device: is it available, is it on, and how to turn
 * it on or off. The bell and the first-visit prompt share it, so they always agree.
 */
function usePush() {
  const session = useSession();
  const qc = useQueryClient();
  const supported = pushSupported();
  const permission: NotificationPermission = typeof Notification === "undefined" ? "default" : Notification.permission;

  const status = useQuery({
    queryKey: ["pushStatus", session.email],
    enabled: supported,
    queryFn: async () => {
      const sub = await currentSubscription();
      return rpcRead("getPushStatus", session.email, sub?.endpoint);
    },
  });
  const refresh = () => qc.invalidateQueries({ queryKey: ["pushStatus", session.email] });

  const turnOn = useMutation({
    mutationFn: async () => {
      const key = status.data?.publicKey;
      if (!key) throw new Error("Notifications are not available right now.");
      // Browsers only allow this question as the answer to a tap, which is why it can't be switched on for people.
      const result = await Notification.requestPermission();
      if (result !== "granted") throw new Error("Notifications were not allowed. You can allow them in your browser settings.");
      const reg = await navigator.serviceWorker.ready;
      const wanted = keyToBytes(key);
      let sub = await reg.pushManager.getSubscription();
      // A subscription made with different keys can never be sent to: replace it.
      if (sub && !sameKey(sub.options.applicationServerKey, wanted)) { await sub.unsubscribe(); sub = null; }
      if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: wanted });
      await rpcRead("savePushSubscription", session.email, sub.toJSON(), navigator.userAgent);
    },
    onSuccess: () => { toast.success("Notifications are on", { description: "You'll get a message here for statements, due dates, payments and new loans." }); void refresh(); },
    onError: (e: Error) => { toast.error("Couldn't turn on notifications", { description: e.message }); void refresh(); },
  });

  const turnOff = useMutation({
    mutationFn: async () => {
      const sub = await currentSubscription();
      if (sub) {
        await rpcRead("removePushSubscription", session.email, sub.endpoint);
        await sub.unsubscribe();
      }
    },
    onSuccess: () => { toast.success("Notifications are off", { description: "Tap the bell to turn them on again." }); void refresh(); },
    onError: (e: Error) => toast.error("Couldn't turn off notifications", { description: e.message }),
  });

  const available = supported && !status.isLoading && !status.error && !!status.data?.configured;
  const on = available && !!status.data?.thisDevice && permission === "granted";
  return { supported, available, on, blocked: available && permission === "denied" && !on, busy: turnOn.isPending || turnOff.isPending, turnOn: () => turnOn.mutate(), turnOff: () => turnOff.mutate() };
}

/**
 * Bell button for the portal header, next to the theme toggle. Tap it to turn notifications on for this phone,
 * tap again to turn them off. It stays out of the way when the server has no push keys or the browser can't do push.
 */
export function NotificationsBell() {
  const push = usePush();

  // On iPhone, push only works once the site is added to the Home Screen.
  if (!push.supported) {
    if (!(isIos() && !isStandalone())) return null;
    return (
      <Button variant="ghost" size="icon" aria-label="Notifications" onClick={() => toast("Turn on notifications", { description: "On iPhone, tap Share, then \u201CAdd to Home Screen\u201D, and open Rey Credit from the Home Screen. The bell works from there." })}>
        <Bell />
      </Button>
    );
  }
  if (!push.available) return null;

  return (
    <Button
      variant="ghost"
      size="icon"
      disabled={push.busy}
      aria-label={push.on ? "Turn off notifications" : "Turn on notifications"}
      title={push.on ? "Notifications are on. Tap to turn off." : "Turn on notifications"}
      onClick={() => {
        if (push.blocked) {
          toast("Notifications are blocked", { description: "Allow notifications for this site in your browser settings, then tap the bell again." });
          return;
        }
        if (push.on) push.turnOff(); else push.turnOn();
      }}
    >
      {push.on ? <BellRing className="text-primary" /> : push.blocked ? <BellOff /> : <Bell />}
    </Button>
  );
}

const LATER_KEY = "rc-push-later";
const LATER_DAYS = 7;

/**
 * A card at the top of the portal that asks the borrower to turn notifications on. Browsers never allow a site to
 * switch them on by itself (it has to be a tap), so this is how they get offered. "Not now" hides it for a week;
 * the bell in the header stays. Not shown once notifications are on or blocked.
 */
export function NotificationsPrompt() {
  const push = usePush();
  const [later, setLater] = React.useState(true);   // hidden until we have read the saved choice

  React.useEffect(() => {
    try {
      const at = Number(window.localStorage.getItem(LATER_KEY) || 0);
      setLater(!!at && Date.now() - at < LATER_DAYS * 86400000);
    } catch { setLater(false); }
  }, []);

  if (!push.available || push.on || push.blocked || later) return null;

  return (
    <div role="region" aria-label="Turn on notifications" data-testid="push-prompt" className="rounded-xl border bg-card p-4 shadow-sm">
      <div className="flex items-start gap-3">
        <span className="grid size-10 shrink-0 place-items-center rounded-full bg-primary/10 text-primary"><BellRing className="size-5" /></span>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold">Get notified on this phone</p>
          <p className="mt-0.5 text-[13px] leading-relaxed text-muted-foreground">Know right away when your statement is ready, a payment is due, or we receive your payment. Even when the app is closed.</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button size="sm" disabled={push.busy} onClick={() => push.turnOn()}><Bell /> Turn on notifications</Button>
            <Button size="sm" variant="ghost" onClick={() => { try { window.localStorage.setItem(LATER_KEY, String(Date.now())); } catch { /* ignore */ } setLater(true); }}>Not now</Button>
          </div>
        </div>
        <button aria-label="Dismiss" className="-mr-1 -mt-1 rounded-md p-1 text-muted-foreground hover:bg-accent" onClick={() => { try { window.localStorage.setItem(LATER_KEY, String(Date.now())); } catch { /* ignore */ } setLater(true); }}>
          <X className="size-4" />
        </button>
      </div>
    </div>
  );
}

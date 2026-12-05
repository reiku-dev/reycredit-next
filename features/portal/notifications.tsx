"use client";
import * as React from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Bell, Share } from "lucide-react";
import { SectionCard } from "@/components/app/primitives";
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

/** Borrower's "Notifications" card: turn push on or off for this phone, and send a test. */
export function NotificationsCard() {
  const session = useSession();
  const qc = useQueryClient();
  const supported = pushSupported();
  const [permission, setPermission] = React.useState<NotificationPermission>(() => (typeof Notification === "undefined" ? "default" : Notification.permission));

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
      const result = await Notification.requestPermission();
      setPermission(result);
      if (result !== "granted") throw new Error("Notifications were not allowed. You can allow them in your browser settings.");
      const reg = await navigator.serviceWorker.ready;
      const wanted = keyToBytes(key);
      let sub = await reg.pushManager.getSubscription();
      // A subscription made with different keys can never be sent to: replace it.
      if (sub && !sameKey(sub.options.applicationServerKey, wanted)) { await sub.unsubscribe(); sub = null; }
      if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: wanted });
      await rpcRead("savePushSubscription", session.email, sub.toJSON(), navigator.userAgent);
    },
    onSuccess: () => { toast.success("Notifications are on for this device."); void refresh(); },
    onError: (e: Error) => toast.error("Couldn't turn on notifications", { description: e.message }),
  });

  const turnOff = useMutation({
    mutationFn: async () => {
      const sub = await currentSubscription();
      if (sub) {
        await rpcRead("removePushSubscription", session.email, sub.endpoint);
        await sub.unsubscribe();
      }
    },
    onSuccess: () => { toast.success("Notifications are off for this device."); void refresh(); },
    onError: (e: Error) => toast.error("Couldn't turn off notifications", { description: e.message }),
  });

  const test = useMutation({
    mutationFn: () => rpcRead("sendTestPush", session.email),
    onSuccess: () => toast.success("Test sent. It should arrive in a moment."),
    onError: (e: Error) => toast.error("Test failed", { description: e.message }),
  });

  // On iPhone, push only works once the site is added to the Home Screen.
  if (!supported) {
    if (isIos() && !isStandalone()) {
      return (
        <SectionCard title="Notifications" description="Get a message on your phone for statements, due dates and payments.">
          <p className="flex items-start gap-2 text-sm text-muted-foreground">
            <Share className="mt-0.5 size-4 shrink-0" />
            On iPhone, first tap Share, then &ldquo;Add to Home Screen&rdquo;, and open Rey Credit from the Home Screen. The option to turn notifications on appears there.
          </p>
        </SectionCard>
      );
    }
    return null;
  }
  // Not switched on for the site, or still loading: stay out of the way.
  if (status.isLoading || status.error || !status.data?.configured) return null;

  const on = status.data.thisDevice && permission === "granted";
  const busy = turnOn.isPending || turnOff.isPending || test.isPending;

  return (
    <SectionCard
      title="Notifications"
      description="Get a message on this phone for statements, due dates, payments and new loans, even when the app is closed."
    >
      {status.data.problem ? <p className="mb-3 text-sm text-destructive">{status.data.problem}</p> : null}
      {permission === "denied" && !on ? (
        <p className="text-sm text-muted-foreground">Notifications are blocked for this site. Allow them in your browser&rsquo;s site settings, then come back and turn them on.</p>
      ) : on ? (
        <div className="flex flex-wrap items-center gap-2">
          <p className="mr-auto text-sm text-muted-foreground">On for this device.</p>
          <Button variant="outline" size="sm" disabled={busy} onClick={() => test.mutate()}>Send a test</Button>
          <Button variant="ghost" size="sm" disabled={busy} onClick={() => turnOff.mutate()}>Turn off</Button>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-3">
          <Button size="sm" disabled={busy} onClick={() => turnOn.mutate()}><Bell /> Turn on notifications</Button>
          {status.data.devices > 0 ? <p className="text-xs text-muted-foreground">Already on for {status.data.devices} other device{status.data.devices === 1 ? "" : "s"}.</p> : null}
        </div>
      )}
    </SectionCard>
  );
}

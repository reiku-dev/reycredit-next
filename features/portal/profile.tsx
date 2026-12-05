"use client";
import * as React from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Check, Pencil, X } from "lucide-react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input, Textarea } from "@/components/ui/input";
import { CardSkeleton, ErrorState, Field, KeyValue, SectionCard } from "@/components/app/primitives";
import { rpc, rpcRead } from "@/lib/client/rpc";

const FIELDS = [
  { key: "name", label: "Full name", max: 120, required: true },
  { key: "contactNumber", label: "Contact number", max: 40, inputMode: "tel" as const },
  { key: "address", label: "Address", max: 250, multiline: true },
  { key: "validId", label: "Valid ID number", max: 80 },
  { key: "ccEmail", label: "CC email", max: 200, inputMode: "email" as const, help: "A second address that gets a copy of your statements and receipts." },
] as const;
type FieldKey = (typeof FIELDS)[number]["key"];
type Values = Record<FieldKey, string>;

const clean = (v: unknown) => String(v ?? "").replace(/\s+/g, " ").trim();

export function useProfileRequests(email: string) {
  return useQuery({ queryKey: ["profileRequests", email], queryFn: () => rpcRead("getProfileRequests", email), refetchOnWindowFocus: true });
}

const when = (iso?: string | null) => (iso ? new Date(iso).toLocaleDateString("en-PH", { month: "short", day: "numeric", year: "numeric" }) : "");

export function ProfileSection({ email }: { email: string }) {
  const qc = useQueryClient();
  const profile = useQuery({ queryKey: ["profile", email], queryFn: () => rpcRead("getBorrowerPersonalDetails", email) });
  const requests = useProfileRequests(email);
  const [editing, setEditing] = React.useState(false);

  const cancel = useMutation({
    mutationFn: (id: number) => rpcRead("cancelProfileRequest", email, id),
    onSuccess: () => { toast.success("Request cancelled"); void qc.invalidateQueries({ queryKey: ["profileRequests", email] }); },
    onError: (e: Error) => toast.error("Couldn't cancel", { description: e.message }),
  });

  if (profile.isLoading) return <CardSkeleton rows={5} />;
  if (profile.error || !profile.data) return <SectionCard><ErrorState error={profile.error} onRetry={() => void profile.refetch()} /></SectionCard>;
  const p = profile.data;
  const pending = requests.data?.pending ?? null;
  const last = requests.data?.recent?.[0] ?? null;
  const canRequest = requests.data ? requests.data.enabled : false;
  const dash = (v: string) => v || <span className="text-muted-foreground">Not provided</span>;

  return (
    <>
      {pending ? (
        <Alert variant="warning" data-testid="profile-pending">
          <p className="font-semibold">Waiting for approval</p>
          <p className="mt-0.5 text-muted-foreground">Sent {when(pending.createdAt)}. We will let you know once it is reviewed. Your details stay as they are until then.</p>
          <ul className="mt-2 space-y-1">
            {pending.changes.map((c) => (
              <li key={c.key}><span className="text-muted-foreground">{c.label}:</span> <span className="font-medium">{c.to || "(blank)"}</span></li>
            ))}
          </ul>
          <Button variant="outline" size="sm" className="mt-3" loading={cancel.isPending} onClick={() => cancel.mutate(pending.id)}>
            <X /> Cancel request
          </Button>
        </Alert>
      ) : last ? (
        <Alert variant={last.status === "approved" ? "success" : "info"} data-testid="profile-last">
          <p className="font-semibold">
            {last.status === "approved" ? "Your last change was approved" : last.status === "declined" ? "Your last change was not approved" : "You cancelled your last request"}
            <span className="font-normal text-muted-foreground"> · {when(last.decidedAt || last.createdAt)}</span>
          </p>
          {last.note ? <p className="mt-0.5">{last.note}</p> : null}
        </Alert>
      ) : null}

      <SectionCard
        title="Your details"
        description="This is what we have on file for you."
        actions={
          <Button size="sm" variant="outline" data-testid="profile-edit" disabled={!!pending || !canRequest} onClick={() => setEditing(true)}>
            <Pencil /> Request edit
          </Button>
        }
      >
        <KeyValue
          rows={[
            { label: "Full name", value: dash(p.name) },
            { label: "Email (your sign-in)", value: p.email },
            { label: "Contact number", value: dash(p.contactNumber) },
            { label: "Address", value: dash(p.address) },
            { label: "Valid ID number", value: dash(p.validId) },
            { label: "CC email", value: dash(p.ccEmail) },
          ]}
        />
        <p className="mt-4 text-xs text-muted-foreground">
          {requests.data && !requests.data.enabled
            ? "Editing is not available yet. Please contact us to change your details."
            : "Changes are reviewed by us before they are saved. To change the email you sign in with, please contact us."}
        </p>
      </SectionCard>

      <EditDialog open={editing} onOpenChange={setEditing} email={email} current={p} />
    </>
  );
}

function EditDialog({ open, onOpenChange, email, current }: { open: boolean; onOpenChange: (o: boolean) => void; email: string; current: { name: string; contactNumber: string; address: string; validId: string; ccEmail: string } }) {
  const qc = useQueryClient();
  const initial = React.useMemo<Values>(() => ({
    name: clean(current.name), contactNumber: clean(current.contactNumber), address: clean(current.address),
    validId: clean(current.validId), ccEmail: clean(current.ccEmail),
  }), [current]);
  const [v, setV] = React.useState<Values>(initial);
  const [err, setErr] = React.useState<Partial<Record<FieldKey, string>>>({});
  React.useEffect(() => { if (open) { setV(initial); setErr({}); } }, [open, initial]);

  const changed = FIELDS.filter((f) => clean(v[f.key]) !== initial[f.key]);
  const send = useMutation({
    mutationFn: () => {
      const only: Record<string, string> = {};
      for (const f of changed) only[f.key] = clean(v[f.key]);
      return rpcRead("submitProfileRequest", email, only);
    },
    onSuccess: () => {
      toast.success("Request sent", { description: "We will review it and let you know." });
      void qc.invalidateQueries({ queryKey: ["profileRequests", email] });
      onOpenChange(false);
    },
    onError: (e: Error) => toast.error("Couldn't send", { description: e.message }),
  });

  function submit(ev: React.FormEvent) {
    ev.preventDefault();
    const next: Partial<Record<FieldKey, string>> = {};
    for (const f of FIELDS) {
      const val = clean(v[f.key]);
      if ("required" in f && f.required && !val) next[f.key] = `${f.label} can't be empty.`;
      else if (val.length > f.max) next[f.key] = `Too long (max ${f.max} characters).`;
      else if (f.key === "contactNumber" && val && !/^[0-9+()\-\s]{6,40}$/.test(val)) next[f.key] = "Enter a valid contact number.";
      else if (f.key === "ccEmail" && val && !/^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]+$/.test(val)) next[f.key] = "Enter a valid email address.";
    }
    if (!changed.length) next.name = next.name || "You haven't changed anything yet.";
    setErr(next);
    if (!Object.keys(next).length) send.mutate();
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="sm">
        <form onSubmit={submit} noValidate className="flex min-h-0 flex-1 flex-col">
          <DialogHeader>
            <DialogTitle>Request a change</DialogTitle>
            <DialogDescription>Update what is wrong, then send it. We review it before your details are saved.</DialogDescription>
          </DialogHeader>
          <DialogBody className="space-y-4">
            {FIELDS.map((f) => (
              <Field key={f.key} label={f.label} htmlFor={`pf-${f.key}`} error={err[f.key]} hint={"help" in f ? f.help : undefined}>
                {"multiline" in f ? (
                  <Textarea id={`pf-${f.key}`} rows={3} maxLength={f.max} value={v[f.key]} onChange={(e) => setV({ ...v, [f.key]: e.target.value })} aria-invalid={!!err[f.key]} />
                ) : (
                  <Input id={`pf-${f.key}`} maxLength={f.max} inputMode={"inputMode" in f ? f.inputMode : undefined} value={v[f.key]} onChange={(e) => setV({ ...v, [f.key]: e.target.value })} aria-invalid={!!err[f.key]} />
                )}
              </Field>
            ))}
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" loading={send.isPending}><Check /> Send request{changed.length ? ` (${changed.length})` : ""}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

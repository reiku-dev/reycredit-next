"use client";
import * as React from "react";
import Link from "next/link";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { CheckCircle2, ShieldCheck } from "lucide-react";
import { Brand } from "@/components/app/brand";
import { SiteFooter } from "@/components/app/site-footer";
import { Field } from "@/components/app/primitives";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { rpc } from "@/lib/client/rpc";

const schema = z
  .object({ password: z.string().min(8, "Use at least 8 characters."), confirm: z.string() })
  .refine((v) => v.password === v.confirm, { message: "The two passwords don't match.", path: ["confirm"] });
type Values = z.infer<typeof schema>;

/** Where the emailed reset / set-password link lands. The one-time token is in the URL fragment (after "#"). */
export function ResetPassword() {
  const [token, setToken] = React.useState<string | null>(null);
  const [done, setDone] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const form = useForm<Values>({ resolver: zodResolver(schema), defaultValues: { password: "", confirm: "" } });
  const e = form.formState.errors;

  React.useEffect(() => {
    const m = /(?:^#|&)t=([A-Za-z0-9_-]+)/.exec(window.location.hash || "");
    setToken(m ? m[1] : "");
    // take the token out of the address bar and history right away
    if (m) window.history.replaceState(null, "", window.location.pathname);
  }, []);

  async function onSubmit(v: Values) {
    setError(null);
    try {
      const r = await rpc("completePasswordReset", token || "", v.password);
      if (r && r.success) setDone(true);
      else setError((r && r.msg) || "Something went wrong.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
    }
  }

  return (
    <main className="flex min-h-dvh flex-col bg-background">
      <div className="mx-auto flex w-full max-w-md flex-1 flex-col justify-center gap-6 px-5 py-10">
        <Brand />
        {done ? (
          <div className="space-y-4 rounded-xl border bg-card p-6 text-center shadow-sm">
            <CheckCircle2 className="mx-auto size-10 text-emerald-600" aria-hidden />
            <h1 className="text-xl font-semibold">Password set</h1>
            <p className="text-sm text-muted-foreground">You can sign in with your new password now.</p>
            <Button asChild className="w-full"><Link href="/">Go to sign in</Link></Button>
          </div>
        ) : token === "" ? (
          <div className="space-y-4 rounded-xl border bg-card p-6 text-center shadow-sm">
            <h1 className="text-xl font-semibold">This link isn&apos;t complete</h1>
            <p className="text-sm text-muted-foreground">Open the button in your email again, or ask for a new link from the sign-in page.</p>
            <Button asChild variant="outline" className="w-full"><Link href="/">Back to sign in</Link></Button>
          </div>
        ) : (
          <form onSubmit={form.handleSubmit(onSubmit)} noValidate className="space-y-4 rounded-xl border bg-card p-6 shadow-sm">
            <div className="flex items-center gap-2">
              <ShieldCheck className="size-5 text-primary" aria-hidden />
              <h1 className="text-xl font-semibold">Choose a new password</h1>
            </div>
            <p className="text-sm text-muted-foreground">At least 8 characters. This link works once.</p>
            <Field label="New password" htmlFor="rp1" error={e.password?.message}><Input id="rp1" type="password" autoComplete="new-password" {...form.register("password")} aria-invalid={!!e.password} /></Field>
            <Field label="Confirm new password" htmlFor="rp2" error={e.confirm?.message}><Input id="rp2" type="password" autoComplete="new-password" {...form.register("confirm")} aria-invalid={!!e.confirm} /></Field>
            {error ? <Alert variant="danger">{error}</Alert> : null}
            <Button type="submit" className="w-full" loading={form.formState.isSubmitting} disabled={token === null}>Save password</Button>
            <p className="text-center text-xs text-muted-foreground"><Link href="/" className="underline underline-offset-2">Back to sign in</Link></p>
          </form>
        )}
      </div>
      <SiteFooter />
    </main>
  );
}

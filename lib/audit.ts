/**
 * Audit trail. Every change to money, loans, borrowers, settings and accounts is written to the append-only `audit_log` table
 * (integrity-phase2.sql). The database itself refuses to update or delete those rows.
 *
 * Secrets never go in: password hashes, tokens, PINs and keys are replaced by "[hidden]" before anything is stored.
 * If the table is missing the change still goes through (so money work is never blocked by a setup step), the problem is logged
 * loudly, and getSecurityStatus() reports it to the admin.
 */
import { db } from "./supabase";
import { getContext } from "./context";

const SECRET_KEY = /pass(word)?|hash|token|secret|pin\b|api[_-]?key|private|authorization/i;

/** Copy of a value that is safe to store: secrets hidden, long strings cut, dates as text. */
export function scrub(v: any, depth = 0): any {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return isNaN(v.getTime()) ? null : v.toISOString();
  if (typeof v === "string") return v.length > 2000 ? v.slice(0, 2000) + "…" : v;
  if (typeof v !== "object") return v;
  if (depth > 4) return "[nested]";
  if (Array.isArray(v)) return v.slice(0, 200).map((x) => scrub(x, depth + 1));
  const out: Record<string, any> = {};
  for (const k of Object.keys(v)) out[k] = SECRET_KEY.test(k) ? "[hidden]" : scrub(v[k], depth + 1);
  return out;
}

/** Keeps only the fields that differ, as { old, new } objects. Used so an edit logs what changed, not the whole row. */
export function diff(before: Record<string, any> | null, after: Record<string, any> | null, fields?: string[]) {
  const b = before || {}, a = after || {};
  const keys = fields || Array.from(new Set([...Object.keys(b), ...Object.keys(a)]));
  const o: Record<string, any> = {}, n: Record<string, any> = {};
  const same = (x: any, y: any) => String(x ?? "") === String(y ?? "") || (x !== "" && y !== "" && Number(x) === Number(y) && !isNaN(Number(x)));
  for (const k of keys) if (!same(b[k], a[k])) { o[k] = b[k] ?? null; n[k] = a[k] ?? null; }
  return { old: o, neu: n, changed: Object.keys(n) };
}

export type AuditEntry = { action: string; entity: string; entityId?: string | number | null; loanId?: number | null; old?: any; neu?: any; reason?: string | null };

let warned = false;
export async function audit(e: AuditEntry): Promise<boolean> {
  try {
    const ctx = getContext();
    const { error } = await db().from("audit_log").insert({
      actor: ctx.actor || "system", actor_role: ctx.role || null, ip: ctx.ip || null,
      action: e.action, entity: e.entity, entity_id: e.entityId == null ? null : String(e.entityId), loan_id: e.loanId ?? null,
      old_value: e.old === undefined ? null : scrub(e.old), new_value: e.neu === undefined ? null : scrub(e.neu),
      reason: e.reason ? String(e.reason).slice(0, 500) : null,
    });
    if (error) throw new Error(error.message);
    return true;
  } catch (err) {
    if (!warned) { warned = true; console.error("[audit] could not write the audit log (" + (err && err.message) + "). Run integrity-phase2.sql in Supabase."); }
    return false;
  }
}
export function resetAuditWarning() { warned = false; }

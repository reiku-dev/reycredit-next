import { db } from "./supabase";

/** What the public legal pages (privacy, interest and charges) say about the business. Reads Settings; falls back to safe defaults. */
export async function publicCompany() {
  const cfg: Record<string, string> = {};
  try {
    const { data } = await db().from("config").select("key,value");
    for (const r of data || []) if (r.value != null) cfg[r.key] = String(r.value);
  } catch { /* the pages still render with defaults */ }
  const real = (v?: string) => (v && !/^(Your |billing@example|09X)/i.test(v.trim()) ? v.trim() : "");
  return {
    name: cfg.COMPANY_NAME || "Rey Credit",
    lender: real(cfg.LENDER_NAME),
    address: real(cfg.COMPANY_ADDR),
    email: real(cfg.SUPPORT_EMAIL),
    phone: real(cfg.SUPPORT_PHONE),
    hours: cfg.OFFICE_HOURS || "",
    registration: (cfg.SEC_REG_NO || "").trim(),
    penaltyPct: Number(cfg.PENALTY_RATE) || 0,
    lateFee: Number(cfg.LATE_FEE_DEFAULT) || 0,
  };
}

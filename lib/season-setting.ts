import { db } from "./supabase";

/** Whether the sign-in screen may dress up for holidays (Settings -> Company -> Sign-in look). On unless switched off. */
export async function seasonalThemeEnabled(): Promise<boolean> {
  try {
    const { data } = await db().from("config").select("value").eq("key", "SEASONAL_THEME").maybeSingle();
    return String(data?.value ?? "on").toLowerCase() !== "off";
  } catch {
    return true; // a database hiccup should never break the sign-in page
  }
}

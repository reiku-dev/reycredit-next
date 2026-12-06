import { redirect } from "next/navigation";
import { currentSession } from "@/lib/auth";
import { SignIn } from "@/features/auth/sign-in";
import { isSeasonId, seasonFor } from "@/lib/season";
import { seasonalThemeEnabled } from "@/lib/season-setting";

export const dynamic = "force-dynamic";

export default async function Home({ searchParams }: { searchParams: { expired?: string; season?: string } }) {
  const session = await currentSession();
  if (session) redirect(session.role === "ADMIN" ? "/admin" : "/portal");
  // The screen dresses up for the day's holiday by itself unless it is switched off in Settings.
  // ?season=christmas (or none) always lets you preview a look, even when it is switched off.
  const forced = searchParams.season === "none" || isSeasonId(searchParams.season);
  const season = searchParams.season === "none" ? null : isSeasonId(searchParams.season) ? searchParams.season : (await seasonalThemeEnabled()) ? seasonFor() : null;
  return <SignIn expired={searchParams.expired === "1"} season={season} previewing={forced} />;
}

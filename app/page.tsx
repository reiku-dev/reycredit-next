import { redirect } from "next/navigation";
import { currentSession } from "@/lib/auth";
import { SignIn } from "@/features/auth/sign-in";
import { isSeasonId, seasonFor } from "@/lib/season";

export const dynamic = "force-dynamic";

export default async function Home({ searchParams }: { searchParams: { expired?: string; season?: string } }) {
  const session = await currentSession();
  if (session) redirect(session.role === "ADMIN" ? "/admin" : "/portal");
  // The screen dresses up for the day's holiday by itself. ?season=christmas (or none) lets you preview one.
  const season = searchParams.season === "none" ? null : isSeasonId(searchParams.season) ? searchParams.season : seasonFor();
  return <SignIn expired={searchParams.expired === "1"} season={season} />;
}

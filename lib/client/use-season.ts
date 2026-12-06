"use client";
import * as React from "react";
import { usePortalInfo } from "@/lib/client/queries";
import { isSeasonId, seasonFor, type SeasonId } from "@/lib/season";

/**
 * Today's holiday look for the pages after sign-in. Null when there is none or it is switched off in Settings.
 * Worked out in the browser (by the Philippine date) once the page has loaded. Adding ?season=christmas to the
 * address previews a look even when it is switched off.
 */
export function useHolidaySeason(): SeasonId | null {
  const { data: info } = usePortalInfo();
  const [pick, setPick] = React.useState<{ season: SeasonId | null; forced: boolean }>({ season: null, forced: false });
  React.useEffect(() => {
    const q = new URLSearchParams(window.location.search).get("season");
    if (q === "none") setPick({ season: null, forced: true });
    else if (isSeasonId(q)) setPick({ season: q, forced: true });
    else setPick({ season: seasonFor(new Date()), forced: false });
  }, []);
  return pick.forced || info?.seasonalTheme !== false ? pick.season : null;
}

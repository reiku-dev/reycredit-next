import * as React from "react";
import type { PieceId } from "@/lib/season";

/**
 * Small drawn pictures for the holiday looks. They are SVG, so they look the same on every phone and
 * computer (emoji change shape from one device to the next). Each one is drawn on a 24 x 24 grid.
 */
const ART: Record<PieceId, React.ReactNode> = {
  snow: (
    <g stroke="#e0f2fe" strokeWidth="1.7" strokeLinecap="round" fill="none">
      <path d="M12 2v20M3.3 7l17.4 10M3.3 17L20.7 7" />
      <path d="M12 5.2l-2-2M12 5.2l2-2M12 18.8l-2 2M12 18.8l2 2" />
    </g>
  ),
  star: <polygon points="12,2 14.9,8.6 22,9.3 16.6,14 18.2,21 12,17.3 5.8,21 7.4,14 2,9.3 9.1,8.6" fill="#fbbf24" />,
  gift: (
    <g>
      <rect x="4" y="11" width="16" height="10" rx="1.5" fill="#dc2626" />
      <rect x="3" y="7.5" width="18" height="4" rx="1.2" fill="#ef4444" />
      <rect x="11" y="7.5" width="2" height="13.5" fill="#fde68a" />
      <path d="M12 7.5C9 7.5 7 5.5 8.5 4.2 10 3 12 5.2 12 7.5zM12 7.5c3 0 5-2 3.5-3.3C14 3 12 5.2 12 7.5z" fill="#fde68a" />
    </g>
  ),
  bell: (
    <g>
      <path d="M12 3a1 1 0 0 1 1 1v.6a6 6 0 0 1 5 5.9V15l2 2v1H4v-1l2-2v-4.5a6 6 0 0 1 5-5.9V4a1 1 0 0 1 1-1z" fill="#fbbf24" />
      <circle cx="12" cy="20.2" r="1.9" fill="#f59e0b" />
    </g>
  ),
  spark: <path d="M12 1.5c.7 5.2 1.8 8.8 10.5 10.5-8.7 1.7-9.8 5.3-10.5 10.5C11.3 17.3 10.2 13.7 1.5 12 10.2 10.3 11.3 6.7 12 1.5z" fill="#fef3c7" />,
  confetti: (
    <g>
      <rect x="2" y="4" width="6" height="2.2" rx="1" fill="#f472b6" transform="rotate(30 5 5)" />
      <rect x="15" y="2" width="6" height="2.2" rx="1" fill="#38bdf8" transform="rotate(-40 18 3)" />
      <rect x="9" y="10" width="6" height="2.2" rx="1" fill="#fbbf24" transform="rotate(75 12 11)" />
      <rect x="3" y="15" width="6" height="2.2" rx="1" fill="#a3e635" transform="rotate(-25 6 16)" />
      <rect x="15" y="16" width="6" height="2.2" rx="1" fill="#c084fc" transform="rotate(50 18 17)" />
      <circle cx="20" cy="10" r="1.4" fill="#fb7185" /><circle cx="5" cy="10" r="1.2" fill="#fde047" />
    </g>
  ),
  lantern: (
    <g>
      <path d="M12 2v3" stroke="#fbbf24" strokeWidth="1.4" strokeLinecap="round" />
      <rect x="8" y="4.6" width="8" height="2.2" rx="1" fill="#fbbf24" />
      <ellipse cx="12" cy="12.6" rx="7" ry="6" fill="#dc2626" />
      <path d="M9 7.6c-2 3-2 8 0 10.4M15 7.6c2 3 2 8 0 10.4" stroke="#fca5a5" strokeWidth="1" fill="none" />
      <rect x="9" y="18" width="6" height="2" rx="1" fill="#fbbf24" />
      <path d="M12 20v3.4" stroke="#fbbf24" strokeWidth="1.4" strokeLinecap="round" />
    </g>
  ),
  envelope: (
    <g>
      <rect x="5" y="3" width="14" height="18" rx="2" fill="#dc2626" />
      <path d="M5 8l7 4 7-4" stroke="#fbbf24" strokeWidth="1.3" fill="none" strokeLinejoin="round" />
      <circle cx="12" cy="15.2" r="2.6" fill="#fbbf24" />
    </g>
  ),
  heart: <path d="M12 21s-8-5.2-8-11a4.5 4.5 0 0 1 8-2.8A4.5 4.5 0 0 1 20 10c0 5.8-8 11-8 11z" fill="#f472b6" />,
  gear: (
    <g fill="#93c5fd">
      <rect x="10.5" y="2" width="3" height="20" rx="1" />
      <rect x="10.5" y="2" width="3" height="20" rx="1" transform="rotate(45 12 12)" />
      <rect x="10.5" y="2" width="3" height="20" rx="1" transform="rotate(90 12 12)" />
      <rect x="10.5" y="2" width="3" height="20" rx="1" transform="rotate(135 12 12)" />
      <circle cx="12" cy="12" r="6.6" />
      <circle cx="12" cy="12" r="2.6" fill="#0b2a4a" />
    </g>
  ),
  flower: (
    <g>
      {[[12, 6.4], [17.3, 10.3], [15.2, 16.5], [8.8, 16.5], [6.7, 10.3]].map(([x, y], i) => <circle key={i} cx={x} cy={y} r="3.9" fill="#f9a8d4" />)}
      <circle cx="12" cy="12.2" r="3" fill="#fde68a" />
    </g>
  ),
  sun: (
    <g>
      <g stroke="#fde047" strokeWidth="2" strokeLinecap="round">
        <path d="M12 1.8v3.4M12 18.8v3.4M1.8 12h3.4M18.8 12h3.4" />
        <path d="M12 1.8v3.4M12 18.8v3.4M1.8 12h3.4M18.8 12h3.4" transform="rotate(45 12 12)" />
      </g>
      <circle cx="12" cy="12" r="5" fill="#fde047" />
    </g>
  ),
  pumpkin: (
    <g>
      <ellipse cx="12" cy="14" rx="9" ry="7.5" fill="#f97316" />
      <path d="M12 6.6c-3 2-3 12.8 0 14.8M12 6.6c3 2 3 12.8 0 14.8" stroke="#c2410c" strokeWidth="1.1" fill="none" />
      <rect x="11" y="2.6" width="2.2" height="4.4" rx="1" fill="#65a30d" />
    </g>
  ),
  bat: <path d="M12 8c-1.5-2-4-3-8-3 1 1.5 1.2 3 .8 4.5C3.5 10 2 11.5 1.5 13c2-.8 4 0 5 1.5C8 13.5 10 13.5 12 17c2-3.5 4-3.5 5.5-2.5 1-1.5 3-2.3 5-1.5-.5-1.5-2-3-3.3-3.5-.4-1.5-.2-3 .8-4.5-4 0-6.5 1-8 3z" fill="#a78bfa" />,
  ghost: (
    <g>
      <path d="M12 2a7 7 0 0 0-7 7v12l2.3-2 2.4 2 2.3-2 2.3 2 2.4-2 2.3 2V9a7 7 0 0 0-7-7z" fill="#f1f5f9" />
      <circle cx="9.5" cy="10" r="1.2" fill="#0f172a" /><circle cx="14.5" cy="10" r="1.2" fill="#0f172a" />
      <ellipse cx="12" cy="14" rx="1.3" ry="1.8" fill="#0f172a" />
    </g>
  ),
  candle: (
    <g>
      <rect x="9" y="10.5" width="6" height="11.5" rx="1" fill="#fef3c7" />
      <path d="M12 1.8c2 3 3 4.5 3 6.2a3 3 0 0 1-6 0c0-1.7 1-3.2 3-6.2z" fill="#fb923c" />
      <path d="M12 5.5c1 1.5 1.5 2.2 1.5 3a1.5 1.5 0 0 1-3 0c0-.8.5-1.5 1.5-3z" fill="#fde047" />
    </g>
  ),
  marigold: (
    <g>
      {Array.from({ length: 8 }, (_, i) => { const a = (i * Math.PI) / 4; return <circle key={i} cx={12 + 6.2 * Math.cos(a)} cy={12 + 6.2 * Math.sin(a)} r="3.3" fill="#f59e0b" />; })}
      <circle cx="12" cy="12" r="3.6" fill="#b45309" />
    </g>
  ),
  tie: (
    <g>
      <path d="M9 4h6l-1 4 2 12-4 3-4-3 2-12-1-4z" fill="#38bdf8" />
      <rect x="9" y="2" width="6" height="3.2" rx="1" fill="#0ea5e9" />
    </g>
  ),
  santa: (
    <g>
      <path d="M2.5 18C4 9 10 3.5 18 4.2c-.8 3-.5 8.5 3.5 13.8z" fill="#dc2626" />
      <rect x="1.5" y="16.5" width="21" height="5.2" rx="2.6" fill="#f8fafc" />
      <circle cx="19.5" cy="4.6" r="2.8" fill="#f8fafc" />
    </g>
  ),
  party: (
    <g>
      <path d="M12 3l8 19H4z" fill="#a855f7" />
      <path d="M8.2 12.5l8.4 3.6M6.2 17.5l11.6 3.6" stroke="#fde047" strokeWidth="1.6" fill="none" />
      <circle cx="12" cy="2.8" r="2.2" fill="#fbbf24" />
    </g>
  ),
  witch: (
    <g>
      <path d="M12 2c1 5 2 9 6 16H6c3-4 5-8 6-16z" fill="#6d28d9" />
      <rect x="7" y="14.2" width="10" height="2.6" fill="#fb923c" />
      <ellipse cx="12" cy="19.2" rx="11" ry="3" fill="#312e81" />
    </g>
  ),
};

export function Art({ id, ...rest }: { id: PieceId } & React.SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden focusable="false" {...rest}>
      {ART[id]}
    </svg>
  );
}

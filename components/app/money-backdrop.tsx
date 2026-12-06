import * as React from "react";
import { cn } from "@/lib/client/utils";
import { Art } from "@/components/app/holiday-art";
import { LOOKS, type SeasonId } from "@/lib/season";

/**
 * A calm, animated "money" scene for the sign-in screen: coins that flip and rise, credit cards that drift,
 * a growing chart line and soft glowing light. Pure CSS (transform and opacity only), no images and no
 * JavaScript, so it is light on a phone. Positions are fixed numbers (not random) so the server and the
 * browser render the same thing. People who ask their device for reduced motion get the still picture.
 */

type Coin = { x: number; s: number; d: number; t: number; glyph: string };
// x = % from the left, s = size in px, d = start delay (s), t = time to float up (s)
const COINS: Coin[] = [
  { x: 6, s: 34, d: 0, t: 16, glyph: "₱" },
  { x: 20, s: 22, d: 5, t: 19, glyph: "₱" },
  { x: 34, s: 44, d: 9, t: 22, glyph: "₱" },
  { x: 49, s: 26, d: 2, t: 17, glyph: "₱" },
  { x: 62, s: 38, d: 12, t: 21, glyph: "₱" },
  { x: 76, s: 24, d: 7, t: 18, glyph: "₱" },
  { x: 89, s: 40, d: 3, t: 20, glyph: "₱" },
  { x: 13, s: 28, d: 14, t: 23, glyph: "$" },
  { x: 70, s: 30, d: 16, t: 24, glyph: "$" },
];

type Card = { x: number; y: number; w: number; r: number; d: number; t: number; from: string; to: string };
const CARDS: Card[] = [
  { x: 8, y: 14, w: 108, r: -14, d: 0, t: 13, from: "#2563eb", to: "#7c3aed" },
  { x: 62, y: 30, w: 92, r: 11, d: 3, t: 15, from: "#0ea5e9", to: "#2563eb" },
  { x: 24, y: 66, w: 100, r: 8, d: 6, t: 14, from: "#7c3aed", to: "#db2777" },
];

const SYMBOLS: { x: number; y: number; t: string; d: number; s: number }[] = [
  { x: 82, y: 12, t: "%", d: 0, s: 44 },
  { x: 10, y: 48, t: "$", d: 2, s: 38 },
  { x: 78, y: 62, t: "€", d: 4, s: 40 },
  { x: 44, y: 8, t: "¥", d: 6, s: 32 },
  { x: 52, y: 78, t: "₱", d: 1, s: 46 },
];

// Holiday pieces: x = % from the left, size in px, start delay and trip time in seconds. Fixed, not random.
const PIECES = Array.from({ length: 14 }, (_, i) => ({ x: (i * 37 + 5) % 96, s: 18 + ((i * 11) % 22), d: (i * 1.9) % 13, t: 13 + ((i * 5) % 9) }));

export function MoneyBackdrop({ className, season, compact }: { className?: string; season?: SeasonId | null; compact?: boolean }) {
  const look = season ? LOOKS[season] : null;
  const vars = look ? ({ ["--mb-bg" as string]: look.bg, ["--mb-ga" as string]: look.glowA, ["--mb-gb" as string]: look.glowB, ["--mb-line" as string]: look.line } as React.CSSProperties) : undefined;
  return (
    <div aria-hidden data-season={season || "none"} style={vars} className={cn("mb-scene pointer-events-none overflow-hidden", className)}>
      <div className="mb-glow mb-glow-a" />
      <div className="mb-glow mb-glow-b" />
      {compact ? null : <div className="mb-grid" />}

      {/* growing chart line along the bottom */}
      {compact ? null : <svg className="absolute inset-x-0 bottom-0 h-[38%] w-full" viewBox="0 0 400 160" preserveAspectRatio="none">
        <defs>
          <linearGradient id="mb-area" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#38bdf8" stopOpacity="0.22" />
            <stop offset="1" stopColor="#38bdf8" stopOpacity="0" />
          </linearGradient>
        </defs>
        <path className="mb-area" d="M0 140 L40 122 L80 130 L130 96 L180 108 L230 70 L280 82 L330 44 L400 24 L400 160 L0 160 Z" fill="url(#mb-area)" />
        <path className="mb-line" pathLength={1} d="M0 140 L40 122 L80 130 L130 96 L180 108 L230 70 L280 82 L330 44 L400 24" fill="none" stroke="var(--mb-line, #7dd3fc)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
      </svg>}

      {look
        ? <div className={cn("absolute inset-0", compact && "opacity-45")}>{PIECES.map((p, i) => (
            <span key={i} className={look.mode === "fall" ? "mb-piece mb-piece-fall" : "mb-piece mb-piece-rise"}
              style={{ left: `${p.x}%`, width: p.s + 6, height: p.s + 6, animationDelay: `-${p.d}s`, animationDuration: `${p.t}s` }}>
              <Art id={look.glyphs[i % look.glyphs.length]} className="size-full" />
            </span>
          ))}</div>
        : null}

      {(look ? [] : SYMBOLS).map((s, i) => (
        <span key={i} className="mb-symbol" style={{ left: `${s.x}%`, top: `${s.y}%`, fontSize: s.s, animationDelay: `${s.d}s` }}>
          {s.t}
        </span>
      ))}

      {(look ? [] : CARDS).map((c, i) => (
        <div key={i} className="mb-card" style={{ left: `${c.x}%`, top: `${c.y}%`, width: c.w, ["--r" as string]: `${c.r}deg`, animationDelay: `${c.d}s`, animationDuration: `${c.t}s`, background: `linear-gradient(135deg, ${c.from}, ${c.to})` }}>
          <span className="mb-chip" />
          <span className="mb-wave" />
          <span className="mb-digits" />
        </div>
      ))}

      {(compact ? [] : !look || look.coins ? COINS : []).map((c, i) => (
        <div key={i} className="mb-coin-rise" style={{ left: `${c.x}%`, width: c.s, height: c.s, animationDelay: `-${c.d}s`, animationDuration: `${c.t}s` }}>
          <div className="mb-coin" style={{ fontSize: c.s * 0.52, animationDelay: `-${c.d}s` }}>
            {c.glyph}
          </div>
        </div>
      ))}
    </div>
  );
}

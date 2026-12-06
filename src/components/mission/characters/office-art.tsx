import type { ReactNode } from "react";
import type { PieceId } from "@/lib/mission/characters/office-layout";

/**
 * Provisional office artwork, drawn in code. Every piece is front-on with its top surface showing (one consistent
 * three-quarter view), sits on its own floor anchor at the bottom centre of its box, and takes colours from the
 * office palette in office.css, so the light and dark themes both work. Any piece can be replaced by a finished PNG,
 * SVG or sprite sheet listed in /office/art.json without touching this file (see office-art-overrides.ts).
 *
 * These are stand-ins, not finished artwork. docs/HQ-TRANSFORMATION-PLAN.md lists what needs drawing properly.
 */

export type ArtState = { on?: boolean; busy?: boolean; count?: number; night?: boolean };
type Art = (s: ArtState) => ReactNode;

const shadow = (cx: number, cy: number, rx: number, ry = rx * 0.16) => <ellipse cx={cx} cy={cy} rx={rx} ry={ry} fill="var(--room-shadow)" />;

/** A desk: oak top, front panel, legs. Width and height in viewBox units. */
function desk(w: number, h: number, x = 0, y = 0) {
  return (
    <g transform={`translate(${x} ${y})`}>
      <rect x="6" y={h * 0.32} width={w - 12} height={h * 0.66} rx="4" fill="var(--oak)" />
      <rect x="0" y={h * 0.2} width={w} height={h * 0.16} rx="5" fill="var(--oak-light)" />
      <rect x="0" y={h * 0.34} width={w} height="3" fill="var(--oak-dark)" opacity="0.35" />
      <rect x={w * 0.62} y={h * 0.44} width={w * 0.3} height={h * 0.18} rx="3" fill="var(--oak-dark)" opacity="0.28" />
      <rect x={w * 0.62} y={h * 0.68} width={w * 0.3} height={h * 0.18} rx="3" fill="var(--oak-dark)" opacity="0.28" />
      <circle cx={w * 0.77} cy={h * 0.53} r="2.4" fill="var(--brass)" />
      <circle cx={w * 0.77} cy={h * 0.77} r="2.4" fill="var(--brass)" />
    </g>
  );
}

/** A monitor whose screen lights in the owner's colour only while the owner is really working. */
function monitor(x: number, y: number, w: number, h: number, on: boolean | undefined, lines = 4) {
  return (
    <g transform={`translate(${x} ${y})`} className="art-monitor" data-on={on ? "" : undefined}>
      <rect x={w / 2 - 4} y={h} width="8" height="10" fill="var(--metal)" />
      <rect x={w / 2 - 16} y={h + 8} width="32" height="4" rx="2" fill="var(--metal)" />
      <rect width={w} height={h} rx="5" fill="var(--bezel)" />
      <rect x="4" y="4" width={w - 8} height={h - 8} rx="3" className="art-screen" />
      {Array.from({ length: lines }, (_, i) => (
        <rect key={i} className="art-code" x="9" y={9 + i * ((h - 16) / lines)} width={(w - 18) * [0.7, 0.45, 0.85, 0.55, 0.65][i % 5]!} height="3" rx="1.5" />
      ))}
    </g>
  );
}

function plant(x: number, y: number, s = 1) {
  return (
    <g transform={`translate(${x} ${y}) scale(${s})`}>
      <path d="M0 0 C-14 -18 -16 -36 -4 -52 C-2 -34 2 -22 0 0Z" fill="var(--leaf-dark)" />
      <path d="M0 0 C12 -16 20 -34 10 -50 C4 -32 0 -20 0 0Z" fill="var(--leaf)" />
      <path d="M0 0 C-22 -8 -30 -20 -28 -30 C-16 -24 -6 -14 0 0Z" fill="var(--leaf)" />
      <path d="M0 0 C20 -6 28 -16 30 -26 C18 -22 8 -12 0 0Z" fill="var(--leaf-dark)" />
      <path d="M-13 0 H13 L10 20 H-10Z" fill="var(--terracotta)" />
      <rect x="-14" y="-2" width="28" height="5" rx="2" fill="var(--terracotta-dark)" />
    </g>
  );
}

function mug(x: number, y: number, colour = "var(--ivory)") {
  return (
    <g transform={`translate(${x} ${y})`}>
      <rect x="0" y="0" width="12" height="13" rx="2" fill={colour} stroke="var(--line)" strokeWidth="1" />
      <path d="M12 3 q6 0 6 4 q0 4 -6 4" fill="none" stroke="var(--line)" strokeWidth="1.6" />
    </g>
  );
}

function chair(x: number, y: number, colour = "var(--sage)") {
  return (
    <g transform={`translate(${x} ${y})`}>
      <rect x="-3" y="-44" width="36" height="34" rx="9" fill={colour} />
      <rect x="-6" y="-14" width="42" height="12" rx="5" fill={colour} />
      <rect x="-6" y="-14" width="42" height="4" rx="2" fill="#fff" opacity="0.18" />
      <rect x="13" y="-2" width="4" height="14" fill="var(--metal)" />
      <rect x="2" y="10" width="26" height="4" rx="2" fill="var(--metal)" />
    </g>
  );
}

/** Ozo: a small central command console with a round status light and personal bits. */
const ozo: Art = ({ on }) => (
  <svg viewBox="0 0 240 150" className="office-art">
    {shadow(120, 144, 110)}
    <path d="M14 70 Q120 44 226 70 L218 142 Q120 128 22 142Z" fill="var(--oak)" />
    <path d="M10 62 Q120 34 230 62 L226 74 Q120 48 14 74Z" fill="var(--oak-light)" />
    <rect x="86" y="24" width="68" height="42" rx="8" fill="var(--bezel)" />
    <rect x="91" y="29" width="58" height="32" rx="5" className="art-screen" data-on={on ? "" : undefined} />
    <circle cx="120" cy="45" r="9" className="art-ring" data-on={on ? "" : undefined} />
    {mug(40, 48, "var(--dusty)")}
    <rect x="176" y="50" width="30" height="8" rx="2" fill="var(--lavender)" />
    <rect x="178" y="44" width="26" height="7" rx="2" fill="var(--sage)" />
    <circle cx="70" cy="58" r="4" fill="var(--brass)" />
    <circle cx="160" cy="58" r="4" fill="var(--brass)" />
  </svg>
);

/** Claude: a slightly chaotic engineering workshop: two code screens, tools, coffee, a pinned drawing. */
const claude: Art = ({ on }) => (
  <svg viewBox="0 0 280 210" className="office-art">
    {shadow(140, 204, 132)}
    <g transform="translate(176 6) rotate(4)">
      <rect width="76" height="56" rx="2" fill="var(--paper)" stroke="var(--line)" />
      <path d="M10 44 L30 16 L46 34 L64 12" fill="none" stroke="var(--dusty-dark)" strokeWidth="2" />
      <circle cx="30" cy="16" r="3" fill="none" stroke="var(--dusty-dark)" />
      <rect x="8" y="6" width="24" height="3" fill="var(--line)" />
      <circle cx="38" cy="3" r="3" fill="var(--terracotta)" />
    </g>
    {desk(260, 130, 10, 76)}
    {monitor(34, 44, 86, 58, on, 5)}
    {monitor(126, 50, 70, 52, on, 4)}
    <g transform="translate(206 92)">
      <rect width="40" height="14" rx="3" fill="var(--terracotta)" />
      <rect x="4" y="-6" width="32" height="7" rx="2" fill="var(--terracotta-dark)" />
      <rect x="15" y="-10" width="10" height="5" rx="2" fill="var(--metal)" />
    </g>
    {mug(14, 92)}
    <path d="M18 88 q2 -6 0 -10 M24 88 q2 -6 0 -10" stroke="var(--line)" strokeWidth="1.2" fill="none" opacity="0.6" />
    <rect x="160" y="104" width="34" height="3" rx="1" fill="var(--paper)" transform="rotate(-8 177 105)" />
    <rect x="148" y="100" width="30" height="3" rx="1" fill="var(--paper)" transform="rotate(6 163 101)" />
    <path d="M246 100 l10 -14" stroke="var(--metal)" strokeWidth="4" strokeLinecap="round" />
  </svg>
);

/** ChatGPT: a calm strategy corner: planning board with notes, a desk with a notebook, a comfy chair. */
const chatgpt: Art = ({ on }) => (
  <svg viewBox="0 0 300 220" className="office-art">
    {shadow(150, 214, 140)}
    <g transform="translate(150 4)">
      <rect width="132" height="88" rx="4" fill="var(--ivory)" stroke="var(--line)" strokeWidth="2" />
      {[[10, 10, "var(--sage)"], [44, 14, "var(--lavender)"], [80, 10, "var(--dusty)"], [14, 48, "var(--terracotta-soft)"], [52, 50, "var(--sage)"], [92, 46, "var(--lavender)"]].map(([x, y, c], i) => (
        <rect key={i} x={x as number} y={y as number} width="28" height="26" rx="2" fill={c as string} transform={`rotate(${(i % 3) - 1} ${(x as number) + 14} ${(y as number) + 13})`} />
      ))}
      <path d="M38 23 H44 M72 27 H80 M42 61 H52" stroke="var(--line)" strokeWidth="1.5" />
      <rect x="60" y="88" width="10" height="20" fill="var(--metal)" />
    </g>
    {desk(200, 116, 16, 100)}
    {monitor(40, 78, 74, 50, on, 4)}
    <g transform="translate(128 118) rotate(-6)">
      <rect width="46" height="30" rx="3" fill="var(--forest)" />
      <rect x="4" y="3" width="38" height="24" rx="2" fill="var(--paper)" />
      <path d="M8 10 H34 M8 16 H30 M8 22 H24" stroke="var(--line)" strokeWidth="1.2" />
    </g>
    <g transform="translate(232 132)">
      <rect x="0" y="18" width="62" height="52" rx="14" fill="var(--sage)" />
      <rect x="-6" y="44" width="74" height="26" rx="10" fill="var(--sage-dark)" />
      <rect x="6" y="66" width="6" height="16" fill="var(--oak-dark)" />
      <rect x="50" y="66" width="6" height="16" fill="var(--oak-dark)" />
    </g>
  </svg>
);

/** Gemini: a quiet research library: a tall bookcase, reading lamp and a research display. */
const gemini: Art = ({ on }) => {
  const colours = ["var(--dusty)", "var(--lavender)", "var(--sage)", "var(--terracotta)", "var(--forest)", "var(--paper)"];
  return (
    <svg viewBox="0 0 260 240" className="office-art">
      {shadow(130, 234, 122)}
      <g transform="translate(6 0)">
        <rect width="112" height="226" rx="4" fill="var(--oak-dark)" />
        <rect x="6" y="6" width="100" height="214" rx="2" fill="var(--oak)" />
        {[0, 1, 2, 3].map((row) => (
          <g key={row} transform={`translate(10 ${12 + row * 52})`}>
            {Array.from({ length: 9 }, (_, i) => (
              <rect key={i} x={i * 10.4} y={(i * 7 + row * 3) % 9} width="9" height={40 - ((i * 7 + row * 3) % 9)} rx="1" fill={colours[(i + row * 2) % colours.length]} />
            ))}
            <rect x="-4" y="40" width="100" height="5" fill="var(--oak-light)" />
          </g>
        ))}
      </g>
      {desk(132, 110, 122, 126)}
      {monitor(142, 104, 66, 46, on, 4)}
      <g transform="translate(222 98)">
        <path d="M0 30 L6 0 L18 0 L24 30Z" fill="var(--brass)" />
        <rect x="10" y="30" width="4" height="22" fill="var(--metal)" />
        <ellipse cx="12" cy="40" rx="30" ry="12" className="art-lamp" />
      </g>
      <g transform="translate(212 142)">
        <rect width="26" height="6" rx="1" fill="var(--lavender)" />
        <rect x="2" y="-6" width="22" height="6" rx="1" fill="var(--dusty)" />
      </g>
    </svg>
  );
};

/** Qwen: a miniature server room: two racks whose lights blink only while local inference really runs, and cooling. */
const qwen: Art = ({ busy, on }) => (
  <svg viewBox="0 0 250 240" className="office-art" data-busy={busy ? "" : undefined}>
    {shadow(125, 234, 118)}
    {[10, 82].map((x) => (
      <g key={x} transform={`translate(${x} 18)`}>
        <rect width="66" height="212" rx="5" fill="var(--rack)" />
        <rect x="4" y="4" width="58" height="204" rx="3" fill="var(--rack-inner)" />
        {Array.from({ length: 9 }, (_, i) => (
          <g key={i} transform={`translate(8 ${10 + i * 22})`}>
            <rect width="50" height="16" rx="2" fill="var(--rack-unit)" />
            <circle cx="8" cy="8" r="2.6" className="art-led" style={{ animationDelay: `${(i * 0.17) % 0.9}s` }} />
            <circle cx="16" cy="8" r="2.6" className="art-led art-led-b" style={{ animationDelay: `${(i * 0.29) % 0.9}s` }} />
            <rect x="26" y="6" width="18" height="3" rx="1" fill="var(--metal)" />
          </g>
        ))}
      </g>
    ))}
    <g transform="translate(160 130)">
      <rect width="80" height="100" rx="6" fill="var(--cooler)" />
      <circle cx="40" cy="44" r="28" fill="var(--rack-inner)" />
      <g className="art-fan" data-busy={busy ? "" : undefined} style={{ transformOrigin: "40px 44px" }}>
        {[0, 72, 144, 216, 288].map((a) => <path key={a} d="M40 44 Q52 26 44 18 Q36 30 40 44Z" fill="var(--dusty)" transform={`rotate(${a} 40 44)`} />)}
      </g>
      <circle cx="40" cy="44" r="5" fill="var(--metal)" />
      <rect x="12" y="82" width="56" height="8" rx="2" fill="var(--rack-inner)" />
    </g>
    <g transform="translate(164 70)" className="art-monitor" data-on={on || busy ? "" : undefined}>
      <rect width="72" height="50" rx="5" fill="var(--bezel)" />
      <rect x="4" y="4" width="64" height="42" rx="3" className="art-screen" />
      <path d="M9 36 L20 30 L30 33 L40 20 L50 26 L62 14" fill="none" className="art-graph" strokeWidth="2" />
      <rect x="32" y="50" width="8" height="10" fill="var(--metal)" />
    </g>
  </svg>
);

/** Meta: a creative studio: an angled drawing table, an easel with a bright canvas, paint pots and prototypes. */
const meta: Art = () => (
  <svg viewBox="0 0 270 200" className="office-art">
    {shadow(135, 194, 126)}
    <g transform="translate(168 10)">
      <path d="M10 180 L40 0 M70 180 L40 0 M40 0 L40 186" stroke="var(--oak-dark)" strokeWidth="6" strokeLinecap="round" />
      <rect x="2" y="24" width="76" height="62" rx="2" fill="var(--ivory)" stroke="var(--oak-dark)" strokeWidth="3" />
      <circle cx="26" cy="48" r="14" fill="var(--terracotta)" opacity="0.85" />
      <rect x="36" y="38" width="30" height="24" fill="var(--dusty)" opacity="0.85" transform="rotate(12 51 50)" />
      <path d="M10 76 Q40 56 72 74" stroke="var(--sage-dark)" strokeWidth="5" fill="none" />
      <rect x="0" y="86" width="80" height="6" rx="2" fill="var(--oak)" />
    </g>
    <g transform="translate(8 74)">
      <path d="M0 22 L150 0 L156 18 L6 42Z" fill="var(--paper)" stroke="var(--line)" />
      <path d="M20 36 L60 30 M24 28 l40 -6" stroke="var(--lavender)" strokeWidth="2" />
      <rect x="10" y="40" width="140" height="10" rx="3" fill="var(--oak-light)" />
      <path d="M22 50 L14 116 M138 50 L146 116" stroke="var(--oak-dark)" strokeWidth="6" strokeLinecap="round" />
      <path d="M18 96 H142" stroke="var(--oak-dark)" strokeWidth="4" />
    </g>
    {[["var(--terracotta)", 30], ["var(--lavender)", 52], ["var(--sage)", 74], ["var(--dusty)", 96]].map(([c, x]) => (
      <g key={x as number} transform={`translate(${x as number} 176)`}>
        <rect width="16" height="16" rx="3" fill={c as string} />
        <rect x="-1" y="-3" width="18" height="5" rx="2" fill="var(--metal)" />
      </g>
    ))}
    <g transform="translate(120 160)">
      <rect width="22" height="22" rx="3" fill="var(--lavender)" />
      <rect x="10" y="-14" width="16" height="16" rx="3" fill="var(--terracotta-soft)" transform="rotate(14 18 -6)" />
      <circle cx="34" cy="14" r="9" fill="var(--sage)" />
    </g>
  </svg>
);

/** Grok: a compact intelligence station: three small fast screens, a star chart and a little rocket. */
const grok: Art = ({ on }) => (
  <svg viewBox="0 0 230 190" className="office-art">
    {shadow(115, 184, 108)}
    <g transform="translate(130 0)">
      <rect width="84" height="60" rx="3" fill="var(--night)" />
      {[[12, 14], [30, 30], [52, 12], [66, 40], [20, 46], [44, 50], [72, 22]].map(([x, y], i) => <circle key={i} cx={x} cy={y} r={i % 3 === 0 ? 1.8 : 1.1} fill="var(--ivory)" />)}
      <path d="M12 14 L30 30 L52 12 L72 22" stroke="var(--dusty)" strokeWidth="0.8" fill="none" opacity="0.8" />
    </g>
    {desk(170, 100, 8, 88)}
    {[0, 1, 2].map((i) => (
      <g key={i}>{monitor(16 + i * 52, 54 + (i === 1 ? -6 : 0), 46, 36, on, 3)}</g>
    ))}
    <g transform="translate(190 104)">
      <path d="M10 0 Q20 14 18 40 H2 Q0 14 10 0Z" fill="var(--ivory)" stroke="var(--line)" />
      <circle cx="10" cy="18" r="4" fill="var(--dusty)" />
      <path d="M2 34 L-6 46 H4Z M18 34 L26 46 H16Z" fill="var(--terracotta)" />
      <rect x="-8" y="46" width="36" height="6" rx="2" fill="var(--oak-dark)" />
    </g>
  </svg>
);

/** The shared collaboration table: round oak with four chairs. */
const collab: Art = ({ on }) => (
  <svg viewBox="0 0 320 150" className="office-art" data-on={on ? "" : undefined}>
    {shadow(160, 136, 150, 18)}
    {[40, 112, 208, 280].map((x, i) => (
      <g key={x} transform={`translate(${x - 18} ${i === 1 || i === 2 ? 30 : 40})`}>
        <rect width="36" height="30" rx="8" fill={i % 2 ? "var(--sage)" : "var(--dusty)"} />
      </g>
    ))}
    <ellipse cx="160" cy="84" rx="138" ry="36" fill="var(--oak)" />
    <ellipse cx="160" cy="76" rx="138" ry="36" fill="var(--oak-light)" />
    <ellipse cx="160" cy="76" rx="138" ry="36" className="art-table-glow" />
    <rect x="148" y="104" width="24" height="34" fill="var(--oak-dark)" />
    <rect x="120" y="66" width="34" height="22" rx="2" fill="var(--paper)" transform="rotate(-6 137 77)" />
    <rect x="172" y="64" width="40" height="24" rx="2" fill="var(--ivory)" stroke="var(--line)" transform="rotate(5 192 76)" />
    {mug(222, 60, "var(--terracotta-soft)")}
  </svg>
);

/** The approvals station: a counter with a bell and an in-tray; a badge shows the real number of pending approvals. */
const approvals: Art = ({ count }) => (
  <svg viewBox="0 0 190 160" className="office-art">
    {shadow(95, 154, 86)}
    <rect x="12" y="62" width="166" height="92" rx="6" fill="var(--forest)" />
    <rect x="4" y="50" width="182" height="16" rx="5" fill="var(--oak-light)" />
    <rect x="22" y="80" width="146" height="5" rx="2" fill="#fff" opacity="0.12" />
    <g transform="translate(40 28)">
      <path d="M0 22 Q16 -8 32 22Z" fill="var(--brass)" />
      <rect x="-4" y="21" width="40" height="5" rx="2" fill="var(--brass-dark)" />
      <circle cx="16" cy="2" r="3" fill="var(--brass-dark)" />
    </g>
    <g transform="translate(104 30)">
      <path d="M0 6 H54 L48 22 H6Z" fill="var(--oak)" />
      <rect x="8" y="0" width="38" height="8" fill="var(--paper)" transform="rotate(-3 27 4)" />
      <rect x="10" y="-4" width="36" height="8" fill="var(--ivory)" transform="rotate(4 28 0)" />
    </g>
    <text x="95" y="120" textAnchor="middle" className="art-sign">APPROVALS</text>
    {count ? (
      <g transform="translate(160 22)">
        <circle r="16" fill="var(--terracotta)" />
        <text y="5" textAnchor="middle" className="art-badge">{count > 9 ? "9+" : count}</text>
      </g>
    ) : null}
  </svg>
);

/** The lounge: a wide rug, a long sofa (its seats are where resting characters sit), a floor lamp and a plant. */
const lounge: Art = ({ night }) => (
  <svg viewBox="0 0 420 150" className="office-art">
    <ellipse cx="210" cy="132" rx="205" ry="17" fill="var(--rug)" />
    <ellipse cx="210" cy="132" rx="178" ry="12" fill="none" stroke="var(--rug-edge)" strokeWidth="3" strokeDasharray="6 6" />
    <g transform="translate(95 28)">
      <rect x="0" y="0" width="230" height="60" rx="18" fill="var(--sofa)" />
      <rect x="-12" y="30" width="34" height="66" rx="12" fill="var(--sofa-dark)" />
      <rect x="208" y="30" width="34" height="66" rx="12" fill="var(--sofa-dark)" />
      <rect x="14" y="50" width="202" height="40" rx="10" fill="var(--sofa-light)" />
      <rect x="40" y="16" width="44" height="34" rx="9" fill="var(--terracotta-soft)" transform="rotate(-8 62 33)" />
      <rect x="150" y="18" width="42" height="32" rx="9" fill="var(--lavender)" transform="rotate(7 171 34)" />
      <rect x="20" y="90" width="8" height="12" fill="var(--oak-dark)" />
      <rect x="202" y="90" width="8" height="12" fill="var(--oak-dark)" />
    </g>
    <g transform="translate(386 0)">
      <rect x="-2" y="20" width="4" height="118" fill="var(--metal)" />
      <path d="M-18 26 L-10 0 H10 L18 26Z" fill="var(--paper)" />
      <ellipse cx="0" cy="30" rx="40" ry="14" className="art-lamp" data-night={night ? "" : undefined} />
      <ellipse cx="0" cy="138" rx="14" ry="3" fill="var(--metal)" />
    </g>
    {plant(34, 122, 0.95)}
  </svg>
);

/** Sys: a security desk with a wall of three camera monitors and a small status rack. */
const sys: Art = ({ on }) => (
  <svg viewBox="0 0 230 200" className="office-art">
    {shadow(115, 194, 106)}
    <rect x="30" y="4" width="170" height="8" rx="3" fill="var(--metal)" />
    {[0, 1, 2].map((i) => (
      <g key={i} transform={`translate(${34 + i * 56} 14)`}>
        <rect width="50" height="38" rx="4" fill="var(--bezel)" />
        <rect x="4" y="4" width="42" height="30" rx="2" className="art-screen" data-on={on ? "" : undefined} />
        <circle cx="42" cy="8" r="2" fill="var(--terracotta)" opacity="0.8" />
      </g>
    ))}
    <rect x="113" y="52" width="4" height="22" fill="var(--metal)" />
    {desk(210, 120, 10, 76)}
    <g transform="translate(26 70)">
      <rect width="30" height="34" rx="3" fill="var(--bezel)" />
      {[0, 1, 2, 3].map((i) => <rect key={i} x="5" y={5 + i * 7} width="20" height="4" rx="1.5" fill={i === 0 && on ? "var(--sage)" : "var(--metal)"} />)}
    </g>
    <path d="M182 82 L196 86 L196 98 Q189 106 182 108 Q175 106 168 98 L168 86Z" fill="var(--brass)" />
    {mug(70, 98, "var(--sage)")}
  </svg>
);

/** The built-in pieces, keyed by the same id an override in /office/art.json uses. Widths live in office-layout.ts. */
export const officeArt: Record<PieceId, Art> = { ozo, claude, chatgpt, gemini, qwen, meta, grok, sys, collab, approvals, lounge };

/** The room itself: walls, windows, skirting, an oak floor, a clock that tells the real time, and decorations. */
export function RoomShell({ night, time }: { night: boolean; time: Date | null }) {
  const h = time ? (time.getHours() % 12) * 30 + time.getMinutes() * 0.5 : 0;
  const m = time ? time.getMinutes() * 6 : 0;
  return (
    <svg viewBox="0 0 1600 1000" preserveAspectRatio="none" className="office-shell" aria-hidden="true">
      <defs>
        <pattern id="mc-planks" width="160" height="56" patternUnits="userSpaceOnUse">
          <rect width="160" height="56" fill="var(--floor)" />
          <rect y="0" width="160" height="2" fill="var(--floor-line)" />
          <rect x="70" y="0" width="2" height="28" fill="var(--floor-line)" />
          <rect x="0" y="28" width="160" height="2" fill="var(--floor-line)" />
          <rect x="130" y="28" width="2" height="28" fill="var(--floor-line)" />
          <rect x="10" y="8" width="40" height="1.5" fill="var(--floor-grain)" />
          <rect x="96" y="40" width="30" height="1.5" fill="var(--floor-grain)" />
        </pattern>
        <linearGradient id="mc-sky" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={night ? "var(--sky-night-top)" : "var(--sky-top)"} />
          <stop offset="1" stopColor={night ? "var(--sky-night-bottom)" : "var(--sky-bottom)"} />
        </linearGradient>
        <radialGradient id="mc-sun" cx="0.5" cy="0" r="0.9">
          <stop offset="0" stopColor="var(--light-pool)" stopOpacity={night ? 0.06 : 0.5} />
          <stop offset="1" stopColor="var(--light-pool)" stopOpacity="0" />
        </radialGradient>
      </defs>
      <rect width="1600" height="300" fill="var(--wall)" />
      <rect y="210" width="1600" height="90" fill="var(--wainscot)" />
      {Array.from({ length: 20 }, (_, i) => <rect key={i} x={i * 80 + 38} y="218" width="4" height="76" fill="var(--wainscot-line)" />)}
      <rect y="206" width="1600" height="8" fill="var(--trim)" />
      <rect width="1600" height="700" y="300" fill="url(#mc-planks)" />
      <rect y="296" width="1600" height="10" fill="var(--skirting)" />
      <rect y="300" width="1600" height="700" fill="url(#mc-sun)" />
      {[150, 1250].map((x) => (
        <g key={x} transform={`translate(${x} 30)`}>
          <rect width="200" height="150" rx="6" fill="var(--window-frame)" />
          <rect x="10" y="10" width="180" height="130" rx="3" fill="url(#mc-sky)" />
          {night ? [[40, 30], [120, 50], [160, 26], [70, 90], [150, 104]].map(([cx, cy], i) => <circle key={i} cx={10 + cx!} cy={10 + cy!} r="1.8" fill="#fff" opacity="0.85" />) : (
            <g opacity="0.85"><ellipse cx="60" cy="56" rx="34" ry="12" fill="#fff" /><ellipse cx="140" cy="94" rx="26" ry="9" fill="#fff" /></g>
          )}
          <rect x="97" y="10" width="6" height="130" fill="var(--window-frame)" />
          <rect x="10" y="72" width="180" height="6" fill="var(--window-frame)" />
          <rect x="-8" y="146" width="216" height="10" rx="3" fill="var(--trim)" />
        </g>
      ))}
      <g transform="translate(800 40)">
        <rect x="-190" y="0" width="380" height="54" rx="27" fill="var(--sign-bg)" />
        <text x="0" y="35" textAnchor="middle" className="office-sign-text">MISSION CONTROL HQ</text>
      </g>
      <g transform="translate(800 150)">
        <circle r="36" fill="var(--ivory)" stroke="var(--oak-dark)" strokeWidth="6" />
        {Array.from({ length: 12 }, (_, i) => <rect key={i} x="-1.5" y="-30" width="3" height="6" fill="var(--line)" transform={`rotate(${i * 30})`} />)}
        <rect x="-2.5" y="-18" width="5" height="20" rx="2" fill="var(--charcoal-art)" transform={`rotate(${h})`} />
        <rect x="-1.5" y="-27" width="3" height="29" rx="1.5" fill="var(--charcoal-art)" transform={`rotate(${m})`} />
        <circle r="3.5" fill="var(--terracotta)" />
      </g>
      <g transform="translate(470 70)">
        <rect width="110" height="80" rx="4" fill="var(--oak-dark)" />
        <rect x="8" y="8" width="94" height="64" fill="var(--sage)" />
        <path d="M8 60 L40 34 L60 50 L80 30 L102 50 V72 H8Z" fill="var(--forest)" opacity="0.8" />
        <circle cx="78" cy="22" r="7" fill="var(--terracotta-soft)" />
      </g>
      <g transform="translate(1030 80)">
        <rect width="120" height="10" rx="3" fill="var(--oak)" />
        <rect x="14" y="-26" width="12" height="26" fill="var(--dusty)" />
        <rect x="28" y="-32" width="10" height="32" fill="var(--terracotta)" />
        <rect x="40" y="-22" width="14" height="22" fill="var(--lavender)" />
        <circle cx="92" cy="-14" r="13" fill="var(--leaf)" />
        <rect x="84" y="-4" width="16" height="6" fill="var(--terracotta)" />
      </g>
      {plant(60, 300, 1.4)}
      {plant(1545, 300, 1.2)}
    </svg>
  );
}

import { createElement } from "react";

// The same words remain visible for the entire reading, including muted readings.
export function Subtitle({ text, muted }: { text: string; muted: boolean }) {
  return createElement(
    "p",
    { role: "status", className: "mt-1 whitespace-pre-wrap break-words text-sm text-fg" },
    muted ? "Muted · " : "",
    text,
  );
}

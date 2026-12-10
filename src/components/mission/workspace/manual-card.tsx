import { useState } from "react";
import { Check, Copy, ExternalLink } from "lucide-react";
import { ApiError, ws } from "@/lib/mission/workspace/client";
import { manualLimits, manualNote, type ManualTarget } from "@/lib/mission/workspace/manual";
import { relayLabel, relayTools, type RelayTool } from "@/lib/mission/workspace/relay";

export type ManualView = { id: string; target: ManualTarget; label: string; url: string; prompt: string; state: "prepared" | "returned"; resultText: string | null; imageName: string | null; hasImage: boolean; createdAt: number; returnedAt: number | null };

const toBase64 = (bytes: Uint8Array) => { let s = ""; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(s); };

/**
 * A manual hand-over to Muse or ChatGPT image. Ozo prepared the prompt; the owner copies it across and brings the result
 * back (pasted text, or an image file). Nothing here contacts either service. Returned text can be sent on to a tool.
 */
export function ManualCard({ item, installed, onChanged, onStarted }: { item: ManualView; installed: string[]; onChanged: () => void; onStarted: () => void }) {
  const [text, setText] = useState("");
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [to, setTo] = useState<RelayTool | "">("");
  const [brief, setBrief] = useState<string | null>(null);
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true); setError(null);
    try { await fn(); } catch (e) { setError(e instanceof ApiError ? e.message : "That did not work."); } finally { setBusy(false); }
  };
  const image = item.target === "chatgpt_image";
  const pickImage = (file: File | undefined) => {
    if (!file) return;
    if (file.size > manualLimits.imageBytes) { setError(`That image is too big. The limit is ${manualLimits.imageBytes / 1024 / 1024} MB.`); return; }
    void run(async () => { const data = toBase64(new Uint8Array(await file.arrayBuffer())); await ws("POST", `manual/${item.id}/image`, { name: file.name, data }); onChanged(); });
  };
  const forward = (preview: boolean) => run(async () => {
    const r = await ws<{ brief?: string; context?: string | null }>("POST", `manual/${item.id}/forward`, { to, note: "", preview });
    if (preview) setBrief(`${r.brief ?? ""}${r.context ? `

${r.context}` : ""}`); else { setBrief(null); setTo(""); onStarted(); }
  });
  const others = relayTools.filter((t) => installed.includes(t));
  const when = item.returnedAt ? new Date(item.returnedAt).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" }) : null;
  return (
    <li className="rounded-xl border border-border bg-surface-2 px-4 py-3 text-sm" aria-label={`${item.label} hand-over`}>
      <h3 className="font-medium">{item.label}</h3>
      <p className="mt-0.5 text-xs text-muted">{item.state === "prepared" ? `Ozo prepared this prompt. Copy it into ${image ? "ChatGPT" : "Muse"} yourself, then bring the ${image ? "image" : "reply"} back here.` : `Brought back by you${when ? ` on ${when}` : ""}.`} {manualNote}</p>
      <pre className="mt-2 max-h-48 overflow-y-auto rounded-lg border border-border bg-surface px-2 py-1.5 font-sans text-xs whitespace-pre-wrap">{item.prompt}</pre>
      <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
        <button type="button" onClick={() => void navigator.clipboard.writeText(item.prompt).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); })} className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-accent-fill px-3 text-accent-fg">{copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}{copied ? "Copied" : "Copy prompt"}</button>
        <a href={item.url} target="_blank" rel="noopener noreferrer" className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border bg-surface px-3"><ExternalLink className="size-3.5" />Open {image ? "ChatGPT" : "Muse"}</a>
      </div>
      {item.state === "prepared" && !image && (
        <div className="mt-3 flex flex-col gap-2">
          <label className="sr-only" htmlFor={`manual-${item.id}`}>Paste the reply from Muse</label>
          <textarea id={`manual-${item.id}`} value={text} onChange={(e) => setText(e.target.value)} rows={4} maxLength={manualLimits.text} placeholder="Paste Muse's reply here" className="w-full resize-y rounded-lg border border-border bg-surface px-2 py-1.5 text-sm" />
          <button type="button" disabled={busy || !text.trim()} onClick={() => void run(async () => { await ws("POST", `manual/${item.id}/text`, { text }); setText(""); onChanged(); })} className="self-start rounded-lg border border-border px-3 py-1.5 text-xs hover:bg-surface disabled:opacity-40">Add the reply to this conversation</button>
        </div>
      )}
      {item.state === "prepared" && image && (
        <div className="mt-3 text-xs">
          <label className="block text-muted" htmlFor={`manual-file-${item.id}`}>Upload the image (PNG, JPEG or WebP, up to {manualLimits.imageBytes / 1024 / 1024} MB)</label>
          <input id={`manual-file-${item.id}`} type="file" accept="image/png,image/jpeg,image/webp" disabled={busy} onChange={(e) => pickImage(e.target.files?.[0])} className="mt-1" />
        </div>
      )}
      {item.state === "returned" && item.hasImage && <img src={`/api/v1/workspace/manual/${item.id}/image`} alt={item.imageName ?? "Returned image"} className="mt-3 max-h-80 rounded-lg border border-border" />}
      {item.state === "returned" && item.resultText && others.length > 0 && (
        <div className="mt-3 flex flex-col gap-2 text-xs">
          <label className="flex flex-wrap items-center gap-2">Send this reply to
            <select value={to} onChange={(e) => { setTo(e.target.value as RelayTool | ""); setBrief(null); }} className="h-7 rounded-full border border-border bg-surface px-2">
              <option value="">Choose a tool</option>
              {others.map((t) => <option key={t} value={t}>{relayLabel[t]}</option>)}
            </select>
            <span className="text-subtle">read-only access</span>
          </label>
          {to && brief === null && <button type="button" disabled={busy} onClick={() => void forward(true)} className="self-start rounded-lg border border-border px-3 py-1 hover:bg-surface">Show exactly what will be sent</button>}
          {to && brief !== null && (
            <>
              <pre className="max-h-64 overflow-y-auto rounded-lg border border-border bg-surface px-2 py-1.5 font-sans whitespace-pre-wrap">{brief}</pre>
              <button type="button" disabled={busy} onClick={() => void forward(false)} className="inline-flex h-8 items-center self-start rounded-lg bg-accent-fill px-3 text-accent-fg">Send</button>
            </>
          )}
        </div>
      )}
      {error && <p role="alert" className="mt-2 text-xs text-bad">{error}</p>}
    </li>
  );
}

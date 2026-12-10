import { useEffect, useState } from "react";
import { ApiError, ws } from "@/lib/mission/workspace/client";
import { batches, parseExport, type ImportSource } from "@/lib/mission/workspace/imports";

type Summary = { source: ImportSource; conversations: number; messages: number; lastImport: number | null };
type Hit = { id: string; source: ImportSource; title: string; createdAt: number | null; snippet: string };
const sourceName: Record<ImportSource, string> = { claude: "Claude", chatgpt: "ChatGPT" };

/**
 * Importing the owner's own Claude and ChatGPT exports. The file is read in this browser and sent to this server in
 * batches. Imported conversations are searchable here and offered to local models through Recall, never to a provider.
 */
export function ImportSection() {
  const [summary, setSummary] = useState<Summary[]>([]);
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<Hit[] | null>(null);
  const [open, setOpen] = useState<{ title: string; transcript: string } | null>(null);
  const load = () => ws<{ summary: Summary[] }>("GET", "imports").then((r) => setSummary(r.summary)).catch(() => setSummary([]));
  useEffect(() => { void load(); }, []);

  const importFile = async (file: File) => {
    setBusy(true);
    setStatus(`Reading ${file.name}…`);
    try {
      const { source, conversations, skipped } = parseExport(JSON.parse(await file.text()));
      const parts = batches(conversations);
      let added = 0;
      let updated = 0;
      for (const [i, part] of parts.entries()) {
        setStatus(`Importing from ${sourceName[source]}: batch ${i + 1} of ${parts.length}…`);
        const r = await ws<{ added: number; updated: number }>("POST", "imports", { source, conversations: part });
        added += r.added;
        updated += r.updated;
      }
      setStatus(`${sourceName[source]}: ${added} conversations added, ${updated} updated${skipped ? `, ${skipped} empty ones skipped` : ""}. Key-shaped text was removed.`);
      await load();
    } catch (e) {
      setStatus(e instanceof SyntaxError ? "That file is not valid JSON. Unzip the export and choose conversations.json." : e instanceof ApiError ? e.message : e instanceof Error ? e.message : "The import failed.");
    } finally {
      setBusy(false);
    }
  };
  const search = async () => {
    if (!q.trim()) { setHits(null); return; }
    const r = await ws<{ hits: Hit[] }>("GET", `imports?q=${encodeURIComponent(q.trim())}`);
    setHits(r.hits);
  };
  const show = async (id: string) => {
    const r = await ws<{ conversation: { title: string; transcript: string } }>("GET", `imports/${id}`);
    setOpen(r.conversation);
  };
  const deleteSource = async (source: ImportSource) => {
    if (!window.confirm(`Delete every conversation imported from ${sourceName[source]}? Your export file is not touched; you can import it again.`)) return;
    const r = await ws<{ removed: number }>("DELETE", `imports?source=${source}`);
    setStatus(`Deleted ${r.removed} imported conversations.`);
    setHits(null);
    await load();
  };

  return (
    <section aria-labelledby="imports-h" className="mt-10">
      <h2 id="imports-h" className="text-lg font-medium">Imported conversations</h2>
      <p className="mt-1 text-sm text-muted">Bring in your history from Claude (Settings, Privacy, Export data) or ChatGPT (Settings, Data controls, Export data). Unzip the export and choose its <code>conversations.json</code>. It is read in this browser and stored on your own server.</p>
      <p className="mt-1 text-sm text-muted">Imported conversations are only ever offered to <strong>local models</strong> through Recall. They are never sent to Claude, ChatGPT or any other provider.</p>
      <label className="mt-4 inline-flex h-10 cursor-pointer items-center rounded-lg border border-border px-4 text-sm hover:bg-surface-2">
        <input type="file" accept=".json,application/json" className="sr-only" disabled={busy} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void importFile(f); }} />
        {busy ? "Importing…" : "Choose conversations.json"}
      </label>
      {status && <p className="mt-2 text-sm" aria-live="polite">{status}</p>}
      {summary.length > 0 && (
        <ul className="mt-4 flex flex-col gap-2">
          {summary.map((s) => (
            <li key={s.source} className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-surface p-3 text-sm">
              <span className="font-medium">{sourceName[s.source]}</span>
              <span className="text-muted">{s.conversations.toLocaleString("en-GB")} conversations, {s.messages.toLocaleString("en-GB")} messages{s.lastImport ? `, last imported ${new Date(s.lastImport).toLocaleDateString("en-GB")}` : ""}</span>
              <button type="button" onClick={() => void deleteSource(s.source)} className="ml-auto h-8 rounded-md px-2 text-xs hover:bg-surface-2 hover:text-bad">Delete all from {sourceName[s.source]}</button>
            </li>
          ))}
        </ul>
      )}
      {summary.length > 0 && (
        <form onSubmit={(e) => { e.preventDefault(); void search(); }} className="mt-4 flex gap-2">
          <label className="sr-only" htmlFor="imp-q">Search imported conversations</label>
          <input id="imp-q" value={q} onChange={(e) => setQ(e.target.value)} maxLength={200} placeholder="Search imported conversations" className="h-10 flex-1 rounded-lg border border-border bg-surface px-3 text-sm" />
          <button type="submit" className="h-10 rounded-lg border border-border px-4 text-sm hover:bg-surface-2">Search</button>
        </form>
      )}
      {hits && (
        <ul className="mt-3 flex flex-col gap-2">
          {hits.length === 0 && <li className="text-sm text-muted">Nothing matched.</li>}
          {hits.map((h) => (
            <li key={h.id}>
              <button type="button" onClick={() => void show(h.id)} className="w-full rounded-xl border border-border bg-surface p-3 text-left text-sm hover:bg-surface-2">
                <span className="font-medium">{h.title}</span>
                <span className="text-xs text-subtle"> · {sourceName[h.source]}{h.createdAt ? ` · ${new Date(h.createdAt).toLocaleDateString("en-GB")}` : ""}</span>
                <span className="mt-1 block text-xs text-muted">{h.snippet}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {open && (
        <div className="mt-4 rounded-xl border border-border bg-surface p-3">
          <div className="mb-2 flex items-center gap-2">
            <h3 className="text-sm font-medium">{open.title}</h3>
            <button type="button" onClick={() => setOpen(null)} className="ml-auto text-xs underline">Close</button>
          </div>
          <pre className="max-h-96 overflow-auto whitespace-pre-wrap text-xs">{open.transcript}</pre>
        </div>
      )}
    </section>
  );
}

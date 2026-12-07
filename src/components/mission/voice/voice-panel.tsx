import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Panel } from "@/components/mission/bits";
import { characterIds, type CharacterId } from "@/lib/mission/characters/manifest";
import { voiceApi, type VoiceSettings, type VoiceState } from "./voice-api";

const label = (id: CharacterId) => id.charAt(0).toUpperCase() + id.slice(1);

/** Settings for voices: global mute, master volume, and each character's voice, speed, volume and mute. */
export function VoiceSettingsPanel() {
  const [state, setState] = useState<VoiceState | null>(null);
  const [draft, setDraft] = useState<VoiceSettings | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  useEffect(() => { void voiceApi.state().then((s) => { setState(s); setDraft(s.settings); }).catch(() => setMessage("Voice settings are not available for this session.")); }, []);
  if (!state || !draft) return <Panel title="Voices"><p className="text-sm text-muted" role="status">{message ?? "Loading voice settings."}</p></Panel>;
  const kiosk = state.surface === "kiosk";
  const set = (patch: Partial<VoiceSettings>) => setDraft({ ...draft, ...patch });
  const setChar = (id: CharacterId, patch: Partial<VoiceSettings["characters"][CharacterId]>) => setDraft({ ...draft, characters: { ...draft.characters, [id]: { ...draft.characters[id], ...patch } } });
  const save = async () => {
    try { setDraft((await voiceApi.save(draft)).settings); setMessage("Saved."); } catch { setMessage("Could not save. Check the values."); }
  };
  return (
    <Panel title="Voices" extra={<span className="text-xs text-muted">{state.engine ? state.engine.label : "No voice engine running: subtitles only"}</span>}>
      <p className="mb-3 text-sm text-muted">{state.note} Casting is provisional until you have listened to the samples.</p>
      <div className="grid gap-3">
        <div className="flex items-center justify-between gap-3 text-sm"><Label>Mute all voices</Label><Switch checked={draft.globalMute} onCheckedChange={(v) => set({ globalMute: v })} aria-label="Mute all voices" /></div>
        <label className="grid gap-1 text-sm"><Label>Overall volume ({Math.round(draft.master * 100)}%)</Label>
          <input type="range" min={0} max={1} step={0.05} value={draft.master} onChange={(e) => set({ master: Number(e.target.value) })} />
        </label>
        <div className="flex items-center justify-between gap-3 text-sm"><Label>Speak replies from the character I am talking to</Label><Switch checked={draft.speakReplies} onCheckedChange={(v) => set({ speakReplies: v })} aria-label="Speak conversation replies" /></div>
        <label className="grid gap-1 text-sm"><Label>Longest spoken reply ({draft.replyMaxChars} characters; the full reply stays on screen)</Label>
          <input type="range" min={40} max={600} step={20} value={draft.replyMaxChars} disabled={!draft.speakReplies} onChange={(e) => set({ replyMaxChars: Number(e.target.value) })} />
        </label>
        <p className="text-xs text-muted">Off by default. Replies are never spoken on the tablet kiosk or shown there as subtitles, and are never kept after they are spoken.</p>
        <div className="grid gap-3 md:grid-cols-2">
          {characterIds.map((id) => {
            const c = draft.characters[id];
            return (
              <fieldset key={id} className="grid gap-2 rounded-2xl border border-border p-3 text-sm">
                <legend className="px-1 font-medium">{label(id)} <span className="text-xs font-normal text-muted">{state.casting[id].note}</span></legend>
                <label className="grid gap-1"><Label>Voice name</Label><Input value={c.voice} maxLength={40} onChange={(e) => setChar(id, { voice: e.target.value })} /></label>
                <label className="grid gap-1"><Label>Speed ({c.speed.toFixed(2)})</Label><input type="range" min={0.7} max={1.3} step={0.05} value={c.speed} onChange={(e) => setChar(id, { speed: Number(e.target.value) })} /></label>
                <label className="grid gap-1"><Label>Volume ({Math.round(c.volume * 100)}%)</Label><input type="range" min={0} max={1} step={0.05} value={c.volume} onChange={(e) => setChar(id, { volume: Number(e.target.value) })} /></label>
                <div className="flex items-center justify-between"><Label>Mute {label(id)}</Label><Switch checked={c.mute} onCheckedChange={(v) => setChar(id, { mute: v })} aria-label={`Mute ${label(id)}`} /></div>
              </fieldset>
            );
          })}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button onClick={() => void save()} disabled={kiosk}>Save voice settings</Button>
          <Button variant="secondary" disabled={kiosk || !state.engine} onClick={() => void voiceApi.speak("ozo", "reply", { text: "This is a test of my voice." }).then(() => setMessage("Test line sent.")).catch(() => setMessage("The test line was not accepted."))}>Hear Ozo</Button>
          {message && <span role="status" className="text-sm text-muted">{message}</span>}
        </div>
      </div>
    </Panel>
  );
}

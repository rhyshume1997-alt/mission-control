using System;
using System.Collections.Generic;

namespace MissionControlCompanion.Core
{
    /// <summary>
    /// A clip: a left-to-right frame strip, or (v0.3 atlases) explicit cells in an atlas image. Sheet is relative to the
    /// companion's art folder (v0.1/..., v0.2/... or v0.3/...).
    /// </summary>
    public sealed class AnimSpec
    {
        public string Sheet;
        /// <summary>Atlas cells, one per frame; null for an evenly cut strip.</summary>
        public RectI[] Cells;
        public int Frames;
        public int[] DurationMs;
        public bool Loop;
        public string Quality;
    }

    public sealed class CharacterArt
    {
        public string Id, Name, Role, Colour;
        public double Scale = 1;
        public string Still;
        public AnimSpec Idle;
        /// <summary>Real walk frames facing screen right and left. Null when the art has none: no faked walk.</summary>
        public AnimSpec WalkRight, WalkLeft;
        /// <summary>True when the left walk is the right walk mirrored by the companion (Sys); the pack mirrors its own.</summary>
        public bool MirrorLeft;
        /// <summary>Standing pose on arrival, facing right and left (single frames). Null: use the idle.</summary>
        public AnimSpec StandRight, StandLeft;
        public string ArtNote;
        /// <summary>Where the art came from: "v0.1", "v0.2 pack" or "v0.3 atlas".</summary>
        public string Source = "v0.1";
        public bool HasWalk { get { return WalkRight != null && (WalkLeft != null || MirrorLeft); } }
    }

    /// <summary>
    /// Reads the two committed art sources: the character pack v0.1 manifest (names, roles, colours, scales, and Sys's
    /// provisional frames) and the owner's animation handover v0.2 manifest (directional clips for Ozo and Claude, idle
    /// clips for the rest). v0.2 clips win where present; Sys stays on v0.1 as the handover asks.
    /// </summary>
    public static class ManifestReader
    {
        public const string NotAnimatedNote = "Not yet animated: it stands in place (its idle loop) until its walk clips arrive. It never pretends to walk.";

        public static Dictionary<string, CharacterArt> Parse(string v01Text, string v02Text) { return Parse(v01Text, v02Text, null); }

        /// <param name="readV03Atlas">Returns a character's v0.3 atlas.json text, or null when it has none yet (the registry).</param>
        public static Dictionary<string, CharacterArt> Parse(string v01Text, string v02Text, Func<string, string> readV03Atlas)
        {
            var root = Json.Obj(Json.Parse(v01Text, 1024 * 1024));
            var chars = Json.Obj(Json.Get(root, "characters"));
            if (chars == null) throw new FormatException("v0.1 manifest.json has no characters.");
            var result = new Dictionary<string, CharacterArt>();
            foreach (var kv in chars)
            {
                if (!Cast.IsKnown(kv.Key)) continue;
                var c = Json.Obj(kv.Value);
                if (c == null) continue;
                var art = new CharacterArt();
                art.Id = kv.Key;
                art.Name = Json.Str(c, "name") ?? kv.Key;
                art.Role = Json.Str(c, "role") ?? "";
                art.Colour = Json.Str(c, "colour") ?? "#888888";
                art.Scale = Math.Max(0.5, Math.Min(1.5, Json.Num(c, "scale", 1)));
                var still = Json.Str(c, "still");
                art.Still = still == null ? null : "v0.1/" + still;
                art.Idle = V01Anim(Json.Obj(Json.Get(c, "idle")));
                // v0.1's provisional walk sheets (Sys) are not used: until rigged clips arrive the character stands.
                if (art.Still == null || art.Idle == null) throw new FormatException("Character " + kv.Key + " has no still or idle.");
                result[kv.Key] = art;
            }

            if (v02Text != null)
            {
                var pack = Json.Obj(Json.Get(Json.Obj(Json.Parse(v02Text, 4 * 1024 * 1024)), "characters"));
                if (pack == null) throw new FormatException("v0.2 manifest.json has no characters.");
                foreach (var kv in pack)
                {
                    CharacterArt art;
                    if (!result.TryGetValue(kv.Key, out art)) continue;
                    var c = Json.Obj(kv.Value);
                    var clips = Json.Obj(Json.Get(c, "clips"));
                    if (clips == null || clips.Count == 0) continue;
                    var still = Json.Str(c, "still");
                    if (still != null) art.Still = "v0.2/" + still;
                    var idle = V02Anim(Json.Obj(Json.Get(clips, "idle_front")));
                    if (idle != null) { art.Idle = idle; art.Source = "v0.2 pack"; }
                    var se = V02Anim(Json.Obj(Json.Get(clips, "walk_SE")));
                    var sw = V02Anim(Json.Obj(Json.Get(clips, "walk_SW")));
                    if (se != null && sw != null && se.Frames >= 2 && sw.Frames >= 2)
                    {
                        art.WalkRight = se; art.WalkLeft = sw; art.MirrorLeft = false;
                        art.StandRight = V02Anim(Json.Obj(Json.Get(clips, "stand_SE")));
                        art.StandLeft = V02Anim(Json.Obj(Json.Get(clips, "stand_SW")));
                        art.ArtNote = "Art: provisional directional walk and stand (animation pack v0.2; walking left is the pack's mirrored clip).";
                    }
                }
            }

            if (readV03Atlas != null)
                foreach (var art in result.Values)
                {
                    string text = readV03Atlas(art.Id);
                    if (text == null) continue;
                    ApplyAtlas(art, text);
                }

            foreach (var art in result.Values)
                if (art.ArtNote == null || !art.HasWalk)
                    art.ArtNote = NotAnimatedNote + (art.Idle.Frames > 1 ? "" : " (A single still for now.)");
            return result;
        }

        /// <summary>Default frame times when a v0.3 atlas does not give its own.</summary>
        static int DefaultMs(string clip) { return clip.StartsWith("walk", StringComparison.Ordinal) ? 110 : clip.StartsWith("stand", StringComparison.Ordinal) ? 1000 : 200; }

        /// <summary>
        /// A v0.3 rigged atlas in the office's format (public/characters/v0.3/&lt;id&gt;/atlas.json): "frames" with cell
        /// rectangles, "animations" listing frame ids per clip, "meta.image" and "meta.size". Optional "durationsMs" (per clip,
        /// a number or a list). Uses idle_front, walk_SE/walk_SW and stand_SE/stand_SW; a malformed atlas is ignored whole.
        /// </summary>
        public static bool ApplyAtlas(CharacterArt art, string atlasText)
        {
            Dictionary<string, object> root;
            try { root = Json.Obj(Json.Parse(atlasText, 4 * 1024 * 1024)); }
            catch (FormatException) { return false; }
            var frames = Json.Obj(Json.Get(root, "frames"));
            var anims = Json.Obj(Json.Get(root, "animations"));
            var meta = Json.Obj(Json.Get(root, "meta"));
            var size = Json.Obj(Json.Get(meta, "size"));
            string image = Json.Str(meta, "image");
            if (frames == null || anims == null || image == null || size == null) return false;
            if (image.IndexOfAny(new[] { '/', '\\', ':' }) >= 0 || image.Contains("..") || !image.EndsWith(".png", StringComparison.OrdinalIgnoreCase)) return false;
            int w = (int)Json.Num(size, "w", 0), h = (int)Json.Num(size, "h", 0);
            if (w <= 0 || h <= 0) return false;
            var durations = Json.Obj(Json.Get(root, "durationsMs")) ?? Json.Obj(Json.Get(meta, "durationsMs"));
            Func<string, AnimSpec> clip = name =>
            {
                var ids = Json.Arr(Json.Get(anims, name));
                if (ids == null || ids.Length == 0) return null;
                var cells = new RectI[ids.Length];
                for (int i = 0; i < ids.Length; i++)
                {
                    var fid = ids[i] as string;
                    var fr = Json.Obj(Json.Get(Json.Obj(Json.Get(frames, fid ?? "")), "frame"));
                    if (fr == null) return null;
                    var r = new RectI((int)Json.Num(fr, "x", -1), (int)Json.Num(fr, "y", -1), (int)Json.Num(fr, "w", 0), (int)Json.Num(fr, "h", 0));
                    if (r.X < 0 || r.Y < 0 || r.IsEmpty || r.Right > w || r.Bottom > h) return null;
                    cells[i] = r;
                }
                var spec = new AnimSpec { Sheet = "v0.3/" + art.Id + "/" + image, Cells = cells, Frames = cells.Length, Loop = !name.StartsWith("stand", StringComparison.Ordinal), Quality = "rigged (v0.3 atlas)", DurationMs = new int[cells.Length] };
                var given = Json.Get(durations, name);
                var list = Json.Arr(given);
                double one;
                for (int i = 0; i < cells.Length; i++)
                {
                    double d = DefaultMs(name);
                    if (list != null && list.Length == cells.Length) Json.TryNumber(list[i], out d);
                    else if (Json.TryNumber(given, out one)) d = one;
                    spec.DurationMs[i] = Math.Max(16, Math.Min(5000, (int)d));
                }
                return spec;
            };
            var idle = clip("idle_front");
            var se = clip("walk_SE");
            var sw = clip("walk_SW");
            if (idle == null && (se == null || sw == null)) return false;
            if (idle != null) art.Idle = idle;
            if (se != null && sw != null && se.Frames >= 2 && sw.Frames >= 2)
            {
                art.WalkRight = se; art.WalkLeft = sw; art.MirrorLeft = false;
                art.StandRight = clip("stand_SE");
                art.StandLeft = clip("stand_SW");
                art.ArtNote = "Art: rigged walk, stand and idle clips (v0.3 atlas).";
            }
            art.Source = "v0.3 atlas";
            return true;
        }

        static AnimSpec V01Anim(Dictionary<string, object> o)
        {
            if (o == null) return null;
            var sheet = Json.Str(o, "sheet");
            return Durations(sheet == null ? null : "v0.1/" + sheet, (int)Json.Num(o, "frames", 0), Json.Arr(Json.Get(o, "durationMs")), Json.Bool(o, "loop", true), Json.Str(o, "kind"));
        }

        static AnimSpec V02Anim(Dictionary<string, object> o)
        {
            if (o == null) return null;
            var strip = Json.Str(o, "strip");
            var frames = Json.Arr(Json.Get(o, "frames"));
            return Durations(strip == null ? null : "v0.2/" + strip, frames == null ? 0 : frames.Length, Json.Arr(Json.Get(o, "durationMs")), Json.Bool(o, "loop", true), Json.Str(o, "quality"));
        }

        static AnimSpec Durations(string sheet, int frames, object[] durations, bool loop, string quality)
        {
            if (sheet == null || frames < 1 || durations == null || durations.Length != frames) return null;
            var a = new AnimSpec();
            a.Sheet = sheet;
            a.Frames = frames;
            a.Loop = loop;
            a.Quality = quality;
            a.DurationMs = new int[frames];
            for (int i = 0; i < frames; i++)
            {
                double d;
                if (!Json.TryNumber(durations[i], out d)) return null;
                a.DurationMs[i] = Math.Max(16, (int)d);
            }
            return a;
        }

        /// <summary>The frame showing at elapsed ms, using each frame's own duration (port of the office's frameAt).</summary>
        public static int FrameAt(AnimSpec a, long elapsedMs)
        {
            long total = 0;
            foreach (var d in a.DurationMs) total += d;
            if (total <= 0) return 0;
            long t = a.Loop ? ((elapsedMs % total) + total) % total : Math.Min(Math.Max(0, elapsedMs), total - 1);
            for (int i = 0; i < a.DurationMs.Length; i++)
            {
                if (t < a.DurationMs[i]) return i;
                t -= a.DurationMs[i];
            }
            return a.Frames - 1;
        }

        /// <summary>Milliseconds until the frame next changes (for timer scheduling). MaxValue when it never changes.</summary>
        public static long UntilNextFrame(AnimSpec a, long elapsedMs)
        {
            long total = 0;
            foreach (var d in a.DurationMs) total += d;
            if (total <= 0 || a.Frames <= 1) return long.MaxValue;
            if (!a.Loop && elapsedMs >= total) return long.MaxValue;
            long t = a.Loop ? ((elapsedMs % total) + total) % total : Math.Max(0, elapsedMs);
            foreach (var d in a.DurationMs)
            {
                if (t < d) return d - t;
                t -= d;
            }
            return 1;
        }
    }
}

using System;
using System.Collections.Generic;

namespace MissionControlCompanion.Core
{
    /// <summary>A left-to-right frame strip. Sheet is relative to the companion's art folder (v0.1/... or v0.2/...).</summary>
    public sealed class AnimSpec
    {
        public string Sheet;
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
        public bool HasWalk { get { return WalkRight != null && (WalkLeft != null || MirrorLeft); } }
    }

    /// <summary>
    /// Reads the two committed art sources: the character pack v0.1 manifest (names, roles, colours, scales, and Sys's
    /// provisional frames) and the owner's animation handover v0.2 manifest (directional clips for Ozo and Claude, idle
    /// clips for the rest). v0.2 clips win where present; Sys stays on v0.1 as the handover asks.
    /// </summary>
    public static class ManifestReader
    {
        public static Dictionary<string, CharacterArt> Parse(string v01Text, string v02Text)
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
                var states = Json.Obj(Json.Get(c, "states"));
                var walk = V01Anim(Json.Obj(Json.Get(states, "walk")));
                if (walk != null && walk.Frames >= 2)
                {
                    art.WalkRight = walk;
                    art.MirrorLeft = true;
                    art.ArtNote = "Art: provisional walk frames (v0.1, mirrored for walking left). Standing is one walk frame until an idle is drawn.";
                }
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
                    if (idle != null) art.Idle = idle;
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

            foreach (var art in result.Values)
                if (art.ArtNote == null)
                    art.ArtNote = art.Idle.Frames > 1
                        ? "Art: idle loop only. No walk frames yet, so this character does not walk."
                        : "Art: a single still. No walk or idle frames yet.";
            return result;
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

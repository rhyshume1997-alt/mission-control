using System;
using System.IO;
using System.Linq;
using MissionControlCompanion.Core;

namespace MissionControlCompanion.Tests
{
    /// <summary>Walking rules (policy, range maths at several DPIs and monitor layouts, edge turning) and the real art of all eight characters.</summary>
    static partial class Program
    {
        static void Test_WalkPolicy_OffUntilExplicitlyEnabled()
        {
            foreach (var cfg in new[] { CompanionConfig.Defaults(), CompanionConfig.Parse("{}"),
                CompanionConfig.Parse("{\"freeRoam\":true,\"windowEdges\":true,\"stillsMayGlide\":true}"),
                CompanionConfig.Parse("{\"walkingEnabled\":\"true\"}") })
            {
                True(!cfg.WalkingEnabled, "fresh, legacy and malformed settings keep walking off");
                True(!WalkPolicy.CanWalk(cfg.WalkingEnabled, false, false, true, true), "frames and gliding cannot opt in");
                foreach (var id in Cast.Ids)
                    True(!StateMapping.For(id, FeedState.Demo(null), cfg, true, false).MayStroll, "no default stroll for " + id);
                True(!StateMapping.For("claude", Live(0, S("claude", Presence.Available, "idle", "Ready.")), cfg, true, false).MayStroll, "no default live stroll");
            }
            var opted = CompanionConfig.Parse("{\"walkingEnabled\":true}");
            True(CompanionConfig.Parse(opted.Serialize()).WalkingEnabled, "explicit opt-in survives saving");
        }

        static void Test_WalkPolicy_NoWalkingUnlessAllowed()
        {
            True(WalkPolicy.CanWalk(true, false, false, true, false), "desktop mode with real walk frames walks");
            True(!WalkPolicy.CanWalk(true, true, false, true, false), "floating mode never walks");
            True(!WalkPolicy.CanWalk(true, false, true, true, false), "reduced motion never walks");
            True(!WalkPolicy.CanWalk(true, false, false, false, false), "no walk frames: no walking");
            True(WalkPolicy.CanWalk(true, false, false, false, true), "only the owner's glide setting lets a still move");
            True(!WalkPolicy.CanWalk(true, true, true, true, true), "floating and reduced motion beat everything");
        }

        static void Test_WalkPolicy_PausedOrHiddenMeansNoMovement()
        {
            True(!WalkPolicy.MayAdvance(true, true), "paused (Resolve, a game, full screen, locked, hidden by the owner)");
            True(!WalkPolicy.MayAdvance(false, false), "not on screen");
            True(!WalkPolicy.MayAdvance(true, false), "paused and not on screen");
            True(WalkPolicy.MayAdvance(false, true), "shown and not paused");
            // The tick loop only steps a character while MayAdvance holds, so a paused or hidden character stays put.
            var w = new Walker { Id = "claude", X = 150, TargetX = 280, Restless = 0 };
            var rng = new SeededRandom(5);
            var slot = Slot(200, 100, 300);
            double before = w.X;
            for (int i = 0; i < 500; i++)
                if (WalkPolicy.MayAdvance(true, true)) w.Step(0.1, slot, true, true, 40, rng);
            Eq(before, w.X, "no step while paused");
            for (int i = 0; i < 5; i++)
                if (WalkPolicy.MayAdvance(false, true)) w.Step(0.1, slot, true, true, 40, rng);
            True(w.X > before, "it carries on from the same place once resumed");
        }

        static void Test_WalkPolicy_RangeAtDifferentDpiAndMonitors()
        {
            // Physical pixels: one 3840 wide monitor at 200% scale, character 96 logical px = 192 physical.
            var one = WalkPolicy.Range("claude", 1000, true, 0, 3840, true, 192, true);
            Eq(96.0, one.MinX, "keeps half a character inside the left end of the floor");
            Eq(3744.0, one.MaxX, "and the right end");
            // The same character at 100% scale on a 1920 monitor.
            var small = WalkPolicy.Range("claude", 500, true, 0, 1920, true, 96, true);
            Eq(48.0, small.MinX, "100% scale left");
            Eq(1872.0, small.MaxX, "100% scale right");
            // Two monitors joined into one floor (the owner's desk): -3840 to 3840.
            var two = WalkPolicy.Range("ozo", 0, true, -3840, 3840, true, 192, true);
            Eq(-3744.0, two.MinX, "joined floor, far left");
            Eq(3744.0, two.MaxX, "joined floor, far right");
            // Without free roam the stroll stays within four character widths of home.
            var near = WalkPolicy.Range("ozo", 1000, true, 0, 3840, true, 192, false);
            Eq(232.0, near.MinX, "home minus four widths");
            Eq(1768.0, near.MaxX, "home plus four widths");
            // A window's top edge: the whole edge, no half-width margin, and always at most four widths from home.
            var edge = WalkPolicy.Range("grok", 600, true, 500, 900, false, 100, true);
            Eq(500.0, edge.MinX, "window edge left end");
            Eq(900.0, edge.MaxX, "window edge right end");
            // A window edge too narrow, or no surface at all: stays at home, never inverted.
            var narrow = WalkPolicy.Range("grok", 600, true, 700, 650, false, 100, true);
            True(narrow.MinX == 600 && narrow.MaxX == 600, "an inverted edge leaves it at home");
            var none = WalkPolicy.Range("grok", 600, false, 0, 0, true, 100, true);
            True(none.MinX == 600 && none.MaxX == 600, "no surface, no room");
            var tiny = WalkPolicy.Range("grok", 50, true, 0, 150, true, 192, true);
            True(tiny.MinX <= tiny.MaxX, "a floor narrower than the character never inverts the range");
        }

        static void Test_Motion_TurnsAtTheEdgesAndNeverLeavesTheRange()
        {
            var slot = Slot(1000, 900, 1100);
            var w = new Walker { Id = "gemini", X = 1000, TargetX = 1000, Restless = 0 };
            var rng = new SeededRandom(11);
            bool wasLeft = false, turned = false, started = false;
            for (int i = 0; i < 60000; i++)
            {
                w.Step(0.05, slot, true, true, 60, rng);
                True(w.X >= 900 - 1e-9 && w.X <= 1100 + 1e-9, "inside the range");
                if (w.Walking)
                {
                    if (started && w.FacingLeft != wasLeft) turned = true;
                    wasLeft = w.FacingLeft; started = true;
                    // Facing always matches the direction of travel.
                    True(w.FacingLeft == (w.TargetX < w.X), "faces where it is going");
                }
            }
            True(turned, "it turns round (at an edge or a new target) rather than leaving");
            // The surface shrinks under it (a window resized, a monitor removed): it is brought inside and turns left.
            var out1 = new Walker { Id = "gemini", X = 1100, TargetX = 1100, Restless = 100 };
            var shrunk = Slot(950, 900, 1000);
            out1.Step(0.1, shrunk, true, true, 60, rng);
            True(out1.TargetX <= 1000 + 1e-9, "target clamped into the new range");
            True(out1.Walking && out1.FacingLeft, "it turns and walks back");
            for (int i = 0; i < 200; i++) out1.Step(0.1, shrunk, true, true, 60, rng);
            True(out1.X <= 1000 + 1e-9, "ends inside the new range");
        }

        static void Test_RealArt_AllEightCharactersHaveIdleStandAndBothWalks()
        {
            string v01Dir = Path.Combine(repoRoot, "public", "characters", "v0.1");
            string v02Dir = Path.Combine(repoRoot, "docs", "art", "animation-handover-v0.2", "pack");
            string v03Dir = Path.Combine(repoRoot, "public", "characters", "v0.3");
            Func<string, string> read = id =>
            {
                string p = Path.Combine(v03Dir, id, "atlas.json");
                return File.Exists(p) ? File.ReadAllText(p) : null;
            };
            var arts = ManifestReader.Parse(File.ReadAllText(Path.Combine(v01Dir, "manifest.json")), File.ReadAllText(Path.Combine(v02Dir, "manifest.json")), read);
            Eq(8, arts.Count, "all eight characters");
            foreach (var id in new[] { "ozo", "claude", "chatgpt", "gemini", "grok", "qwen", "meta", "sys" })
            {
                CharacterArt a;
                True(arts.TryGetValue(id, out a), id + " is in the manifests");
                if (a == null) continue;
                True(a.HasWalk && !a.MirrorLeft, id + " has real walk_SE and walk_SW clips (no mirroring by the companion)");
                True(a.WalkRight != null && a.WalkRight.Frames >= 6 && a.WalkLeft != null && a.WalkLeft.Frames >= 6, id + " walk cycles have at least 6 frames");
                True(a.StandRight != null && a.StandLeft != null, id + " has standing poses both ways");
                True(a.Idle != null && a.Idle.Frames >= 2, id + " has an animated idle");
                if (a.WalkRight != null) True(a.WalkRight.Frames == a.WalkLeft.Frames, id + " walks the same length both ways");
                foreach (var spec in new[] { a.Idle, a.WalkRight, a.WalkLeft, a.StandRight, a.StandLeft })
                {
                    if (spec == null) continue;
                    True(spec.DurationMs.Length == spec.Frames && spec.DurationMs.All(d => d >= 16), id + " every frame has a duration");
                    string root = spec.Sheet.StartsWith("v0.3/") ? v03Dir : spec.Sheet.StartsWith("v0.2/") ? v02Dir : v01Dir;
                    string path = Path.Combine(root, spec.Sheet.Substring(5).Replace('/', Path.DirectorySeparatorChar));
                    True(File.Exists(path), id + " sheet exists: " + spec.Sheet);
                    if (!File.Exists(path) || spec.Cells == null) continue;
                    int h, w = PngWidth(path, out h);
                    True(spec.Cells.All(c => c.Right <= w && c.Bottom <= h), id + " cells lie inside " + spec.Sheet);
                    True(spec.Cells.All(c => c.W == spec.Cells[0].W && c.H == spec.Cells[0].H), id + " cells are one size in a clip");
                }
                if (a.WalkRight != null && a.WalkRight.Cells != null && a.StandRight != null && a.StandRight.Cells != null)
                    True(a.WalkRight.Cells[0].W == a.StandRight.Cells[0].W && a.WalkRight.Cells[0].H == a.StandRight.Cells[0].H, id + " walk and stand cells are the same size");
            }
            foreach (var id in new[] { "chatgpt", "gemini", "grok", "qwen", "meta", "sys" })
                True(arts[id].Source == "v0.3 atlas", id + " draws from its rigged v0.3 atlas");
        }
    }
}

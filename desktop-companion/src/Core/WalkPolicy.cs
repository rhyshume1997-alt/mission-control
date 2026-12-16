using System;

namespace MissionControlCompanion.Core
{
    /// <summary>
    /// The pure rules for whether and where a character may walk, split out of the window code so they can be tested:
    /// no walking while paused, hidden, floating, in reduced motion or without real walk frames, and the stroll range
    /// that keeps a character on its surface (a monitor's floor or the top edge of a window) at any DPI.
    /// </summary>
    public static class WalkPolicy
    {
        /// <summary>The character may be moved along its strip: not floating, motion allowed, and real walk frames (or gliding stills switched on).</summary>
        public static bool CanWalk(bool enabled, bool floating, bool reducedMotion, bool hasWalkFrames, bool stillsMayGlide)
        {
            return enabled && !floating && !reducedMotion && (hasWalkFrames || stillsMayGlide);
        }

        /// <summary>
        /// Time may pass for a character's walk only while it is on screen and the companion is not paused (Resolve,
        /// a game, full screen, locked, or hidden by the owner). Otherwise it stays exactly where it is.
        /// </summary>
        public static bool MayAdvance(bool paused, bool shownNow) { return !paused && shownNow; }

        /// <summary>
        /// The stroll span, in absolute physical pixels. surfaceX0/surfaceX1 are the ends of the floor or window edge it
        /// stands on (null surface: no walking room). On a floor the character's own half width is kept inside the ends;
        /// off the floor (a window edge) the whole edge is available. Without free roam, or on a window, the span is
        /// limited to four character widths either side of home. Never inverted: a surface too small leaves it at home.
        /// </summary>
        public static Slot Range(string id, double homeX, bool hasSurface, double surfaceX0, double surfaceX1, bool isFloor, double sizePx, bool freeRoam)
        {
            var slot = new Slot { Id = id, HomeX = homeX, MinX = homeX, MaxX = homeX };
            if (!hasSurface) return slot;
            double half = isFloor ? sizePx / 2.0 : 0;
            double min = surfaceX0 + half, max = surfaceX1 - half;
            if (!freeRoam || !isFloor) { min = Math.Max(min, homeX - 4 * sizePx); max = Math.Min(max, homeX + 4 * sizePx); }
            if (max < min) max = min = homeX;
            slot.MinX = min; slot.MaxX = max;
            return slot;
        }
    }
}

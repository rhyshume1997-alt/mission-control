using System;
using System.Collections.Generic;
using System.Linq;

namespace MissionControlCompanion.Core
{
    /// <summary>One monitor as Windows reports it, in physical pixels, with its effective DPI scale (1.0 = 96 DPI).</summary>
    public sealed class ScreenInfo
    {
        public string Id;
        public RectI Bounds;
        public RectI Work;
        public double Scale = 1.0;
        public bool Primary;
        public ScreenInfo(string id, RectI bounds, RectI work, double scale, bool primary)
        {
            Id = id; Bounds = bounds; Work = work; Scale = scale <= 0 ? 1.0 : scale; Primary = primary;
        }
    }

    /// <summary>The band along the bottom of one monitor's work area (just above the taskbar) where characters live.</summary>
    public sealed class Strip
    {
        public ScreenInfo Screen;
        public RectI Rect;
        public int SpritePx;
        public int Headroom;
        /// <summary>Width kept clear at the right of the primary strip for the mode label.</summary>
        public int LabelReserve;
        public double Scale { get { return Screen.Scale; } }
    }

    /// <summary>Where a character belongs: which strip, its home centre and how far it may stroll (strip-relative pixels).</summary>
    public sealed class Slot
    {
        public string Id;
        public int StripIndex;
        public double HomeX, MinX, MaxX;
    }

    public static class Layout
    {
        public const int BadgeHeadroomLogical = 22;
        public const int LabelReserveLogical = 230;

        public static List<Strip> Strips(IList<ScreenInfo> screens, int sizePx, string monitors)
        {
            var usable = screens.Where(s => !s.Work.IsEmpty).ToList();
            if (monitors == "primary")
            {
                var p = usable.FirstOrDefault(s => s.Primary) ?? usable.FirstOrDefault();
                usable = p == null ? new List<ScreenInfo>() : new List<ScreenInfo> { p };
            }
            // Primary first, then left to right, then top to bottom: a stable order as monitors come and go.
            var ordered = usable.OrderBy(s => s.Primary ? 0 : 1).ThenBy(s => s.Bounds.X).ThenBy(s => s.Bounds.Y).ToList();
            var strips = new List<Strip>();
            bool labelPlaced = false;
            foreach (var s in ordered)
            {
                int sprite = Math.Max(32, (int)Math.Round(sizePx * s.Scale));
                int headroom = (int)Math.Round(BadgeHeadroomLogical * s.Scale);
                int h = sprite + headroom;
                if (s.Work.W < sprite * 2 || s.Work.H < h * 2) continue;
                var strip = new Strip();
                strip.Screen = s;
                strip.SpritePx = sprite;
                strip.Headroom = headroom;
                strip.Rect = new RectI(s.Work.X, s.Work.Bottom - h, s.Work.W, h);
                if (!labelPlaced) { strip.LabelReserve = (int)Math.Round(LabelReserveLogical * s.Scale); labelPlaced = true; }
                strips.Add(strip);
            }
            return strips;
        }

        /// <summary>
        /// Shares characters between strips in proportion to their width, keeping the given order (so a character keeps
        /// its neighbours), and spaces them evenly. Each may stroll at most half-way towards its neighbours.
        /// </summary>
        public static List<Slot> Assign(IList<string> ids, IList<Strip> strips)
        {
            var slots = new List<Slot>();
            if (strips.Count == 0 || ids.Count == 0) return slots;
            double total = strips.Sum(s => (double)Math.Max(0, s.Rect.W - s.LabelReserve));
            var counts = new int[strips.Count];
            var remainders = new double[strips.Count];
            int given = 0;
            for (int i = 0; i < strips.Count; i++)
            {
                double share = total <= 0 ? 0 : ids.Count * Math.Max(0, strips[i].Rect.W - strips[i].LabelReserve) / total;
                counts[i] = (int)Math.Floor(share);
                remainders[i] = share - counts[i];
                given += counts[i];
            }
            while (given < ids.Count)
            {
                int best = 0;
                for (int i = 1; i < strips.Count; i++) if (remainders[i] > remainders[best] + 1e-9) best = i;
                counts[best]++;
                remainders[best] = -1;
                given++;
            }
            int next = 0;
            for (int i = 0; i < strips.Count; i++)
            {
                var strip = strips[i];
                int n = counts[i];
                if (n == 0) continue;
                double half = strip.SpritePx / 2.0;
                double left = half, right = strip.Rect.W - strip.LabelReserve - half;
                if (right < left) right = left;
                double gap = n == 1 ? (right - left) : (right - left) / (n - 1);
                for (int j = 0; j < n; j++)
                {
                    var slot = new Slot();
                    slot.Id = ids[next++];
                    slot.StripIndex = i;
                    slot.HomeX = n == 1 ? (left + right) / 2 : left + gap * j;
                    double reach = Math.Max(0, gap / 2 - strip.SpritePx * 0.6);
                    if (n == 1) reach = Math.Min((right - left) / 2, strip.SpritePx * 4.0);
                    slot.MinX = Math.Max(left, slot.HomeX - reach);
                    slot.MaxX = Math.Min(right, slot.HomeX + reach);
                    slots.Add(slot);
                }
            }
            return slots;
        }

        /// <summary>The sprite's box inside its strip for a centre x: feet on the strip's bottom edge.</summary>
        public static RectI SpriteBox(Strip strip, double centreX, double characterScale)
        {
            int size = (int)Math.Round(strip.SpritePx * characterScale);
            int x = (int)Math.Round(centreX - size / 2.0);
            return new RectI(x, strip.Rect.H - size, size, size);
        }
    }
}

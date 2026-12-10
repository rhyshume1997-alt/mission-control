using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using MissionControlCompanion.Core;

namespace MissionControlCompanion
{
    /// <summary>A character's frames, pre-scaled once to one size so drawing never rescales (cheap per frame).</summary>
    sealed class SpriteSet : IDisposable
    {
        public int Size;
        public Bitmap[] Idle;
        public Bitmap[] WalkRight;
        public Bitmap[] WalkLeft;
        /// <summary>Standing on arrival, by facing. Null when the art has no standing pose.</summary>
        public Bitmap StandRight;
        public Bitmap StandLeft;
        public Bitmap Still;
        public Bitmap Dimmed;
        /// <summary>Top of the drawn figure inside the box (rows above it are transparent), for placing the badge.</summary>
        public int ContentTop;

        public void Dispose()
        {
            foreach (var set in new[] { Idle, WalkRight, WalkLeft })
                if (set != null) foreach (var b in set) b.Dispose();
            if (Still != null) Still.Dispose();
            if (StandRight != null) StandRight.Dispose();
            if (StandLeft != null) StandLeft.Dispose();
            if (Dimmed != null) Dimmed.Dispose();
        }
    }

    /// <summary>Loads the real art from the character pack and caches scaled frames per (character, size).</summary>
    sealed class Sprites : IDisposable
    {
        readonly string artDir;
        readonly Dictionary<string, SpriteSet> cache = new Dictionary<string, SpriteSet>();

        public Sprites(string artDir) { this.artDir = artDir; }

        public SpriteSet Get(CharacterArt art, int size)
        {
            string key = Key(art.Id, size);
            SpriteSet set;
            if (cache.TryGetValue(key, out set)) return set;
            set = new SpriteSet();
            set.Size = size;
            set.Idle = LoadStrip(art.Idle, size, false);
            if (art.HasWalk)
            {
                set.WalkRight = LoadStrip(art.WalkRight, size, false);
                set.WalkLeft = art.MirrorLeft ? LoadStrip(art.WalkRight, size, true) : LoadStrip(art.WalkLeft, size, false);
                if (art.StandRight != null && art.StandLeft != null)
                {
                    set.StandRight = LoadStrip(art.StandRight, size, false)[0];
                    set.StandLeft = LoadStrip(art.StandLeft, size, false)[0];
                }
            }
            using (var img = Open(art.Still))
            {
                var whole = new Rectangle(0, 0, Math.Min(img.Width, img.Height), img.Height);
                set.Still = Cell(img, whole, size, false, 1f);
                set.Dimmed = Cell(img, whole, size, false, 0.42f);
                if (art.HasWalk && art.MirrorLeft && set.StandRight == null)
                {
                    // Sys: his still is a walk frame facing right, so standing faces whichever way he last walked.
                    set.StandRight = Cell(img, whole, size, false, 1f);
                    set.StandLeft = Cell(img, whole, size, true, 1f);
                }
            }
            set.ContentTop = OpaqueTop(set.Still);
            cache[key] = set;
            return set;
        }

        /// <summary>Drops cached sizes no strip uses any more (after a DPI or monitor change).</summary>
        public void Retain(HashSet<string> keys)
        {
            var drop = new List<string>();
            foreach (var k in cache.Keys) if (!keys.Contains(k)) drop.Add(k);
            foreach (var k in drop) { cache[k].Dispose(); cache.Remove(k); }
        }

        public static string Key(string id, int size) { return id + "@" + size; }

        Image Open(string relative)
        {
            string path = Path.GetFullPath(Path.Combine(artDir, relative.Replace('/', Path.DirectorySeparatorChar)));
            if (!path.StartsWith(Path.GetFullPath(artDir), StringComparison.OrdinalIgnoreCase)) throw new IOException("Art path escapes the art folder: " + relative);
            // Read into memory so the PNG file is not kept locked.
            var bytes = File.ReadAllBytes(path);
            using (var ms = new MemoryStream(bytes))
            using (var img = Image.FromStream(ms))
                return new Bitmap(img);
        }

        Bitmap[] LoadStrip(AnimSpec a, int size, bool flip)
        {
            using (var img = Open(a.Sheet))
            {
                var frames = new Bitmap[a.Frames];
                if (a.Cells != null)
                {
                    // v0.3 atlas: explicit cells, checked against the real image size.
                    for (int i = 0; i < a.Frames; i++)
                    {
                        var c = a.Cells[i];
                        if (c.Right > img.Width || c.Bottom > img.Height) throw new FormatException("Atlas cell outside the image.");
                        frames[i] = Cell(img, new Rectangle(c.X, c.Y, c.W, c.H), size, flip, 1f);
                    }
                    return frames;
                }
                int cellW = img.Width / a.Frames;
                for (int i = 0; i < a.Frames; i++) frames[i] = Cell(img, new Rectangle(i * cellW, 0, cellW, img.Height), size, flip, 1f);
                return frames;
            }
        }

        static Bitmap Cell(Image sheet, Rectangle src, int size, bool flip, float alpha)
        {
            var bmp = new Bitmap(size, size, PixelFormat.Format32bppPArgb);
            using (var g = Graphics.FromImage(bmp))
            {
                g.Clear(Color.Transparent);
                g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                g.PixelOffsetMode = PixelOffsetMode.HighQuality;
                g.CompositingQuality = CompositingQuality.HighQuality;
                // Keep the cell's aspect, feet on the bottom edge.
                double k = Math.Min((double)size / src.Width, (double)size / src.Height);
                int w = (int)Math.Round(src.Width * k), h = (int)Math.Round(src.Height * k);
                var dest = new Rectangle((size - w) / 2, size - h, w, h);
                if (flip) { g.TranslateTransform(size, 0); g.ScaleTransform(-1, 1); }
                using (var attrs = new ImageAttributes())
                {
                    attrs.SetWrapMode(WrapMode.TileFlipXY);
                    if (alpha < 1f)
                    {
                        // Faded and slightly desaturated, like the office's dimmed characters.
                        float s = 0.55f, r = (1 - s) * 0.3f, gg = (1 - s) * 0.59f, b = (1 - s) * 0.11f;
                        attrs.SetColorMatrix(new ColorMatrix(new[]
                        {
                            new[] { r + s, r, r, 0f, 0f },
                            new[] { gg, gg + s, gg, 0f, 0f },
                            new[] { b, b, b + s, 0f, 0f },
                            new[] { 0f, 0f, 0f, alpha, 0f },
                            new[] { 0f, 0f, 0f, 0f, 1f },
                        }));
                    }
                    g.DrawImage(sheet, dest, src.X, src.Y, src.Width, src.Height, GraphicsUnit.Pixel, attrs);
                }
            }
            return bmp;
        }

        static int OpaqueTop(Bitmap b)
        {
            var data = b.LockBits(new Rectangle(0, 0, b.Width, b.Height), ImageLockMode.ReadOnly, PixelFormat.Format32bppPArgb);
            try
            {
                var row = new byte[data.Stride];
                for (int y = 0; y < b.Height; y++)
                {
                    System.Runtime.InteropServices.Marshal.Copy(data.Scan0 + y * data.Stride, row, 0, data.Stride);
                    for (int x = 3; x < b.Width * 4; x += 4) if (row[x] > 40) return y;
                }
                return 0;
            }
            finally { b.UnlockBits(data); }
        }

        public void Dispose()
        {
            foreach (var s in cache.Values) s.Dispose();
            cache.Clear();
        }
    }
}

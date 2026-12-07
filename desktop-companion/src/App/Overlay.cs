using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Drawing.Text;
using System.Runtime.InteropServices;
using System.Windows.Forms;
using MissionControlCompanion.Core;

namespace MissionControlCompanion
{
    /// <summary>One thing to draw in a strip: a pre-scaled frame at a box, with an optional badge.</summary>
    sealed class Drawable
    {
        public string Id;
        public RectI Box;
        public Bitmap Frame;
        public Badge Badge;
        public int ContentTop;
        /// <summary>The area this drawable may paint, badge included (box extended upwards by the headroom).</summary>
        public RectI Area;
    }

    /// <summary>
    /// The per-monitor window: frameless, always on top, never in the taskbar or Alt+Tab, never takes focus, per-pixel
    /// alpha through UpdateLayeredWindowIndirect, and click-through (WS_EX_TRANSPARENT) unless interact mode is on.
    /// Only the changed rectangles are redrawn and sent to the compositor.
    /// </summary>
    sealed class StripWindow : Form
    {
        public readonly Strip Strip;
        public readonly int Index;
        bool clickThrough = true;
        IntPtr memDc, dib, oldBitmap, bits;
        Bitmap surface;
        Graphics g;
        bool presentedOnce;
        public Func<StripWindow, int, int, string> HitTest;
        public event Action<StripWindow, string, Point> ItemClicked;
        public event Action DisplayChanged;
        public string LabelText;
        public int PresentFailures;
        RectI labelRect;

        public StripWindow(Strip strip, int index)
        {
            Strip = strip;
            Index = index;
            FormBorderStyle = FormBorderStyle.None;
            ShowInTaskbar = false;
            StartPosition = FormStartPosition.Manual;
            AutoScaleMode = AutoScaleMode.None;
            Bounds = new Rectangle(strip.Rect.X, strip.Rect.Y, strip.Rect.W, strip.Rect.H);
            Text = "Mission Control companion";
            try { AllocateSurface(); }
            catch { FreeSurface(); throw; }
        }

        protected override CreateParams CreateParams
        {
            get
            {
                var cp = base.CreateParams;
                cp.Style = Native.WS_POPUP;
                cp.ExStyle |= Native.WS_EX_LAYERED | Native.WS_EX_TOOLWINDOW | Native.WS_EX_NOACTIVATE | Native.WS_EX_TOPMOST;
                if (clickThrough) cp.ExStyle |= Native.WS_EX_TRANSPARENT;
                return cp;
            }
        }

        protected override bool ShowWithoutActivation { get { return true; } }

        /// <summary>True when the last update to the compositor failed; the next redraw must be whole.</summary>
        public bool NeedsFullRedraw { get { return !presentedOnce; } }

        void FreeSurface()
        {
            if (g != null) { g.Dispose(); g = null; }
            if (surface != null) { surface.Dispose(); surface = null; }
            if (memDc != IntPtr.Zero)
            {
                if (oldBitmap != IntPtr.Zero) Native.SelectObject(memDc, oldBitmap);
                Native.DeleteDC(memDc);
                memDc = IntPtr.Zero;
            }
            if (dib != IntPtr.Zero) { Native.DeleteObject(dib); dib = IntPtr.Zero; }
        }

        void AllocateSurface()
        {
            int w = Math.Max(1, Strip.Rect.W), h = Math.Max(1, Strip.Rect.H);
            var bmi = new Native.BITMAPINFOHEADER();
            bmi.biSize = Marshal.SizeOf(typeof(Native.BITMAPINFOHEADER));
            bmi.biWidth = w;
            bmi.biHeight = -h; // top-down
            bmi.biPlanes = 1;
            bmi.biBitCount = 32;
            memDc = Native.CreateCompatibleDC(IntPtr.Zero);
            if (memDc == IntPtr.Zero) throw new InvalidOperationException("CreateCompatibleDC failed.");
            dib = Native.CreateDIBSection(memDc, ref bmi, 0, out bits, IntPtr.Zero, 0);
            if (dib == IntPtr.Zero) throw new InvalidOperationException("CreateDIBSection failed.");
            oldBitmap = Native.SelectObject(memDc, dib);
            // GDI+ draws straight into the DIB's memory, premultiplied, which is what UpdateLayeredWindow wants.
            surface = new Bitmap(w, h, w * 4, PixelFormat.Format32bppPArgb, bits);
            g = Graphics.FromImage(surface);
            g.InterpolationMode = InterpolationMode.NearestNeighbor;
            g.PixelOffsetMode = PixelOffsetMode.Half;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.TextRenderingHint = TextRenderingHint.AntiAliasGridFit;
        }

        public void SetClickThrough(bool on)
        {
            if (clickThrough == on) return;
            clickThrough = on;
            if (!IsHandleCreated) return;
            int ex = Native.GetWindowLong(Handle, Native.GWL_EXSTYLE);
            ex = on ? ex | Native.WS_EX_TRANSPARENT : ex & ~Native.WS_EX_TRANSPARENT;
            Native.SetWindowLong(Handle, Native.GWL_EXSTYLE, ex);
            Native.SetWindowPos(Handle, Native.HWND_TOPMOST, 0, 0, 0, 0, Native.SWP_NOMOVE | Native.SWP_NOSIZE | Native.SWP_NOACTIVATE | Native.SWP_FRAMECHANGED);
        }

        public void KeepOnTop()
        {
            if (IsHandleCreated) Native.SetWindowPos(Handle, Native.HWND_TOPMOST, 0, 0, 0, 0, Native.SWP_NOMOVE | Native.SWP_NOSIZE | Native.SWP_NOACTIVATE);
        }

        /// <summary>Clears and repaints one rectangle from the drawables, then sends just that rectangle.</summary>
        public void Redraw(RectI dirty, IList<Drawable> items)
        {
            var full = new RectI(0, 0, Strip.Rect.W, Strip.Rect.H);
            dirty = presentedOnce ? dirty.ClipTo(full) : full;
            if (dirty.IsEmpty) return;
            var clip = new Rectangle(dirty.X, dirty.Y, dirty.W, dirty.H);
            g.SetClip(clip);
            g.CompositingMode = CompositingMode.SourceCopy;
            using (var clear = new SolidBrush(Color.Transparent)) g.FillRectangle(clear, clip);
            g.CompositingMode = CompositingMode.SourceOver;
            foreach (var d in items)
            {
                if (!d.Area.Intersects(dirty) || d.Frame == null) continue;
                g.DrawImage(d.Frame, new Rectangle(d.Box.X, d.Box.Y, d.Box.W, d.Box.H), 0, 0, d.Frame.Width, d.Frame.Height, GraphicsUnit.Pixel);
                DrawBadge(d);
            }
            if (LabelText != null && labelRect.Intersects(dirty)) DrawLabel();
            g.ResetClip();
            g.Flush(FlushIntention.Sync);
            Present(dirty);
        }

        /// <summary>The mode label ("Demo — not connected") sits in the reserved space at the right of the first strip.</summary>
        public RectI LabelArea
        {
            get
            {
                if (Strip.LabelReserve <= 0) return new RectI(0, 0, 0, 0);
                double s = Strip.Scale;
                int h = (int)Math.Round(26 * s), pad = (int)Math.Round(8 * s);
                return new RectI(Strip.Rect.W - Strip.LabelReserve + pad, Strip.Rect.H - h - pad, Strip.LabelReserve - 2 * pad, h);
            }
        }

        public void SetLabel(string text, IList<Drawable> items)
        {
            if (text == LabelText) return;
            LabelText = text;
            labelRect = LabelArea;
            if (!labelRect.IsEmpty) Redraw(labelRect, items);
        }

        void DrawLabel()
        {
            var r = labelRect;
            if (r.IsEmpty) return;
            double s = Strip.Scale;
            using (var path = Rounded(new Rectangle(r.X, r.Y, r.W, r.H), (int)Math.Round(r.H / 2.0)))
            using (var fill = new SolidBrush(Color.FromArgb(215, 22, 26, 34)))
            using (var edge = new Pen(Color.FromArgb(200, 255, 176, 32), (float)Math.Max(1, s)))
            {
                g.FillPath(fill, path);
                g.DrawPath(edge, path);
            }
            using (var font = new Font("Segoe UI", (float)(12.5 * s), FontStyle.Bold, GraphicsUnit.Pixel))
            using (var fmt = new StringFormat { Alignment = StringAlignment.Center, LineAlignment = StringAlignment.Center, Trimming = StringTrimming.EllipsisCharacter, FormatFlags = StringFormatFlags.NoWrap })
                g.DrawString(LabelText, font, Brushes.White, new RectangleF(r.X, r.Y, r.W, r.H), fmt);
        }

        void DrawBadge(Drawable d)
        {
            if (d.Badge == Badge.None) return;
            double s = Strip.Scale;
            int dia = (int)Math.Round(14 * s);
            int cx = d.Box.X + d.Box.W / 2 + (int)Math.Round(d.Box.W * 0.18);
            int cy = Math.Max(dia / 2 + 1, d.Box.Y + d.ContentTop - dia / 2 - (int)Math.Round(2 * s));
            Color c;
            string glyph = null;
            switch (d.Badge)
            {
                case Badge.Work: c = Color.FromArgb(255, 61, 220, 132); break;
                case Badge.Wait: c = Color.FromArgb(255, 255, 176, 32); break;
                case Badge.Sleep: c = Color.FromArgb(255, 140, 150, 165); glyph = "z"; break;
                case Badge.Done: c = Color.FromArgb(255, 61, 220, 132); glyph = "✓"; break;
                case Badge.Failed: c = Color.FromArgb(255, 240, 80, 80); glyph = "!"; break;
                default: return;
            }
            var rect = new Rectangle(cx - dia / 2, cy - dia / 2, dia, dia);
            using (var fill = new SolidBrush(c)) g.FillEllipse(fill, rect);
            using (var edge = new Pen(Color.FromArgb(230, 15, 18, 24), (float)Math.Max(1.5, 1.5 * s))) g.DrawEllipse(edge, rect);
            if (glyph != null)
                using (var font = new Font("Segoe UI", (float)(10.5 * s), FontStyle.Bold, GraphicsUnit.Pixel))
                using (var fmt = new StringFormat { Alignment = StringAlignment.Center, LineAlignment = StringAlignment.Center })
                using (var ink = new SolidBrush(Color.FromArgb(255, 15, 18, 24)))
                    g.DrawString(glyph, font, ink, new RectangleF(rect.X, rect.Y - 1, rect.Width, rect.Height), fmt);
        }

        static GraphicsPath Rounded(Rectangle r, int radius)
        {
            var p = new GraphicsPath();
            int d = Math.Max(1, Math.Min(radius * 2, Math.Min(r.Width, r.Height)));
            p.AddArc(r.X, r.Y, d, d, 180, 90);
            p.AddArc(r.Right - d, r.Y, d, d, 270, 90);
            p.AddArc(r.Right - d, r.Bottom - d, d, d, 0, 90);
            p.AddArc(r.X, r.Bottom - d, d, d, 90, 90);
            p.CloseFigure();
            return p;
        }

        void Present(RectI dirty)
        {
            if (!IsHandleCreated) CreateHandle();
            var dst = new Native.POINT(Strip.Rect.X, Strip.Rect.Y);
            var size = new Native.SIZE(Strip.Rect.W, Strip.Rect.H);
            var src = new Native.POINT(0, 0);
            var blend = new Native.BLENDFUNCTION { BlendOp = Native.AC_SRC_OVER, SourceConstantAlpha = 255, AlphaFormat = Native.AC_SRC_ALPHA };
            var rc = new Native.RECT { Left = dirty.X, Top = dirty.Y, Right = dirty.Right, Bottom = dirty.Bottom };
            var hDst = GCHandle.Alloc(dst, GCHandleType.Pinned);
            var hSize = GCHandle.Alloc(size, GCHandleType.Pinned);
            var hSrc = GCHandle.Alloc(src, GCHandleType.Pinned);
            var hBlend = GCHandle.Alloc(blend, GCHandleType.Pinned);
            var hRc = GCHandle.Alloc(rc, GCHandleType.Pinned);
            try
            {
                var info = new Native.UPDATELAYEREDWINDOWINFO();
                info.cbSize = Marshal.SizeOf(typeof(Native.UPDATELAYEREDWINDOWINFO));
                info.pptDst = hDst.AddrOfPinnedObject();
                info.psize = hSize.AddrOfPinnedObject();
                info.hdcSrc = memDc;
                info.pptSrc = hSrc.AddrOfPinnedObject();
                info.pblend = hBlend.AddrOfPinnedObject();
                info.dwFlags = Native.ULW_ALPHA;
                info.prcDirty = presentedOnce ? hRc.AddrOfPinnedObject() : IntPtr.Zero;
                bool ok = Native.UpdateLayeredWindowIndirect(Handle, ref info);
                if (!ok)
                {
                    // Fall back to a whole-window update if the dirty-rectangle form is refused.
                    var b = blend;
                    ok = Native.UpdateLayeredWindow(Handle, IntPtr.Zero, ref dst, ref size, memDc, ref src, 0, ref b, Native.ULW_ALPHA);
                }
                // A failed update leaves the window showing old pixels, so the next redraw repaints and sends everything.
                presentedOnce = ok;
                if (!ok) PresentFailures++;
            }
            finally
            {
                hDst.Free(); hSize.Free(); hSrc.Free(); hBlend.Free(); hRc.Free();
            }
        }

        protected override void WndProc(ref Message m)
        {
            switch (m.Msg)
            {
                case Native.WM_MOUSEACTIVATE:
                    m.Result = (IntPtr)Native.MA_NOACTIVATE;
                    return;
                case Native.WM_DPICHANGED:
                case Native.WM_DISPLAYCHANGE:
                    // The controller rebuilds every strip from fresh monitor data; ignore Windows' suggested size.
                    if (DisplayChanged != null) DisplayChanged();
                    m.Result = IntPtr.Zero;
                    return;
            }
            base.WndProc(ref m);
        }

        protected override void OnMouseMove(MouseEventArgs e)
        {
            base.OnMouseMove(e);
            var id = HitTest == null ? null : HitTest(this, e.X, e.Y);
            Cursor = id != null ? Cursors.Hand : Cursors.Default;
        }

        protected override void OnMouseUp(MouseEventArgs e)
        {
            base.OnMouseUp(e);
            if (e.Button != MouseButtons.Left) return;
            var id = HitTest == null ? null : HitTest(this, e.X, e.Y);
            if (id != null && ItemClicked != null) ItemClicked(this, id, new Point(Strip.Rect.X + e.X, Strip.Rect.Y + e.Y));
        }

        public bool LabelContains(int x, int y) { return LabelText != null && labelRect.Contains(x, y); }

        protected override void Dispose(bool disposing)
        {
            FreeSurface();
            base.Dispose(disposing);
        }
    }
}

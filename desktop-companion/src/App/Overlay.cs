using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Drawing.Text;
using System.Runtime.InteropServices;
using System.Windows.Forms;
using MissionControlCompanion.Core;

namespace MissionControlCompanion
{
    /// <summary>
    /// A small frameless window that is always on top, never in the taskbar or Alt+Tab, never takes focus, and shows
    /// per-pixel alpha through UpdateLayeredWindowIndirect. Fully transparent pixels let clicks through by themselves;
    /// WS_EX_TRANSPARENT makes the whole window click-through (the default, until interact mode is switched on).
    /// One per character, plus one for the mode label. Each is small, so it is repainted whole when its picture changes
    /// and only moved (no repaint) when just its position changes.
    /// </summary>
    sealed class LayeredWindow : Form
    {
        bool clickThrough = true;
        IntPtr memDc, dib, oldBitmap, bits;
        Bitmap surface;
        Graphics g;
        int surfW, surfH;
        bool presentedOnce;
        int posX = int.MinValue, posY = int.MinValue;
        public int PresentFailures, Presents;

        // Mouse: a press, then either a click or (after 4 px of movement) a drag, in screen coordinates.
        Point downAt;
        bool down, dragging;
        public event Action<LayeredWindow> Clicked;
        public event Action<LayeredWindow, Point> DragStarted, DragMoved, DragEnded;
        public event Action DisplayChanged;

        public LayeredWindow(string title)
        {
            FormBorderStyle = FormBorderStyle.None;
            ShowInTaskbar = false;
            StartPosition = FormStartPosition.Manual;
            AutoScaleMode = AutoScaleMode.None;
            Text = title;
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

        /// <summary>True when the last update to the compositor failed; the next paint must be sent whole.</summary>
        public bool NeedsFullRedraw { get { return !presentedOnce; } }
        public Graphics Canvas { get { return g; } }
        public int SurfaceWidth { get { return surfW; } }
        public int SurfaceHeight { get { return surfH; } }
        public bool Dragging { get { return dragging; } }

        void FreeSurface()
        {
            if (g != null) { g.Dispose(); g = null; }
            if (surface != null) { surface.Dispose(); surface = null; }
            if (memDc != IntPtr.Zero)
            {
                if (oldBitmap != IntPtr.Zero) Native.SelectObject(memDc, oldBitmap);
                oldBitmap = IntPtr.Zero;
                Native.DeleteDC(memDc);
                memDc = IntPtr.Zero;
            }
            if (dib != IntPtr.Zero) { Native.DeleteObject(dib); dib = IntPtr.Zero; }
            bits = IntPtr.Zero;
            surfW = surfH = 0;
        }

        /// <summary>(Re)creates the drawing surface for a new size. Any failure frees whatever was made and rethrows.</summary>
        public void EnsureSurface(int w, int h)
        {
            w = Math.Max(1, w); h = Math.Max(1, h);
            if (w == surfW && h == surfH && g != null) return;
            FreeSurface();
            try
            {
                var bmi = new Native.BITMAPINFOHEADER();
                bmi.biSize = Marshal.SizeOf(typeof(Native.BITMAPINFOHEADER));
                bmi.biWidth = w;
                bmi.biHeight = -h; // top-down
                bmi.biPlanes = 1;
                bmi.biBitCount = 32;
                memDc = Native.CreateCompatibleDC(IntPtr.Zero);
                if (memDc == IntPtr.Zero) throw new InvalidOperationException("CreateCompatibleDC failed.");
                dib = Native.CreateDIBSection(memDc, ref bmi, 0, out bits, IntPtr.Zero, 0);
                if (dib == IntPtr.Zero || bits == IntPtr.Zero) throw new InvalidOperationException("CreateDIBSection failed.");
                var old = Native.SelectObject(memDc, dib);
                // SelectObject returns NULL or HGDI_ERROR on failure; the DC would then never present the DIB.
                if (old == IntPtr.Zero || old == new IntPtr(-1)) throw new InvalidOperationException("SelectObject failed.");
                oldBitmap = old;
                // GDI+ draws straight into the DIB's memory, premultiplied, which is what UpdateLayeredWindow wants.
                surface = new Bitmap(w, h, w * 4, PixelFormat.Format32bppPArgb, bits);
                g = Graphics.FromImage(surface);
                g.InterpolationMode = InterpolationMode.NearestNeighbor;
                g.PixelOffsetMode = PixelOffsetMode.Half;
                g.SmoothingMode = SmoothingMode.AntiAlias;
                g.TextRenderingHint = TextRenderingHint.AntiAliasGridFit;
                surfW = w; surfH = h;
                presentedOnce = false;
            }
            catch
            {
                FreeSurface();
                throw;
            }
        }

        public void Clear()
        {
            g.CompositingMode = CompositingMode.SourceCopy;
            using (var clear = new SolidBrush(Color.Transparent)) g.FillRectangle(clear, 0, 0, surfW, surfH);
            g.CompositingMode = CompositingMode.SourceOver;
        }

        /// <summary>Sends the whole surface to the compositor at a screen position.</summary>
        public void Present(int x, int y)
        {
            if (!IsHandleCreated) CreateHandle();
            g.Flush(FlushIntention.Sync);
            var dst = new Native.POINT(x, y);
            var size = new Native.SIZE(surfW, surfH);
            var src = new Native.POINT(0, 0);
            var blend = new Native.BLENDFUNCTION { BlendOp = Native.AC_SRC_OVER, SourceConstantAlpha = 255, AlphaFormat = Native.AC_SRC_ALPHA };
            // One unmanaged block for the four structures: a single allocation, freed in one place.
            int sPt = Marshal.SizeOf(typeof(Native.POINT)), sSz = Marshal.SizeOf(typeof(Native.SIZE));
            IntPtr block = Marshal.AllocHGlobal(2 * sPt + sSz + 16);
            try
            {
                IntPtr pDst = block, pSize = pDst + sPt, pSrc = pSize + sSz, pBlend = pSrc + sPt;
                Marshal.StructureToPtr(dst, pDst, false);
                Marshal.StructureToPtr(size, pSize, false);
                Marshal.StructureToPtr(src, pSrc, false);
                Marshal.StructureToPtr(blend, pBlend, false);
                var info = new Native.UPDATELAYEREDWINDOWINFO();
                info.cbSize = Marshal.SizeOf(typeof(Native.UPDATELAYEREDWINDOWINFO));
                info.pptDst = pDst;
                info.psize = pSize;
                info.hdcSrc = memDc;
                info.pptSrc = pSrc;
                info.pblend = pBlend;
                info.dwFlags = Native.ULW_ALPHA;
                bool ok = Native.UpdateLayeredWindowIndirect(Handle, ref info);
                if (!ok)
                {
                    var b = blend;
                    ok = Native.UpdateLayeredWindow(Handle, IntPtr.Zero, ref dst, ref size, memDc, ref src, 0, ref b, Native.ULW_ALPHA);
                }
                // A failed update leaves the window showing old pixels, so the next paint is sent again in full.
                presentedOnce = ok;
                Presents++;
                if (!ok) PresentFailures++;
                else { posX = x; posY = y; }
            }
            finally { Marshal.FreeHGlobal(block); }
        }

        /// <summary>Moves without repainting (the compositor keeps the last picture).</summary>
        public void MoveTo(int x, int y)
        {
            if (x == posX && y == posY) return;
            if (!IsHandleCreated || !presentedOnce) return;
            Native.SetWindowPos(Handle, IntPtr.Zero, x, y, 0, 0, Native.SWP_NOSIZE | Native.SWP_NOACTIVATE | Native.SWP_NOZORDER);
            posX = x; posY = y;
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
            if (IsHandleCreated && Visible) Native.SetWindowPos(Handle, Native.HWND_TOPMOST, 0, 0, 0, 0, Native.SWP_NOMOVE | Native.SWP_NOSIZE | Native.SWP_NOACTIVATE);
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
                    // The controller rebuilds from fresh monitor data; Windows' suggested size is ignored.
                    if (DisplayChanged != null) DisplayChanged();
                    m.Result = IntPtr.Zero;
                    return;
            }
            base.WndProc(ref m);
        }

        protected override void OnMouseDown(MouseEventArgs e)
        {
            base.OnMouseDown(e);
            if (e.Button != MouseButtons.Left) return;
            down = true; dragging = false;
            downAt = Cursor.Position;
            Capture = true;
        }

        protected override void OnMouseMove(MouseEventArgs e)
        {
            base.OnMouseMove(e);
            Cursor = dragging ? Cursors.SizeAll : Cursors.Hand;
            if (!down) return;
            var p = Cursor.Position;
            if (!dragging && (Math.Abs(p.X - downAt.X) > 4 || Math.Abs(p.Y - downAt.Y) > 4))
            {
                dragging = true;
                if (DragStarted != null) DragStarted(this, downAt);
            }
            if (dragging && DragMoved != null) DragMoved(this, p);
        }

        protected override void OnMouseUp(MouseEventArgs e)
        {
            base.OnMouseUp(e);
            if (e.Button != MouseButtons.Left || !down) return;
            down = false;
            bool wasDragging = dragging;
            dragging = false;
            Capture = false;
            if (wasDragging) { if (DragEnded != null) DragEnded(this, Cursor.Position); }
            else if (Clicked != null) Clicked(this);
        }

        protected override void OnMouseCaptureChanged(EventArgs e)
        {
            base.OnMouseCaptureChanged(e);
            if (dragging && !Capture)
            {
                dragging = false; down = false;
                if (DragEnded != null) DragEnded(this, Cursor.Position);
            }
        }

        protected override void Dispose(bool disposing)
        {
            FreeSurface();
            base.Dispose(disposing);
        }
    }

    /// <summary>Drawing helpers shared by the character and label windows.</summary>
    static class Paint
    {
        public static void Badge(Graphics g, Core.Badge badge, int cx, int cy, double s)
        {
            if (badge == Core.Badge.None) return;
            int dia = (int)Math.Round(14 * s);
            Color c;
            string glyph = null;
            switch (badge)
            {
                case Core.Badge.Work: c = Color.FromArgb(255, 61, 220, 132); break;
                case Core.Badge.Wait: c = Color.FromArgb(255, 255, 176, 32); break;
                case Core.Badge.Sleep: c = Color.FromArgb(255, 140, 150, 165); glyph = "z"; break;
                case Core.Badge.Done: c = Color.FromArgb(255, 61, 220, 132); glyph = "✓"; break;
                case Core.Badge.Failed: c = Color.FromArgb(255, 240, 80, 80); glyph = "!"; break;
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

        public static void Pill(Graphics g, Rectangle r, string text, double s)
        {
            using (var path = Rounded(r, (int)Math.Round(r.Height / 2.0)))
            using (var fill = new SolidBrush(Color.FromArgb(215, 22, 26, 34)))
            using (var edge = new Pen(Color.FromArgb(200, 255, 176, 32), (float)Math.Max(1, s)))
            {
                g.FillPath(fill, path);
                g.DrawPath(edge, path);
            }
            using (var font = new Font("Segoe UI", (float)(12.5 * s), FontStyle.Bold, GraphicsUnit.Pixel))
            using (var fmt = new StringFormat { Alignment = StringAlignment.Center, LineAlignment = StringAlignment.Center, Trimming = StringTrimming.EllipsisCharacter, FormatFlags = StringFormatFlags.NoWrap })
                g.DrawString(text, font, Brushes.White, new RectangleF(r.X, r.Y, r.Width, r.Height), fmt);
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
    }
}

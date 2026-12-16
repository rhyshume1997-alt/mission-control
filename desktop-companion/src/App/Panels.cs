using System;
using System.Diagnostics;
using System.Drawing;
using System.Windows.Forms;
using MissionControlCompanion.Core;

namespace MissionControlCompanion
{
    /// <summary>The small panel shown when a character (or the mode label) is clicked in interact mode.</summary>
    sealed class InfoPanel : Form
    {
        static readonly Color Back = Color.FromArgb(27, 31, 39), Muted = Color.FromArgb(160, 170, 185), Edge = Color.FromArgb(70, 80, 96);
        readonly string link;
        string link2;

        public InfoPanel(PanelModel m, Color accent, double scale, Action openInteractive)
        {
            link = m.LinkUrl;
            FormBorderStyle = FormBorderStyle.None;
            ShowInTaskbar = false;
            TopMost = true;
            StartPosition = FormStartPosition.Manual;
            AutoScaleMode = AutoScaleMode.None;
            BackColor = Back;
            KeyPreview = true;
            Text = m.Title;
            int pad = (int)Math.Round(14 * scale), width = (int)Math.Round(330 * scale);
            Padding = new Padding(pad);
            var flow = new FlowLayoutPanel { FlowDirection = FlowDirection.TopDown, WrapContents = false, AutoSize = true, AutoSizeMode = AutoSizeMode.GrowAndShrink, Location = new Point(pad, pad), BackColor = Back };
            int inner = width - 2 * pad;
            flow.Controls.Add(MakeLabel(m.Title, 15, FontStyle.Bold, accent, inner, scale));
            flow.Controls.Add(MakeLabel(m.Mode, 11.5, FontStyle.Regular, Muted, inner, scale));
            flow.Controls.Add(Gap(scale));
            flow.Controls.Add(MakeLabel(m.Headline, 13, FontStyle.Regular, Color.White, inner, scale));
            if (!string.IsNullOrEmpty(m.Detail)) flow.Controls.Add(MakeLabel(m.Detail, 11.5, FontStyle.Regular, Muted, inner, scale));
            if (!string.IsNullOrEmpty(m.Progress)) flow.Controls.Add(MakeLabel(m.Progress, 11.5, FontStyle.Regular, Muted, inner, scale));
            foreach (var row in m.Rows)
            {
                flow.Controls.Add(Gap(scale));
                flow.Controls.Add(MakeLabel(row.Label, 10.5, FontStyle.Regular, Muted, inner, scale));
                var value = MakeLabel(row.Value, row.Mono ? 11 : 12, FontStyle.Regular, Color.White, inner, scale);
                if (row.Mono) value.Font = new Font("Consolas", (float)(11 * scale), FontStyle.Regular, GraphicsUnit.Pixel);
                flow.Controls.Add(value);
            }
            if (!string.IsNullOrEmpty(m.ArtNote)) { flow.Controls.Add(Gap(scale)); flow.Controls.Add(MakeLabel(m.ArtNote, 10.5, FontStyle.Italic, Muted, inner, scale)); }
            if (!string.IsNullOrEmpty(m.InteractiveNote)) { flow.Controls.Add(Gap(scale)); flow.Controls.Add(MakeLabel(m.InteractiveNote, 10.5, FontStyle.Regular, Muted, inner, scale)); }
            if (openInteractive != null)
            {
                var chat = new LinkLabel { Text = "Open Ozo chat and approvals", AutoSize = true, Font = PixelFont(12.5, FontStyle.Bold, scale), LinkColor = Color.FromArgb(120, 180, 255), ActiveLinkColor = Color.White, BackColor = Back };
                chat.LinkClicked += delegate { Close(); openInteractive(); };
                flow.Controls.Add(chat);
            }
            flow.Controls.Add(Gap(scale));
            if (m.WorldUrl != null)
            {
                var button = new LinkLabel { Text = "Enter station", AutoSize = true, Font = PixelFont(12.5, FontStyle.Bold, scale), LinkColor = Color.FromArgb(120, 180, 255), ActiveLinkColor = Color.White, BackColor = Back };
                button.LinkClicked += delegate { OpenLink(m.WorldUrl); };
                flow.Controls.Add(button);
            }
            if (m.AskUrl != null)
            {
                var button = new LinkLabel { Text = m.AskText, AutoSize = true, Font = PixelFont(12.5, FontStyle.Bold, scale), LinkColor = Color.FromArgb(120, 180, 255), ActiveLinkColor = Color.White, BackColor = Back };
                button.LinkClicked += delegate { OpenLink(m.AskUrl); };
                flow.Controls.Add(button);
            }
            if (m.LinkUrl != null)
            {
                var a = new LinkLabel { Text = m.LinkText, AutoSize = true, Font = PixelFont(12.5, FontStyle.Bold, scale), LinkColor = Color.FromArgb(120, 180, 255), ActiveLinkColor = Color.White, BackColor = Back };
                a.LinkClicked += delegate { OpenLink(link); };
                flow.Controls.Add(a);
            }
            if (m.Link2Url != null)
            {
                link2 = m.Link2Url;
                var b2 = new LinkLabel { Text = m.Link2Text, AutoSize = true, Font = PixelFont(12.5, FontStyle.Bold, scale), LinkColor = Color.FromArgb(120, 180, 255), ActiveLinkColor = Color.White, BackColor = Back };
                b2.LinkClicked += delegate { OpenLink(link2); };
                flow.Controls.Add(b2);
            }
            if (m.LinkUrl == null) flow.Controls.Add(MakeLabel("Set Mission Control's address from the tray menu (Connect) to get a link here.", 11, FontStyle.Regular, Muted, inner, scale));
            flow.Controls.Add(MakeLabel("Esc or click elsewhere to close. The companion is read-only.", 10, FontStyle.Regular, Muted, inner, scale));
            Controls.Add(flow);
            flow.PerformLayout();
            ClientSize = new Size(width, flow.PreferredSize.Height + 2 * pad);
            Deactivate += delegate { Close(); };
            KeyDown += (s, e) => { if (e.KeyCode == Keys.Escape) Close(); };
        }

        static Font PixelFont(double px, FontStyle style, double scale) { return new Font("Segoe UI", (float)(px * scale), style, GraphicsUnit.Pixel); }

        static Label MakeLabel(string text, double px, FontStyle style, Color colour, int width, double scale)
        {
            return new Label { Text = text ?? "", UseMnemonic = false, AutoSize = true, MaximumSize = new Size(width, 0), Font = PixelFont(px, style, scale), ForeColor = colour, BackColor = Back, Margin = new Padding(0, 0, 0, (int)Math.Round(3 * scale)) };
        }

        static Control Gap(double scale) { return new Panel { Height = (int)Math.Round(6 * scale), Width = 1, BackColor = Back, Margin = new Padding(0) }; }

        void OpenLink(string target)
        {
            Uri u;
            if (target == null || !Uri.TryCreate(target, UriKind.Absolute, out u) || (u.Scheme != Uri.UriSchemeHttps && u.Scheme != Uri.UriSchemeHttp)) return;
            try { Process.Start(new ProcessStartInfo(u.AbsoluteUri) { UseShellExecute = true }); }
            catch (Exception e) { Log.Write("Could not open the browser: " + e.GetType().Name); }
            Close();
        }

        /// <summary>Places the panel above the clicked point, kept inside that monitor's work area.</summary>
        public void ShowNear(Point anchor, Rectangle work)
        {
            int x = anchor.X - Width / 2, y = anchor.Y - Height - 12;
            x = Math.Max(work.Left + 4, Math.Min(x, work.Right - Width - 4));
            y = Math.Max(work.Top + 4, Math.Min(y, work.Bottom - Height - 4));
            Location = new Point(x, y);
            Show();
            Activate();
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            base.OnPaint(e);
            using (var pen = new Pen(Edge)) e.Graphics.DrawRectangle(pen, 0, 0, Width - 1, Height - 1);
        }
    }

    /// <summary>Stores Mission Control's address (in config.json) and the read-only token (DPAPI, never shown again).</summary>
    sealed class ConnectDialog : Form
    {
        readonly TextBox url = new TextBox(), token = new TextBox(), interactive = new TextBox();
        readonly Label message = new Label();
        public string Url { get { return url.Text.Trim().TrimEnd('/'); } }
        public bool Forgot;
        /// <summary>True when the address changed without a new token, so the old token was forgotten.</summary>
        public bool TokenForgotten;

        public ConnectDialog(string currentUrl, bool hasToken)
        {
            Text = "Connect the companion to Mission Control";
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = false; MinimizeBox = false;
            StartPosition = FormStartPosition.CenterScreen;
            TopMost = true;
            AutoScaleMode = AutoScaleMode.Dpi;
            Font = new Font("Segoe UI", 9f);
            var table = new TableLayoutPanel { Dock = DockStyle.Fill, ColumnCount = 1, Padding = new Padding(12), AutoSize = true };
            table.Controls.Add(new Label { Text = "Mission Control address (https://…; http only for localhost)", AutoSize = true });
            url.Text = currentUrl ?? ""; url.Width = 420;
            table.Controls.Add(url);
            table.Controls.Add(new Label { Text = hasToken ? "Read-only companion token (one is stored for this address; leave empty to keep it; changing the address forgets it)" : "Read-only companion token (from Mission Control; see README)", AutoSize = true, Margin = new Padding(3, 10, 3, 3) });
            token.UseSystemPasswordChar = true; token.Width = 420;
            table.Controls.Add(token);
            table.Controls.Add(new Label { Text = TokenStore.Has(TokenStore.Interactive) ? "Interactive companion credential (mcc1.…; one is stored; leave empty to keep it). Optional: for Ozo chat and approvals" : "Interactive companion credential (mcc1.…, from the Agents page). Optional: for Ozo chat and approvals", AutoSize = true, MaximumSize = new Size(420, 0), Margin = new Padding(3, 10, 3, 3) });
            interactive.UseSystemPasswordChar = true; interactive.Width = 420;
            table.Controls.Add(interactive);
            table.Controls.Add(new Label { Text = "The token is encrypted for your Windows account with DPAPI and kept in %LOCALAPPDATA%\\MissionControlCompanion. Never use a browser cookie or your password here.", AutoSize = true, MaximumSize = new Size(420, 0), Margin = new Padding(3, 10, 3, 3) });
            message.AutoSize = true; message.ForeColor = Color.Firebrick; message.MaximumSize = new Size(420, 0);
            table.Controls.Add(message);
            var buttons = new FlowLayoutPanel { FlowDirection = FlowDirection.RightToLeft, AutoSize = true, Dock = DockStyle.Fill };
            var save = new Button { Text = "Save", AutoSize = true };
            var cancel = new Button { Text = "Cancel", AutoSize = true, DialogResult = DialogResult.Cancel };
            var forget = new Button { Text = "Forget token", AutoSize = true, Enabled = hasToken };
            var forgetInteractive = new Button { Text = "Forget interactive credential", AutoSize = true, Enabled = TokenStore.Has(TokenStore.Interactive) };
            forgetInteractive.Click += delegate { TokenStore.Forget(TokenStore.Interactive); Forgot = true; DialogResult = DialogResult.OK; };
            save.Click += delegate { Save(hasToken); };
            forget.Click += delegate { TokenStore.Forget(); Forgot = true; DialogResult = DialogResult.OK; };
            buttons.Controls.Add(save); buttons.Controls.Add(cancel); buttons.Controls.Add(forget); buttons.Controls.Add(forgetInteractive);
            table.Controls.Add(buttons);
            Controls.Add(table);
            AcceptButton = save; CancelButton = cancel;
            AutoSize = true; AutoSizeMode = AutoSizeMode.GrowAndShrink;
        }

        void Save(bool hasToken)
        {
            if (Url.Length > 0)
            {
                var problem = CompanionConfig.CheckUrl(Url);
                if (problem != null) { message.Text = problem; return; }
            }
            var t = token.Text.Trim();
            var it = interactive.Text.Trim();
            if (InteractiveToken.LooksValid(t)) { message.Text = "That is an interactive credential (mcc1.…): paste it in the second box."; return; }
            if (it.Length > 0)
            {
                if (!InteractiveToken.LooksValid(it)) { message.Text = "That does not look like an interactive companion credential (mcc1.<host>.cc-<id>.<secret>)."; return; }
                if (TokenBinding.Origin(Url) == null) { message.Text = "Enter Mission Control's address first: the credential is tied to that address."; return; }
                try { TokenStore.Save(Url, it, TokenStore.Interactive); }
                catch (Exception e) { message.Text = "Could not store the interactive credential (" + e.GetType().Name + ")."; return; }
            }
            else if (TokenStore.Has(TokenStore.Interactive) && TokenStore.StoredOrigin(TokenStore.Interactive) != TokenBinding.Origin(Url))
            {
                // Like the read-only token, the interactive credential is never carried to another address.
                TokenStore.Forget(TokenStore.Interactive);
                TokenForgotten = true;
            }
            interactive.Text = "";
            if (t.Length > 0)
            {
                if (!CompanionConfig.TokenLooksValid(t)) { message.Text = "That does not look like a companion token (20 to 256 letters, digits, '-', '_' or '.')."; return; }
                if (TokenBinding.Origin(Url) == null) { message.Text = "Enter Mission Control's address first: the token is tied to that address."; return; }
                try { TokenStore.Save(Url, t); }
                catch (Exception e) { message.Text = "Could not store the token (" + e.GetType().Name + ")."; return; }
            }
            else if (hasToken && TokenStore.StoredOrigin() != TokenBinding.Origin(Url))
            {
                // A token is tied to the address it was given for. A new address without a new token forgets the old one,
                // so it can never be sent anywhere else.
                TokenStore.Forget();
                TokenForgotten = true;
            }
            token.Text = "";
            DialogResult = DialogResult.OK;
        }
    }
}

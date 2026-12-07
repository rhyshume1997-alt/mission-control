using System;
using System.Collections.Generic;
using System.Globalization;
using System.Text;

namespace MissionControlCompanion.Core
{
    /// <summary>
    /// The companion's settings, kept in %LOCALAPPDATA%\MissionControlCompanion\config.json. Nothing secret lives here:
    /// the token is stored separately, encrypted with DPAPI.
    /// </summary>
    public sealed class CompanionConfig
    {
        /// <summary>Mission Control's address, for example https://mission.example. Empty means demo mode.</summary>
        public string MissionControlUrl = "";
        /// <summary>Per-character visibility. Ozo appears only while approvals are pending, if visible here.</summary>
        public Dictionary<string, bool> Characters = new Dictionary<string, bool>();
        /// <summary>Process image names that pause the companion while they are in front.</summary>
        public List<string> HeavyApps = new List<string>();
        public bool PauseOnFullScreen = true;
        /// <summary>"all" spreads the characters over every monitor; "primary" keeps them on the main one.</summary>
        public string Monitors = "all";
        /// <summary>Character height in logical pixels (scaled by each monitor's DPI).</summary>
        public int SizePx = 96;
        public string InteractHotkey = "Ctrl+Alt+Shift+M";
        /// <summary>
        /// The office lets a character without walk frames move as an unchanged still. Off by default, so on the desktop only
        /// characters with real walk frames (Sys today) stroll.
        /// </summary>
        public bool StillsMayGlide = false;
        public bool HideNotConnected = false;
        public int PollSeconds = 5;

        public static CompanionConfig Defaults()
        {
            var c = new CompanionConfig();
            foreach (var id in Cast.Ids) c.Characters[id] = true;
            c.HeavyApps.Add("Resolve.exe");
            return c;
        }

        public bool Visible(string id)
        {
            bool v;
            return Characters.TryGetValue(id, out v) ? v : true;
        }

        /// <summary>Reads settings, keeping the default for anything missing or out of range.</summary>
        public static CompanionConfig Parse(string text)
        {
            var c = Defaults();
            if (string.IsNullOrWhiteSpace(text)) return c;
            var root = Json.Obj(Json.Parse(text, 64 * 1024));
            if (root == null) throw new FormatException("config.json must hold a JSON object.");
            var url = Json.Str(root, "missionControlUrl");
            if (url != null) c.MissionControlUrl = url.Trim().TrimEnd('/');
            var chars = Json.Obj(Json.Get(root, "characters"));
            if (chars != null)
                foreach (var kv in chars)
                    if (Cast.IsKnown(kv.Key) && kv.Value is bool) c.Characters[kv.Key] = (bool)kv.Value;
            var heavy = Json.Arr(Json.Get(root, "heavyApps"));
            if (heavy != null)
            {
                c.HeavyApps.Clear();
                foreach (var h in heavy)
                {
                    var s = h as string;
                    if (!string.IsNullOrWhiteSpace(s) && s.Length < 260) c.HeavyApps.Add(s.Trim());
                }
            }
            c.PauseOnFullScreen = Json.Bool(root, "pauseOnFullScreen", c.PauseOnFullScreen);
            var mon = Json.Str(root, "monitors");
            if (mon == "all" || mon == "primary") c.Monitors = mon;
            c.SizePx = (int)Clamp(Json.Num(root, "sizePx", c.SizePx), 48, 256);
            var hk = Json.Str(root, "interactHotkey");
            Hotkey parsed;
            if (hk != null && Hotkey.TryParse(hk, out parsed)) c.InteractHotkey = hk;
            c.StillsMayGlide = Json.Bool(root, "stillsMayGlide", c.StillsMayGlide);
            c.HideNotConnected = Json.Bool(root, "hideNotConnected", c.HideNotConnected);
            c.PollSeconds = (int)Clamp(Json.Num(root, "pollSeconds", c.PollSeconds), 5, 300);
            return c;
        }

        static double Clamp(double v, double lo, double hi) { return v < lo ? lo : v > hi ? hi : v; }

        public string Serialize()
        {
            var b = new StringBuilder();
            b.Append("{\n");
            b.Append("  \"missionControlUrl\": ").Append(Json.Quote(MissionControlUrl)).Append(",\n");
            b.Append("  \"characters\": {");
            for (int i = 0; i < Cast.Ids.Length; i++)
                b.Append(i == 0 ? " " : ", ").Append(Json.Quote(Cast.Ids[i])).Append(": ").Append(Visible(Cast.Ids[i]) ? "true" : "false");
            b.Append(" },\n");
            b.Append("  \"heavyApps\": [");
            for (int i = 0; i < HeavyApps.Count; i++) b.Append(i == 0 ? "" : ", ").Append(Json.Quote(HeavyApps[i]));
            b.Append("],\n");
            b.Append("  \"pauseOnFullScreen\": ").Append(PauseOnFullScreen ? "true" : "false").Append(",\n");
            b.Append("  \"monitors\": ").Append(Json.Quote(Monitors)).Append(",\n");
            b.Append("  \"sizePx\": ").Append(SizePx.ToString(CultureInfo.InvariantCulture)).Append(",\n");
            b.Append("  \"interactHotkey\": ").Append(Json.Quote(InteractHotkey)).Append(",\n");
            b.Append("  \"stillsMayGlide\": ").Append(StillsMayGlide ? "true" : "false").Append(",\n");
            b.Append("  \"hideNotConnected\": ").Append(HideNotConnected ? "true" : "false").Append(",\n");
            b.Append("  \"pollSeconds\": ").Append(PollSeconds.ToString(CultureInfo.InvariantCulture)).Append("\n");
            b.Append("}\n");
            return b.ToString();
        }

        /// <summary>
        /// The token is only ever sent over HTTPS, or plain HTTP to this machine's own loopback address. Returns null when
        /// acceptable, otherwise the reason.
        /// </summary>
        public static string CheckUrl(string url)
        {
            if (string.IsNullOrWhiteSpace(url)) return "No Mission Control address is set.";
            Uri u;
            if (!Uri.TryCreate(url, UriKind.Absolute, out u)) return "The Mission Control address is not a valid URL.";
            if (!string.IsNullOrEmpty(u.UserInfo)) return "The address must not contain a user name or password.";
            if (u.Scheme == Uri.UriSchemeHttps) return null;
            if (u.Scheme == Uri.UriSchemeHttp && (u.Host == "localhost" || u.Host == "127.0.0.1" || u.Host == "[::1]")) return null;
            return "The address must start with https:// (plain http is allowed only for localhost).";
        }

        /// <summary>Token shape check only: printable URL-safe characters, sensible length. Never logged.</summary>
        public static bool TokenLooksValid(string token)
        {
            if (token == null || token.Length < 20 || token.Length > 256) return false;
            foreach (var ch in token)
                if (!(char.IsLetterOrDigit(ch) && ch < 128) && ch != '-' && ch != '_' && ch != '.') return false;
            return true;
        }
    }

    /// <summary>A global hotkey such as "Ctrl+Alt+Shift+M", in RegisterHotKey's terms.</summary>
    public struct Hotkey
    {
        public const uint ModAlt = 0x1, ModControl = 0x2, ModShift = 0x4, ModWin = 0x8, ModNoRepeat = 0x4000;
        public uint Modifiers;
        public uint VirtualKey;

        public static bool TryParse(string text, out Hotkey key)
        {
            key = new Hotkey();
            if (string.IsNullOrWhiteSpace(text)) return false;
            var parts = text.Split('+');
            for (int i = 0; i < parts.Length; i++)
            {
                var p = parts[i].Trim().ToUpperInvariant();
                bool last = i == parts.Length - 1;
                if (!last)
                {
                    if (p == "CTRL" || p == "CONTROL") key.Modifiers |= ModControl;
                    else if (p == "ALT") key.Modifiers |= ModAlt;
                    else if (p == "SHIFT") key.Modifiers |= ModShift;
                    else if (p == "WIN") key.Modifiers |= ModWin;
                    else return false;
                    continue;
                }
                if (p.Length == 1 && ((p[0] >= 'A' && p[0] <= 'Z') || (p[0] >= '0' && p[0] <= '9'))) key.VirtualKey = p[0];
                else if (p.Length >= 2 && p[0] == 'F')
                {
                    int n;
                    if (!int.TryParse(p.Substring(1), NumberStyles.None, CultureInfo.InvariantCulture, out n) || n < 1 || n > 24) return false;
                    key.VirtualKey = (uint)(0x70 + n - 1);
                }
                else return false;
            }
            // A bare letter would steal ordinary typing, so at least two modifiers are required (F-keys need one).
            int mods = 0;
            for (uint m = 1; m <= 8; m <<= 1) if ((key.Modifiers & m) != 0) mods++;
            bool fkey = key.VirtualKey >= 0x70 && key.VirtualKey <= 0x87;
            if (key.VirtualKey == 0 || mods < (fkey ? 1 : 2)) return false;
            return true;
        }
    }
}

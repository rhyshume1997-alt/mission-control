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
        public bool WalkingEnabled = false;
        public bool HideNotConnected = false;
        public int PollSeconds = 10;
        /// <summary>Process image names that never pause the companion for full screen (for ambiguous apps).</summary>
        public List<string> NeverPauseApps = new List<string>();
        /// <summary>Gaming mode switched on by hand: everything hidden until it is switched off.</summary>
        public bool GamingMode = false;
        /// <summary>"off"; "ozo" hides everyone except Ozo (who still appears only for approvals); "all" hides everyone.</summary>
        public string FocusMode = "off";
        /// <summary>"desktop": characters stand on the taskbar edge and on window tops and walk; "floating": each stays where it was put.</summary>
        public string Mode = "desktop";
        /// <summary>Per-character size, percent of SizePx (50 to 200).</summary>
        public Dictionary<string, int> Sizes = new Dictionary<string, int>();
        /// <summary>Where each character was put by hand: feet position in physical screen pixels.</summary>
        public Dictionary<string, int[]> Positions = new Dictionary<string, int[]>();
        public string HideHotkey = "Ctrl+Alt+Shift+H";
        /// <summary>Characters dropped on an application window's top edge stand and walk there.</summary>
        public bool WindowEdges = true;
        /// <summary>Strolling characters may walk the whole floor of their monitor(s), not just near their own spot.</summary>
        public bool FreeRoam = true;
        /// <summary>
        /// What a character does once its real work has finished: "linger" stays for LingerSeconds, "disappear" goes at once,
        /// "office" goes back to the office (it is hidden here; the office is where Mission Control shows it). The default is
        /// "disappear": the others are on the desktop only while Mission Control reports their work as active.
        /// </summary>
        public string Finished = "disappear";
        public int LingerSeconds = 30;
        /// <summary>
        /// Characters can be clicked and dragged without Interact mode. Only the drawn pixels take the mouse: the transparent
        /// parts, and everything else on the desktop, still receive it. Off makes them click-through until Interact mode.
        /// </summary>
        public bool AlwaysClickable = true;

        public static readonly string[] FinishedModes = { "linger", "disappear", "office" };
        /// <summary>2: "disappear" became the default; an older file's "linger" was the old default, not a choice.</summary>
        public const int SettingsVersion = 2;
        public static readonly string[] FocusModes = { "off", "ozo", "all" };
        public static readonly string[] Modes = { "desktop", "floating" };

        public int SizePercent(string id)
        {
            int p;
            return Sizes.TryGetValue(id, out p) ? p : 100;
        }

        /// <summary>The character's height in logical pixels after its own size setting.</summary>
        public int SizeFor(string id) { return (int)Math.Round(SizePx * SizePercent(id) / 100.0); }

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
            if (hk != null && Hotkey.TryParse(hk, out parsed)) c.InteractHotkey = Hotkey.Normalise(hk);
            c.StillsMayGlide = Json.Bool(root, "stillsMayGlide", c.StillsMayGlide);
            c.WalkingEnabled = Json.Bool(root, "walkingEnabled", c.WalkingEnabled);
            c.HideNotConnected = Json.Bool(root, "hideNotConnected", c.HideNotConnected);
            c.PollSeconds = (int)Clamp(Json.Num(root, "pollSeconds", c.PollSeconds), 5, 300);
            var never = Json.Arr(Json.Get(root, "neverPauseApps"));
            if (never != null)
                foreach (var h in never)
                {
                    var s = h as string;
                    if (!string.IsNullOrWhiteSpace(s) && s.Length < 260) c.NeverPauseApps.Add(s.Trim());
                }
            c.GamingMode = Json.Bool(root, "gamingMode", c.GamingMode);
            var focus = Json.Str(root, "focusMode");
            if (Array.IndexOf(FocusModes, focus) >= 0) c.FocusMode = focus;
            var mode = Json.Str(root, "mode");
            if (Array.IndexOf(Modes, mode) >= 0) c.Mode = mode;
            var sizes = Json.Obj(Json.Get(root, "sizes"));
            if (sizes != null)
                foreach (var kv in sizes)
                {
                    double n;
                    if (Cast.IsKnown(kv.Key) && Json.TryNumber(kv.Value, out n)) c.Sizes[kv.Key] = (int)Clamp(Math.Round(n), 50, 200);
                }
            var pos = Json.Obj(Json.Get(root, "positions"));
            if (pos != null)
                foreach (var kv in pos)
                {
                    var a = Json.Arr(kv.Value);
                    double x, y;
                    if (Cast.IsKnown(kv.Key) && a != null && a.Length == 2 && Json.TryNumber(a[0], out x) && Json.TryNumber(a[1], out y) && Math.Abs(x) < 100000 && Math.Abs(y) < 100000)
                        c.Positions[kv.Key] = new[] { (int)x, (int)y };
                }
            var hide = Json.Str(root, "hideHotkey");
            if (hide != null && Hotkey.TryParse(hide, out parsed) && !Hotkey.Same(hide, c.InteractHotkey)) c.HideHotkey = Hotkey.Normalise(hide);
            c.WindowEdges = Json.Bool(root, "windowEdges", c.WindowEdges);
            c.FreeRoam = Json.Bool(root, "freeRoam", c.FreeRoam);
            var finished = Json.Str(root, "finished");
            // Builds before settings version 2 wrote their default, "linger", into every saved file, so an old "linger" was
            // not a choice: it becomes the new default. A "linger" saved by this build or later is kept.
            bool oldDefault = Json.Num(root, "settingsVersion", 1) < SettingsVersion && finished == "linger";
            if (Array.IndexOf(FinishedModes, finished) >= 0 && !oldDefault) c.Finished = finished;
            c.LingerSeconds = (int)Clamp(Json.Num(root, "lingerSeconds", c.LingerSeconds), 5, 600);
            c.AlwaysClickable = Json.Bool(root, "alwaysClickable", c.AlwaysClickable);
            return c;
        }

        static double Clamp(double v, double lo, double hi) { return v < lo ? lo : v > hi ? hi : v; }

        public string Serialize()
        {
            var b = new StringBuilder();
            b.Append("{\n");
            b.Append("  \"settingsVersion\": ").Append(SettingsVersion.ToString(CultureInfo.InvariantCulture)).Append(",\n");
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
            b.Append("  \"walkingEnabled\": ").Append(WalkingEnabled ? "true" : "false").Append(",\n");
            b.Append("  \"hideNotConnected\": ").Append(HideNotConnected ? "true" : "false").Append(",\n");
            b.Append("  \"pollSeconds\": ").Append(PollSeconds.ToString(CultureInfo.InvariantCulture)).Append(",\n");
            b.Append("  \"neverPauseApps\": [");
            for (int i = 0; i < NeverPauseApps.Count; i++) b.Append(i == 0 ? "" : ", ").Append(Json.Quote(NeverPauseApps[i]));
            b.Append("],\n");
            b.Append("  \"gamingMode\": ").Append(GamingMode ? "true" : "false").Append(",\n");
            b.Append("  \"focusMode\": ").Append(Json.Quote(FocusMode)).Append(",\n");
            b.Append("  \"mode\": ").Append(Json.Quote(Mode)).Append(",\n");
            b.Append("  \"sizes\": {");
            bool first = true;
            foreach (var id in Cast.Ids)
            {
                int p;
                if (!Sizes.TryGetValue(id, out p)) continue;
                b.Append(first ? " " : ", ").Append(Json.Quote(id)).Append(": ").Append(p.ToString(CultureInfo.InvariantCulture));
                first = false;
            }
            b.Append(first ? "},\n" : " },\n");
            b.Append("  \"positions\": {");
            first = true;
            foreach (var id in Cast.Ids)
            {
                int[] p;
                if (!Positions.TryGetValue(id, out p)) continue;
                b.Append(first ? " " : ", ").Append(Json.Quote(id)).Append(": [").Append(p[0].ToString(CultureInfo.InvariantCulture)).Append(", ").Append(p[1].ToString(CultureInfo.InvariantCulture)).Append("]");
                first = false;
            }
            b.Append(first ? "},\n" : " },\n");
            b.Append("  \"hideHotkey\": ").Append(Json.Quote(HideHotkey)).Append(",\n");
            b.Append("  \"windowEdges\": ").Append(WindowEdges ? "true" : "false").Append(",\n");
            b.Append("  \"freeRoam\": ").Append(FreeRoam ? "true" : "false").Append(",\n");
            b.Append("  \"finished\": ").Append(Json.Quote(Finished)).Append(",\n");
            b.Append("  \"lingerSeconds\": ").Append(LingerSeconds.ToString(CultureInfo.InvariantCulture)).Append(",\n");
            b.Append("  \"alwaysClickable\": ").Append(AlwaysClickable ? "true" : "false").Append("\n");
            b.Append("}\n");
            return b.ToString();
        }

        /// <summary>
        /// The token is only ever sent over HTTPS, or plain HTTP to this machine's own loopback address. Returns null when
        /// acceptable, otherwise the reason.
        /// </summary>
        public static string CheckUrl(string url)
        {
            string why;
            McAddress.Parse(url, out why);
            return why;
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
                    uint m;
                    if (p == "CTRL" || p == "CONTROL") m = ModControl;
                    else if (p == "ALT") m = ModAlt;
                    else if (p == "SHIFT") m = ModShift;
                    else if (p == "WIN") m = ModWin;
                    else return false;
                    if ((key.Modifiers & m) != 0) return false; // "Ctrl+Ctrl+M" is a typing mistake, not a shortcut
                    key.Modifiers |= m;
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

        /// <summary>The canonical spelling, e.g. "Ctrl+Alt+Shift+M", or null when not a valid shortcut.</summary>
        public static string Normalise(string text)
        {
            Hotkey k;
            if (!TryParse(text, out k)) return null;
            var parts = new List<string>();
            if ((k.Modifiers & ModControl) != 0) parts.Add("Ctrl");
            if ((k.Modifiers & ModAlt) != 0) parts.Add("Alt");
            if ((k.Modifiers & ModShift) != 0) parts.Add("Shift");
            if ((k.Modifiers & ModWin) != 0) parts.Add("Win");
            parts.Add(k.VirtualKey >= 0x70 && k.VirtualKey <= 0x87 ? "F" + (k.VirtualKey - 0x70 + 1).ToString(CultureInfo.InvariantCulture) : ((char)k.VirtualKey).ToString());
            return string.Join("+", parts);
        }

        /// <summary>True when two texts name the same key combination.</summary>
        public static bool Same(string a, string b)
        {
            Hotkey x, y;
            return TryParse(a, out x) && TryParse(b, out y) && x.Modifiers == y.Modifiers && x.VirtualKey == y.VirtualKey;
        }
    }
}

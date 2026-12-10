using System;
using System.Collections.Generic;
using System.IO;

namespace MissionControlCompanion.Core
{
    /// <summary>What to do to the current user's start-up entries. Only our own Run value is ever written or removed.</summary>
    public sealed class AutostartPlan
    {
        /// <summary>Write our Run value with this command (null: leave it).</summary>
        public string Write;
        public bool RemoveOurs;
        /// <summary>Other entries (Run values or Startup-folder shortcuts) that already start the companion.</summary>
        public List<string> Others = new List<string>();
        /// <summary>The companion will start at logon after the plan is applied.</summary>
        public bool WillStart;
        public string Note;
    }

    /// <summary>
    /// Start with Windows, for the current user only: one value under HKCU\Software\Microsoft\Windows\CurrentVersion\Run.
    /// No administrator rights, no service, no scheduled task. Never a second entry: if another Run value or a shortcut in
    /// the user's Startup folder already starts the companion, nothing is added.
    /// </summary>
    public static class Autostart
    {
        public const string ValueName = "MissionControlCompanion";
        public const string ExeName = "MissionControlCompanion.exe";

        public static string Command(string exePath) { return "\"" + exePath + "\""; }

        /// <summary>The program a Run command starts (quoted or not), or null.</summary>
        public static string ProgramOf(string command)
        {
            if (string.IsNullOrWhiteSpace(command)) return null;
            var c = command.Trim();
            if (c.StartsWith("\"", StringComparison.Ordinal))
            {
                int end = c.IndexOf('"', 1);
                return end > 1 ? c.Substring(1, end - 1) : null;
            }
            int exe = c.IndexOf(".exe", StringComparison.OrdinalIgnoreCase);
            return exe > 0 ? c.Substring(0, exe + 4) : c.Split(' ')[0];
        }

        public static bool StartsCompanion(string commandOrTarget)
        {
            var p = ProgramOf(commandOrTarget);
            if (p == null) return false;
            try { return string.Equals(Path.GetFileName(p), ExeName, StringComparison.OrdinalIgnoreCase); }
            catch (ArgumentException) { return false; }
        }

        static bool SamePath(string a, string b)
        {
            if (a == null || b == null) return false;
            try { return string.Equals(Path.GetFullPath(a).TrimEnd('\\'), Path.GetFullPath(b).TrimEnd('\\'), StringComparison.OrdinalIgnoreCase); }
            catch (ArgumentException) { return false; }
            catch (NotSupportedException) { return false; }
        }

        /// <summary>Whether ours is on, and whether anything else starts the companion.</summary>
        public static AutostartPlan Plan(IDictionary<string, string> runValues, IList<KeyValuePair<string, string>> startupShortcuts, string exePath, bool want)
        {
            var plan = new AutostartPlan();
            string ours = null;
            foreach (var kv in runValues)
            {
                if (string.Equals(kv.Key, ValueName, StringComparison.OrdinalIgnoreCase)) { ours = kv.Value; continue; }
                if (StartsCompanion(kv.Value)) plan.Others.Add("Run value \"" + kv.Key + "\"");
            }
            foreach (var kv in startupShortcuts)
                if (StartsCompanion(kv.Value)) plan.Others.Add("Startup folder shortcut \"" + kv.Key + "\"");

            if (!want)
            {
                plan.RemoveOurs = ours != null;
                plan.WillStart = plan.Others.Count > 0;
                if (plan.WillStart) plan.Note = "Something else still starts the companion: " + string.Join(", ", plan.Others) + ". Remove it there if you do not want that.";
                return plan;
            }
            if (plan.Others.Count > 0)
            {
                // Never a duplicate: the other entry already starts it. Our own value, if any, is removed.
                plan.RemoveOurs = ours != null;
                plan.WillStart = true;
                plan.Note = "Already started at sign-in by " + string.Join(", ", plan.Others) + "; nothing added.";
                return plan;
            }
            if (ours == null || !SamePath(ProgramOf(ours), exePath) || ours.Trim() != Command(exePath)) plan.Write = Command(exePath);
            plan.WillStart = true;
            return plan;
        }

        /// <summary>True when the companion is currently set to start at sign-in (ours or another entry).</summary>
        public static bool IsOn(IDictionary<string, string> runValues, IList<KeyValuePair<string, string>> startupShortcuts)
        {
            foreach (var kv in runValues) if (StartsCompanion(kv.Value)) return true;
            foreach (var kv in startupShortcuts) if (StartsCompanion(kv.Value)) return true;
            return false;
        }
    }
}

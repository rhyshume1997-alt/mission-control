using System;
using System.Collections.Generic;

namespace MissionControlCompanion.Core
{
    /// <summary>One access rule on a folder, reduced to what the safety check needs.</summary>
    public sealed class AceInfo
    {
        public string Sid;
        public bool Allow;
        /// <summary>The rule lets its holder read files (ReadData, or any right that implies it).</summary>
        public bool GrantsRead;
        public AceInfo(string sid, bool allow, bool grantsRead) { Sid = sid; Allow = allow; GrantsRead = grantsRead; }
    }

    /// <summary>
    /// Whether the companion's folder is private enough to hold the encrypted token: owned by this user (or by
    /// SYSTEM/Administrators, as for folders an installer made), and readable by nobody but this user, SYSTEM and the
    /// local Administrators group. DPAPI already ties the blob to this Windows user; this keeps other accounts from even
    /// copying it.
    /// </summary>
    public static class FolderSafety
    {
        public const string SystemSid = "S-1-5-18";
        public const string AdministratorsSid = "S-1-5-32-544";

        /// <summary>Null when acceptable, otherwise a fixed reason.</summary>
        public static string Problem(string ownerSid, IList<AceInfo> aces, string userSid)
        {
            if (string.IsNullOrEmpty(userSid)) return "The current Windows user could not be identified.";
            if (ownerSid != userSid && ownerSid != SystemSid && ownerSid != AdministratorsSid)
                return "The companion's folder belongs to another account.";
            foreach (var a in aces)
            {
                if (!a.Allow || !a.GrantsRead) continue;
                if (a.Sid == userSid || a.Sid == SystemSid || a.Sid == AdministratorsSid) continue;
                return "Other accounts can read the companion's folder.";
            }
            return null;
        }

        /// <summary>The folder is ours to tighten: we own it.</summary>
        public static bool MayTighten(string ownerSid, string userSid) { return !string.IsNullOrEmpty(userSid) && ownerSid == userSid; }
    }
}

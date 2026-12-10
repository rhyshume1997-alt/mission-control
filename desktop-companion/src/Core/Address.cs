using System;
using System.Globalization;

namespace MissionControlCompanion.Core
{
    /// <summary>
    /// Mission Control's address, parsed once. Only an origin is accepted: a scheme, a host and an optional port, with an
    /// empty path or "/". Paths, queries, fragments, user names and back-slashes are refused, so an endpoint can never be
    /// appended into the wrong part of a URL. The host is held in one canonical form (IDNA ASCII, lower case), used both
    /// for the token binding and for the request itself.
    /// </summary>
    public sealed class McAddress
    {
        public string Scheme { get; private set; }
        /// <summary>Lower-case ASCII (punycode) host; IPv6 literals keep their brackets.</summary>
        public string Host { get; private set; }
        public int Port { get; private set; }

        /// <summary>"scheme://host:port", the form a token is bound to.</summary>
        public string Origin { get { return Scheme + "://" + Host + ":" + Port.ToString(CultureInfo.InvariantCulture); } }

        /// <summary>The address in plain form for links and settings ("https://host" or "https://host:8443").</summary>
        public string Base
        {
            get
            {
                bool defaultPort = (Scheme == "https" && Port == 443) || (Scheme == "http" && Port == 80);
                return Scheme + "://" + Host + (defaultPort ? "" : ":" + Port.ToString(CultureInfo.InvariantCulture));
            }
        }

        /// <summary>An absolute URI for a fixed path on this origin. The path must start with "/" and hold no query.</summary>
        public Uri Endpoint(string path)
        {
            if (path == null || !path.StartsWith("/", StringComparison.Ordinal) || path.IndexOfAny(new[] { '?', '#', '\\', '@' }) >= 0 || path.Contains("//") || path.Contains(".."))
                throw new ArgumentException("Endpoint paths are fixed absolute paths.");
            var b = new UriBuilder(Scheme, Host.Trim('[', ']'), Port, path);
            var u = b.Uri;
            var check = Of(u);
            if (check == null || check.Origin != Origin) throw new InvalidOperationException("The endpoint left the configured origin.");
            return u;
        }

        /// <summary>Parses text from settings. Returns null and the reason when it is not acceptable.</summary>
        public static McAddress Parse(string text, out string why)
        {
            why = null;
            if (string.IsNullOrWhiteSpace(text)) { why = "No Mission Control address is set."; return null; }
            text = text.Trim();
            if (text.IndexOfAny(new[] { '?', '#', '\\', '@' }) >= 0 || text.HasAny(char.IsWhiteSpace) || text.HasAny(char.IsControl))
            {
                why = "The Mission Control address must be just the site's address, such as https://mission.example (no path, query, user name or spaces).";
                return null;
            }
            Uri u;
            if (!Uri.TryCreate(text, UriKind.Absolute, out u)) { why = "The Mission Control address is not a valid URL."; return null; }
            if (!string.IsNullOrEmpty(u.UserInfo) || !string.IsNullOrEmpty(u.Query) || !string.IsNullOrEmpty(u.Fragment) || u.AbsolutePath != "/")
            {
                why = "The Mission Control address must be just the site's address, such as https://mission.example (no path, query, user name or spaces).";
                return null;
            }
            var a = Of(u);
            if (a == null) { why = "The Mission Control address is not a valid URL."; return null; }
            if (a.Scheme == "https") return a;
            if (a.Scheme == "http" && IsLoopbackName(a.Host)) return a;
            why = "The address must start with https:// (plain http is allowed only for localhost).";
            return null;
        }

        public static McAddress Parse(string text) { string why; return Parse(text, out why); }

        /// <summary>The canonical origin parts of any absolute http(s) URI, or null.</summary>
        public static McAddress Of(Uri u)
        {
            if (u == null || !u.IsAbsoluteUri) return null;
            string scheme = u.Scheme.ToLowerInvariant();
            if (scheme != "https" && scheme != "http") return null;
            string host;
            try { host = u.IdnHost; }
            catch (InvalidOperationException) { return null; }
            catch (UriFormatException) { return null; }
            if (string.IsNullOrEmpty(host)) return null;
            if (u.HostNameType == UriHostNameType.IPv6)
            {
                System.Net.IPAddress ip;
                if (!System.Net.IPAddress.TryParse(host.Trim('[', ']'), out ip)) return null;
                host = "[" + ip.ToString() + "]"; // one compressed form, such as [::1]
            }
            host = host.ToLowerInvariant().TrimEnd('.');
            if (host.Length == 0 || host.Length > 253) return null;
            return new McAddress { Scheme = scheme, Host = host, Port = u.Port };
        }

        static bool IsLoopbackName(string host) { return host == "localhost" || host == "127.0.0.1" || host == "[::1]"; }
    }

    static class StringExtensions
    {
        public static bool HasAny(this string s, Func<char, bool> test)
        {
            foreach (var ch in s) if (test(ch)) return true;
            return false;
        }
    }
}

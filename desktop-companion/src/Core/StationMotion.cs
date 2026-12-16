namespace MissionControlCompanion.Core
{
    internal static class StationMotion
    {
        // Move the rendered position only. The ledge and saved position never change.
        public static int FlightLift(FeedState feed, string id, bool walking, bool paused, bool reduced, long now, int size, int clearance)
        {
            if (!walking || paused || reduced || clearance <= 0 || feed.Mode != FeedMode.Live || feed.Snapshot == null) return 0;
            var work = feed.Snapshot.WorkFor(id);
            var status = feed.Snapshot.Find(id);
            if (work == null || work.State != "running" || status == null || status.Running < 1) return 0;
            return (int)System.Math.Ceiling(System.Math.Min(clearance, size * .32) *
                (.62 - .38 * System.Math.Cos(now / 740.0 + System.Array.IndexOf(Cast.Ids, id))));
        }
    }
}

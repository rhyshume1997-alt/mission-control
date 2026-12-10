using System;

namespace MissionControlCompanion.Core
{
    /// <summary>A small seeded random source (mulberry32, as the office uses), so strolling can be tested.</summary>
    public sealed class SeededRandom
    {
        uint a;
        public SeededRandom(uint seed) { a = seed; }
        public double Next()
        {
            unchecked
            {
                a += 0x6d2b79f5;
                uint t = a;
                t = (t ^ (t >> 15)) * (t | 1);
                t ^= t + (t ^ (t >> 7)) * (t | 61);
                return (t ^ (t >> 14)) / 4294967296.0;
            }
        }
    }

    /// <summary>One character's position along its strip. Pure: the caller supplies time steps and randomness.</summary>
    public sealed class Walker
    {
        public string Id;
        public double X;
        public double TargetX;
        public bool Walking;
        public bool FacingLeft;
        /// <summary>Seconds until the next stroll; counts down only while idle at rest.</summary>
        public double Restless;
        public bool Away;

        /// <summary>Strolls start every 40 to 100 seconds, quicker characters a little sooner (as in the office).</summary>
        public static double Restlessness(string id, SeededRandom rng)
        {
            double pace = Cast.WalkSpeed(id) / 1.4;
            return (40 + rng.Next() * 60) / Math.Max(0.6, pace);
        }

        /// <summary>Strip pixels per second: office tiles per second times a fixed tile width at this DPI.</summary>
        public static double Speed(string id, double scale) { return Cast.WalkSpeed(id) * 30.0 * scale; }

        /// <summary>
        /// Advances by dt seconds. canMove: the character has walk frames (or gliding stills are allowed).
        /// mayStroll: idle and allowed to wander. Characters that cannot move stay exactly at home.
        /// </summary>
        public void Step(double dt, Slot slot, bool canMove, bool mayStroll, double speed, SeededRandom rng)
        {
            if (!canMove)
            {
                X = slot.HomeX; TargetX = X; Walking = false; Away = false;
                return;
            }
            if (TargetX < slot.MinX - 0.5 || TargetX > slot.MaxX + 0.5)
            {
                // The layout changed under us (a monitor added or removed, or the DPI changed): stay inside the range.
                TargetX = Math.Min(slot.MaxX, Math.Max(slot.MinX, TargetX));
            }
            if (!mayStroll && (Away || Math.Abs(TargetX - slot.HomeX) > 0.5))
            {
                // Called back (work arrived, or strolling stopped): walk straight home with real walk frames.
                TargetX = slot.HomeX;
                Away = false;
            }
            if (Math.Abs(TargetX - X) > 0.5)
            {
                double dir = Math.Sign(TargetX - X);
                FacingLeft = dir < 0;
                Walking = true;
                double stepPx = speed * dt;
                if (Math.Abs(TargetX - X) <= stepPx) { X = TargetX; Walking = false; }
                else X += dir * stepPx;
                return;
            }
            Walking = false;
            X = TargetX;
            if (!mayStroll) return;
            Restless -= dt;
            if (Restless > 0) return;
            Restless = Restlessness(Id, rng);
            if (Away)
            {
                TargetX = slot.HomeX;
                Away = false;
            }
            else if (slot.MaxX - slot.MinX >= 8)
            {
                TargetX = slot.MinX + rng.Next() * (slot.MaxX - slot.MinX);
                Away = true;
            }
        }
    }
}

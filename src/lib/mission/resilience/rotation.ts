export type Procedure = { kind: string; label: string; intervalDays: number; steps: string[] };
/** Procedures only. Mission Control never creates, rotates or reads a credential. The owner records when they did it. */
export const procedures: Procedure[] = [
  { kind: "operator_password", label: "Operator password", intervalDays: 180, steps: ["Sign in as the operator.", "Change the password in the account settings flow or re-seed through the documented maintenance command.", "Sign out everywhere (sessions are invalidated on password change).", "Record the rotation here."] },
  { kind: "viewer_passwords", label: "Viewer passwords", intervalDays: 180, steps: ["Create a replacement viewer account.", "Hand over the new password through a private channel.", "Retire the old account.", "Record the rotation here."] },
  { kind: "collector_tokens", label: "Collector tokens", intervalDays: 365, steps: ["Enrol a replacement collector to obtain a new token.", "Update the collector's configuration on the device.", "Revoke the old collector. Revocation blocks future writes immediately.", "Record the rotation here."] },
  { kind: "backup_passphrase", label: "Backup passphrase", intervalDays: 365, steps: ["Choose a new passphrase of at least 12 characters and store it in the owner's password manager.", "Create a new encrypted backup with it and verify the backup.", "Keep the old passphrase until older backups are retired.", "Record the rotation here."] },
  { kind: "integration_credentials", label: "Integration credentials (future)", intervalDays: 90, steps: ["Create a new read-only credential in the vendor's console.", "Replace it in the integration configuration.", "Revoke the old one at the vendor.", "Record the rotation here."] },
  { kind: "tailscale_auth", label: "Tailscale auth keys (future)", intervalDays: 90, steps: ["Generate a new reusable-off, expiring auth key in the Tailscale admin console.", "Use it only to enrol a device, then let it expire.", "Review the device list and remove unknown devices.", "Record the rotation here."] },
];
export type RotationStatus = { kind: string; label: string; status: "never_recorded" | "ok" | "due" | "overdue"; lastRotatedAt: number | null; daysSince: number | null };
export function rotationStatus(records: { kind: string; at: number }[], now: number): RotationStatus[] {
  return procedures.map((p) => {
    const last = records.filter((r) => r.kind === p.kind).sort((a, b) => b.at - a.at)[0]?.at ?? null;
    if (last === null) return { kind: p.kind, label: p.label, status: "never_recorded", lastRotatedAt: null, daysSince: null };
    const days = Math.floor((now - last) / 86_400_000);
    return { kind: p.kind, label: p.label, status: days > p.intervalDays ? "overdue" : days > p.intervalDays * 0.85 ? "due" : "ok", lastRotatedAt: last, daysSince: days };
  });
}

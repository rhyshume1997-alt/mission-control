/** The filter groups shown on the page: plain names over the recorded kinds. Every kind a source can produce is in exactly one group (tested). */
export const KIND_GROUPS: { id: string; label: string; kinds: string[] }[] = [
  { id: "work", label: "Work", kinds: ["task.created", "task.started", "task.finished", "lease.started", "lease.ended", "review.started", "review.concluded", "execution.started", "execution.ended"] },
  { id: "approvals", label: "Approvals", kinds: ["approval.requested", "approval.decided"] },
  { id: "infrastructure", label: "Machines and network", kinds: ["network.outage_started", "network.outage_ended", "hardware.event", "incident.opened", "incident.event", "platform.event", "commissioning.event"] },
  { id: "security", label: "Security", kinds: ["security.incident_opened", "security.incident_resolved", "security.incident_event"] },
  { id: "backups", label: "Backups", kinds: ["backup.created", "backup.verified", "backup.rehearsed"] },
  { id: "owner", label: "Owner and business actions", kinds: ["audit.action", "business.action"] },
];

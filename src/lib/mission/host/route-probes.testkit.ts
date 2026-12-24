/**
 * Test data only: every route Mission Control serves, with each method that matters, for credential-isolation probes.
 * Sub-routers get representative paths. Used by viewer-devices.test.ts and companion-credentials.test.ts.
 */
export const everyRoute: [string, string][] = [
  ...["health", "auth/session", "state", "fleet", "hardware", "hardware/history?device=x", "hardware-policy", "office/state", "admin/backup", "viewer-devices", "workers", "workers/jobs/t-abc/logs"].map((p): [string, string] => ["GET", p]),
  ["PUT", "state"], ["POST", "auth/login"], ["POST", "auth/logout"], ["POST", "auth/preview"], ["POST", "collectors"], ["POST", "collectors/revoke"], ["POST", "telemetry"], ["POST", "heartbeat"],
  ["POST", "admin/restore"], ["POST", "admin/viewers"], ["POST", "viewer-devices"], ["POST", "viewer-devices/vd-0123456789abcdef/revoke"], ["PUT", "office/state"], ["POST", "office/state"],
  ["POST", "workers/enrolment"], ["POST", "workers/wk-abcdef/revoke"], ["POST", "workers/heartbeat"], ["POST", "workers/claim"], ["POST", "workers/jobs/log"], ["POST", "workers/jobs/checkpoint"], ["POST", "workers/jobs/complete"], ["POST", "workers/jobs/fail"], ["POST", "workers/enrol"],
  ["GET", "tablet/login"], ["POST", "tablet/login"], ["POST", "tablet/login/remove"],
  ["GET", "ai/state"], ["PUT", "ai/gates"], ["POST", "ai/actions"], ["PUT", "ai/runtimes/workstation"],
  ["GET", "agents/state"], ["PUT", "agents/gates"], ["PUT", "agents/stop"], ["PUT", "agents/mode"], ["POST", "agents/agents"], ["POST", "agents/tasks"], ["POST", "agents/dispatch"], ["POST", "agents/schedule/tick"], ["POST", "agents/handover"], ["POST", "agents/briefing"], ["PUT", "agents/actions/ac-aaaaaaaaaaaa"], ["POST", "agents/approvals"], ["POST", "agents/approvals/ap-aaaaaaaaaaaa/decide"], ["PUT", "agents/budgets"], ["POST", "agents/stop/drill"],
  ["GET", "business/state"], ["GET", "business/workspaces/rdh/data"], ["PUT", "business/workspaces/rdh/integrations/github"], ["POST", "business/workspaces/rdh/actions"], ["POST", "business/transfer"],
  ["GET", "commissioning/state"], ["POST", "commissioning/steps/install/signoff"], ["POST", "commissioning/measurements"], ["POST", "commissioning/env"],
  ["GET", "release/state"], ["POST", "release/commissioning/hardware/approve"],
  ["GET", "resilience/state"], ["POST", "resilience/backups"], ["POST", "resilience/maintenance"], ["PUT", "resilience/wake/gate"], ["POST", "resilience/rotation/operator_password"],
  ["GET", "network/snapshot"], ["GET", "network/settings"], ["PUT", "network/settings"], ["POST", "network/reports"], ["POST", "network/speed-admission"], ["GET", "network/collector-policy"], ["GET", "network/demo"],
  ["GET", "platform/modules"], ["PUT", "platform/modules/agents"], ["GET", "platform/notifications"], ["GET", "platform/approvals"], ["POST", "platform/approvals"], ["GET", "platform/integrations"], ["GET", "platform/resources"], ["POST", "platform/measure"], ["POST", "platform/fixture"],
  ["GET", "ozo/status"], ["GET", "ozo/conversations"], ["POST", "ozo/conversations"], ["POST", "ozo/generate"], ["POST", "ozo/cancel"], ["GET", "ozo/memories"], ["PUT", "ozo/memory-settings"], ["GET", "ozo/models"],
  ["GET", "workspace/chats"], ["POST", "workspace/chats"], ["GET", "workspace/projects"], ["POST", "workspace/projects"], ["GET", "workspace/memories"], ["POST", "workspace/memories"], ["GET", "workspace/missions"], ["POST", "workspace/missions"], ["GET", "workspace/executions"], ["POST", "workspace/executions"], ["GET", "workspace/connections"], ["PUT", "workspace/connections/anthropic/key"], ["POST", "workspace/imports"], ["GET", "workspace/artefacts"], ["GET", "workspace/models"], ["GET", "workspace/handoffs"],
  ["DELETE", "workspace/chats/c-aaaaaaaa"], ["DELETE", "viewer-devices/vd-0123456789abcdef"], ["PATCH", "state"],
  ["GET", "companion-credentials"], ["POST", "companion-credentials"], ["POST", "companion-credentials/cc-0123456789abcdef/rotate"], ["POST", "companion-credentials/cc-0123456789abcdef/revoke"],
  ["GET", "companion/session"], ["GET", "companion/approvals"], ["POST", "companion/approvals/ap-aaaaaaaaaaaa/decide"], ["GET", "companion/ozo/status"], ["GET", "companion/ozo/conversations"], ["POST", "companion/ozo/conversations"], ["GET", "companion/ozo/memories"], ["GET", "office/companion"],
];

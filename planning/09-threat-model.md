# Threat model

Scope: the private tailnet deployment described in v0.1.0, plus the adapters in this plan. Out of scope: attacking the household, other tenants, or customer production systems. Those are not connected.

## Assets

The SQLite file, password and token hashes, integration secrets, conversations, business documents, backup repositories, and the ability to change a smart-home or inverter device.

## Actors

- You, the operator, on a trusted device.
- A viewer on a shared tablet.
- A stolen phone that is still on the tailnet.
- A malicious document or web page placed in front of the assistant.
- A compromised collector host.
- A bug that treats simulated data as live.

## Abuse cases

| Case | What v0.1.0 already does | What must remain true |
| --- | --- | --- |
| Stolen cookie | 12-hour expiry, Secure on HTTPS, sign-out on restore | Tailnet required. Tablet site data cleared if the device is shared |
| Login spray from an allowed peer | Process-wide limit, one replica | Do not key the limit off a spoofed forwarded IP |
| Collector token leak | Hash, revoke, no command channel | New adapters do not reuse collector tokens |
| Routine restore of an old database | Keeps current revocations and accounts | Disaster recovery still revokes restored collectors before Serve is reopened |
| Prompt injection in a PDF | Not applicable yet | Tool runner ignores instructions inside documents |
| Silent cloud upload | No model client | `local_only` is enforced outside the model |
| Inverter or plug misuse | No such client | No write path in the first energy releases |
| DNS filter takes the house offline | Not installed | Router keeps a resolver that does not depend on the laptop |
| Public exposure | Loopback plus Serve | No Funnel, no port map, no "temporary" forward |
| Backup is the only copy and it is encrypted with a lost key | Documented, not yet rehearsed | Key stored outside the Lenovo before the first real archive |
| Malicious model file | No downloader | Approval, checksum, and a disk check |

## Residual risk at v0.1.0

The handover already states these. They are still true: one replica, in-memory login limits, browser cache after sign-out, community Node dependencies, and no proof yet on the physical machines.

Commissioning does not close this document. It adds evidence next to each row.

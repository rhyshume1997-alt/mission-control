# Draft plan for n8n on the homelab

This proposal covers an isolated, fixture-only pilot. Installation, editor access and integration each require review before rollout. The standalone [Compose draft](compose.draft.yml) uses the existing image pin, a separate volume and an internal Docker network. It publishes no host ports and has no route to the LAN, tailnet or internet through that network. It is outside the existing installer and uses an explicit Compose profile.

## Mission Control owns approvals

Keep the existing [read-only n8n integration](../../../docs/N8N.md) disabled for the pilot. Its API access, if approved later, is limited to reading workflow and execution metadata. It provides no route for approval decisions or workflow execution.

Treat workflow output as evidence for a proposal. An authorised operator records the exact action and target in Mission Control and reviews it there. During the pilot, any separately approved real action is performed through the existing authorised process. Give n8n no Mission Control credentials, downstream write credentials, deployment keys or Docker socket access.

Any later proposal for automated execution needs its own design and approval. Require Mission Control to authorise and dispatch the exact approved action server-side. Bind the approval to the workspace, target and payload, expire it, and make dispatch idempotent. Missing, pending, rejected, expired or mismatched approval must prevent execution. Record the approver, proposal and outcome in Mission Control's audit trail.

## Review and rollout

1. Review the pinned image and host isolation. Confirm the homelab Docker host is trusted and that the image's service UID is isolated from normal host users, for example through user namespace remapping. Review the private editor access design separately before enabling access. Keep host port publication, public proxies, Funnel and router forwarding out of the design.
2. After approval, provision a dedicated encryption key through the homelab secret store. Keep it out of Git and Compose output. Back up the data volume and keep the encryption key separately. Rehearse restoration into an isolated volume before storing real data.
3. In an authorised pilot, verify container health and isolation, including denied access to downstream systems and no published host ports. Use a manually run fixture without network, file or code nodes. Check that a run can produce a proposal without performing the proposed action.
4. Consider read-only monitoring separately. If approved, keep the existing method and endpoint allowlist and use a dedicated key scoped to workflow and execution reads. If those scopes are unavailable, leave monitoring disabled. Before any future write-capable integration, verify that rejected requests, altered payloads and retries cause no unauthorised side effects.
5. To roll back an approved pilot, stop the standalone project, revoke any separately issued credentials and remove any private access added during the pilot. Retain the volume and key for recovery under the agreed retention policy.

## Static validation

From the repository root in PowerShell, use a disposable value and quiet validation. This parses the Compose model without pulling or starting an image.

~~~powershell
$env:N8N_ENCRYPTION_KEY = 'validation-only'
docker compose -f deploy/homelab/n8n/compose.draft.yml --profile draft config --quiet
Remove-Item Env:N8N_ENCRYPTION_KEY
~~~

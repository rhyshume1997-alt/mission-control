# Isolated n8n pilot for owner review

This is a draft for an offline check with a fresh, empty data volume. Nothing in the installer selects this file. Keep the usual n8n service and Mission Control integration separate and disabled for the pilot. The only permitted workflow nodes are Manual Trigger and Edit Fields. There is no email, publishing, messaging, webhook, command, code or HTTP node.

[Docker's none network](https://docs.docker.com/engine/network/drivers/none/) leaves only loopback. The editor has no published port. The [node allowlist](https://docs.n8n.io/hosting/configuration/environment-variables/nodes/) is a second restriction. Do not add a proxy, network, host mount, socket, real data or service credentials. The health check runs inside the container.

## Approval boundary

Record the exact pilot scope and obtain owner approval in Mission Control before installation. n8n must never receive a Mission Control session or decide, submit or dispatch work. A manual example may only format invented fields into a labelled proposal. It must never send it. Any real action needs its own review and approval in Mission Control and must be performed outside this pilot. A rejected, expired or changed proposal authorises nothing.

## Owner installation after approval

1. Check the pinned image digest against the approved image. Use a trusted Docker host with user namespace isolation and a new project volume. Stop if a previous volume exists. Review image availability separately before going offline.
2. From the repository root on the approved host, have the secret manager supply a dedicated local encryption value as N8N_ENCRYPTION_KEY to the process. This is for local storage only. Never print it or paste it into a command. Keep it separately for recovery.
3. Run the commands below only after approval. The first command validates without starting anything. The second requires the approved image to be present locally. Do not run the general installer.

```sh
pilot() {
  docker compose -f deploy/homelab/n8n/compose.draft.yml --profile draft "$@"
}
pilot config --quiet &&
pilot up -d --pull never --no-build n8n
pilot ps
docker inspect --format '{{.HostConfig.NetworkMode}} {{json .HostConfig.PortBindings}}' "$(pilot ps -q n8n)"
```

4. Require a healthy container, network mode `none` and no port bindings. If these checks fail, stop immediately. Check that no host credentials or existing data are mounted. Keep editor access disabled. Any future fixture import, editor access or monitoring requires a separate review. Do not connect real accounts.
5. Run `pilot down` to stop and remove the standalone container. Retain the isolated volume and its encryption value under the agreed retention policy. Do not reuse the volume for a connected service.

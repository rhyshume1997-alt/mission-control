# Deploy

For the Lenovo IdeaPad 3 running Ubuntu Server, 8GB RAM.

```sh
export MC_OPERATOR_PASSWORD='choose-a-long-password'
docker compose -f deploy/docker-compose.yml up -d --build
```

- Image: Node 22, Nitro `node-server`, about a 768MB memory cap
- Port: `127.0.0.1:8080` only
- Volume: `mission-data` mounted at `/data`
- Preview sessions are refused
- The Docker socket is not mounted
- Collectors are not services in this file. Run them on the host

Copy a backup off the volume with `docker compose -f deploy/docker-compose.yml exec` only after you have a password, or run `scripts/mc-maintenance.mjs` against a copy of `mission.sqlite`.

Do not publish the image or open the port on the router.

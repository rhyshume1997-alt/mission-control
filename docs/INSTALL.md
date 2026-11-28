# Install

Do not publish port 8080. Prefer Tailscale or an SSH tunnel. No router port forward.

## Development

Node.js 22.

```sh
npm install
export MC_PREVIEW_SESSION=1
export MC_DATA_DIR="$PWD/data"
npm run dev
```

The preview flag signs the browser in locally. Do not use it on the server.

## Ubuntu Server on the Lenovo

Docker, 768MB limit, loopback only:

```sh
export MC_OPERATOR_PASSWORD='choose-a-long-password'
docker compose -f deploy/docker-compose.yml up -d --build
```

Native Node uses less memory. Build with `NITRO_PRESET=node-server`, then:

```sh
export MC_OPERATOR_PASSWORD='choose-a-long-password'
export MC_PREVIEW_SESSION=0
export MC_DATA_DIR=/var/lib/mission-control
export HOST=0.0.0.0
export PORT=8080
node .output/server/index.mjs
```

Run as a dedicated user. The Ubuntu collector is a separate process on the host so it can read `/proc`. Do not put it in the dashboard container, and do not mount the Docker socket into that container.

## Windows workstation

The dashboard does not have to run here. To report hardware, issue a token under Fleet, copy `collectors/collector.json.example` to `collector.json`, and run:

```sh
python collectors\windows_collector.py --once
```

`nvidia-smi` must be on `PATH` for GPU temperature, utilisation, power, and VRAM. If it is missing, those fields stay empty. CPU temperature is not reported by this collector.

## Tablet

Galaxy Tab A8, landscape. Open `/tablet`. Install it with the browser or Fully Kiosk. The panel polls the server at the refresh interval saved in Settings. It can stay on when the Windows desktop is off, because the data comes from the Lenovo. If the Lenovo is also off, the last profile cached in the browser remains and live numbers are not invented.

## iPhone

Use the same private address after Tailscale exists.

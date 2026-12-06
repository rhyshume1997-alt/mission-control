# Ozo relay: model-backed Ozo replies from the desktop

Ozo answers with a model running on the desktop. Mission Control (on the Lenovo) talks to it only through
a small relay that needs both sides to show a certificate from Ozo's own private authority (mutual TLS).

The relay is [Caddy](https://caddyserver.com) (free, Apache-2.0). It forwards only the four calls Ozo
makes to Ollama:
- `GET /api/version`
- `GET /api/tags`
- `POST /api/show`
- `POST /api/chat`

Everything else is answered 404. That includes pulling, deleting, creating or copying models, `generate`,
`embed`, and the OpenAI-style `/v1` API. Ollama itself stays on 127.0.0.1.

Each allowed call is rewritten to its exact path before it is forwarded, so Ollama never sees another
spelling of it.

The relay does not look at which model a request names. Two things keep Ozo on local models:
- the `MC_OZO_MODELS` allow-list (name and digest);
- not signing this PC's Ollama in to cloud models.

Ozo stays read-only. He has no tools, and the model only sees his system prompt, the conversation and the
memories you choose for that conversation.

```
Lenovo (Docker)                         Desktop
Mission Control ──mTLS :443 over Tailscale──▶ Caddy relay ──▶ Ollama 127.0.0.1:11434
  pins the relay's certificate                checks Mission Control's client certificate
```

## What was tested (5 December 2026, desktop)

**Unit tests (`src/lib/mission/host/ozo-mtls.test.ts`)** run Ozo's real transport against a real TLS server, using keys made at run time. They check:
- only approved models are listed;
- a different Ollama release offers no models;
- a wrong certificate pin, a wrong server name, a client certificate from another authority and an unavailable endpoint are all refused.

**End to end on this PC:**
- Ozo's transport went through the relay on a test port to the real Ollama.
- The relay listed `qwen2.5-coder:14b` and Ozo answered in character. The first reply took about 51 s, mostly loading the model.
- With no client certificate, the connection was refused.
- With a certificate not made for client use, the connection was refused.
- With the right certificate, 13 forbidden calls all got 404, and a 2 MB body got 413.
- Odd spellings (`/API/TAGS`, `/api//tags`, `/api/pull/../chat`) reached Ollama only as the exact allowed paths.

**Not yet run:**
- The relay on the Tailscale address on port 443.
- The firewall rule.
- The Lenovo side.

All three need the owner (see the steps below).

## Turning it on

You need:
- your Windows administrator approval (for one firewall rule);
- `sudo` on the Lenovo.

Steps 1–3 are on the desktop, in PowerShell from the Mission Control checkout.

**1. Create the certificates (once):**

```powershell
.\deploy\ozo-relay\new-ozo-certs.ps1
```

It prints `MC_OZO_HOST` and `MC_OZO_CERT_SHA256`; keep both for step 5. The files go in
`%LOCALAPPDATA%\OzoRelay`, which only you and SYSTEM can read. Private keys are never printed.

**2. Allow only the Lenovo to reach the relay.** Run this in an **administrator** PowerShell:

```powershell
New-NetFirewallRule -DisplayName "Ozo relay (Lenovo only)" -Direction Inbound -Protocol TCP -LocalPort 443 -LocalAddress (tailscale ip -4) -RemoteAddress 100.78.237.15 -Action Allow
```

If you use Tailscale access rules, also allow only `homelab` to reach this desktop on port 443.

**3. Start the relay:**

```powershell
.\deploy\ozo-relay\start-ozo-relay.ps1 -Bind (tailscale ip -4)
```

It refuses to listen on a public address. To start it at log-on, add a scheduled task that runs the same
command, the way the collector does.

**4. Copy the three Lenovo files across, then remove them from the desktop:**

```powershell
scp "$env:LOCALAPPDATA\OzoRelay\for-lenovo\*" rhys@homelab:ozo-tls/
Remove-Item -Recurse "$env:LOCALAPPDATA\OzoRelay\for-lenovo"
```

(Create `~/ozo-tls` on the Lenovo first with `mkdir -m 700 ~/ozo-tls`.)

Then, on the Lenovo:

```bash
sudo install -d -m 700 -o 1000 -g 1000 /etc/mission-control/ozo-tls
sudo install -m 600 -o 1000 -g 1000 ~/ozo-tls/ca.crt ~/ozo-tls/client.crt ~/ozo-tls/client.key /etc/mission-control/ozo-tls/
rm -rf ~/ozo-tls
```

**5. Add the settings to `/etc/mission-control/mc.env`:**

```
MC_OZO_INFERENCE=1
MC_OZO_HOST=ozo.home.internal
MC_OZO_IPV4=<the desktop's Tailscale IPv4 address>
MC_OZO_CERT_SHA256=<from step 1>
MC_OZO_OLLAMA_VERSION=0.40.21
MC_OZO_MODELS=[{"name":"qwen2.5-coder:14b","digest":"<digest from: ollama list / GET /api/tags>"}]
```

**6. Redeploy with the certificate directory:**

```bash
cd /home/rhys/mission-control
sudo MC_ENV_FILE=/etc/mission-control/mc.env MC_OZO_TLS_HOST_DIR=/etc/mission-control/ozo-tls MC_DRY_RUN=1 ./deploy/install-host.sh
sudo MC_ENV_FILE=/etc/mission-control/mc.env MC_OZO_TLS_HOST_DIR=/etc/mission-control/ozo-tls ./deploy/install-host.sh
```

The dry run must show `MC_OZO_INFERENCE: "1"`. Then open Ozo and pick the model.

## Turning it off

Any one of these is enough:
- Set `MC_OZO_PAUSED=1` and redeploy. This closes Ozo to new questions.
- Set `MC_OZO_INFERENCE=0` and redeploy.
- Stop the relay.

Saved conversations stay readable.

## Notes

- **Where settings live.** `MC_OZO_TLS_HOST_DIR` is read from the shell that runs `install-host.sh`, not from `mc.env`. All the other `MC_OZO_*` settings live in `mc.env`. The installer refuses an exported shell variable that differs from the file.

- **Ollama updates.** When Ollama updates, change `MC_OZO_OLLAMA_VERSION` to match. Until then Ozo offers no models. This is deliberate.
- **Speed.** Ozo keeps the model loaded for 5 minutes after a reply (`keep_alive: "5m"`, your decision on 6 December 2026). The first reply waits for the model to load, about 50 seconds; follow-ups within 5 minutes start quickly. Ollama frees the memory 5 minutes after the last reply.
- **Expiry.** The certificates last 397 days. To reissue, move `%LOCALAPPDATA%\OzoRelay` aside and repeat steps 1, 4 and 6.

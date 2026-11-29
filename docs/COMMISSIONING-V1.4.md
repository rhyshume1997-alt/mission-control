# v1.4 Commissioning runbook: Lenovo host and RTX 5080 desktop

This is a supervised sequence **you** carry out. Mission Control does not install anything, change any setting, open any port, modify any device or start any workload on its own. It reads its own evidence, tells you whether each step is verified, and records your sign-off at **Settings, Open the commissioning sequence** (`/commissioning`). A sign-off is a record. It switches nothing on.

Do the steps in order. Stop at the first step that fails and fix it before continuing; each later step depends on the earlier ones.

## Before you start
- Verify the release archive: `sha256sum -c SHA256SUMS` (docs/INSTALL-UBUNTU.md).
- Decide the private address you will use (the Tailscale design is in docs/RECOVERY-V0.9.md). Never expose the dashboard publicly.
- Have your password manager open: you will store the backup passphrase and any credential files there.
- Keep every capability off until its step. The settings generator on the commissioning page produces the environment lines for each stage; apply them yourself and restart.

## The eleven steps
1. **Installation verification (Lenovo).** Pass: all migrations applied, no critical configuration finding, database integrity check ok, data directory private (mode 0700), production mode, disk not low. If it fails: read the finding; the usual causes are preview or simulation flags left on, or a data directory readable by other users.
2. **Private connectivity (Lenovo and desktop).** Pass: `MC_PUBLIC_ORIGIN` is https, this request arrived on it, cookies are Secure, and you attest that the address does not load from a device outside your tailnet (test from a phone on mobile data with Tailscale off).
3. **Collector enrolment.** Pass: an Ubuntu collector (Lenovo) and a Windows collector (desktop) each reported within five minutes. Use `--once` first. A revoked or silent collector does not count.
4. **Ollama configuration (desktop).** You install Ollama and the models yourself. Bind `OLLAMA_HOST` to the desktop's private address, set `OLLAMA_NUM_PARALLEL=1` and `OLLAMA_MAX_LOADED_MODELS=1` for a 16 GB card, restart Ollama, and allow only the Lenovo through the desktop firewall (your change). Add the runtime in AI Models, open the inspect gate, set `MC_AI_RUNTIME_LIVE=1`. Pass: a fresh reachable snapshot with models listed. Install your Qwen and DeepSeek models independently; they appear from the runtime's own report.
5. **Hardware evidence validation (desktop).** Enable the hardware module in the desktop collector configuration (`MC_HARDWARE_COLLECTOR=1`), list the collector in `MC_HARDWARE_COLLECTORS` and set `MC_HARDWARE_LIVE=1`. If more than one device reports VRAM, name the desktop with `MC_AI_HARDWARE_DEVICE`. Pass: current same-sample VRAM total and used, free RAM, one unambiguous device, and your attestation that the figures match Task Manager or `nvidia-smi`.
6. **Local inference test.** Set `MC_AI_ACTIONS_LIVE=1`, open the inference gate, run one short generation on a model that fits. Pass: a generation with runtime-reported timings and positive tokens per second.
7. **First real agent task.** Set `MC_AGENTS_LIVE=1`, open the register, schedule and execute gates, approve a small token budget, create a task from a template routed to the local model, run it, read the output critically and accept or reject it. Pass: a successful local run and one accepted output.
8. **Backup and recovery validation.** Create an encrypted backup, verify it with the passphrase (deep verification), rehearse a restore, copy the file to a second device or NAS and compare its SHA-256 with the inventory. Pass: encrypted backup, deep verification, rehearsal, and your attestation of the off-host copy.
9. **Tablet and iPhone access.** Install Tailscale on each from its official store, open the dashboard address, sign in (use a viewer account where the device is shared), add the iPhone page to the Home Screen, and open the Tablet Controls view. Pass: a recorded iPhone sighting and a tablet sighting, and your attestation that you signed out of devices you will not keep. Only the fact that an iPhone or tablet signed in is recorded, never the full user agent.
10. **Resource consumption measurements.** While a real generation runs, press **Capture measurements** at the start and near the end. A capture records: Mission Control's memory and processor time, database and write-ahead log size, free disk, the GPU and system readings from current hardware evidence (as read), GPU memory, the most recent generation's measured speed and load time, and how many tasks are running. Missing evidence is recorded as missing. Review the numbers against limits you choose before leaving it unattended.
11. **Emergency stop verification.** Run the drill, ideally while a task is running and while watching GPU use on the desktop. It engages the real global stop, checks that unfinished work is cancelled and any in-flight generation aborted, that new claims are refused, that the stop persisted, then releases it, and records the time it took. Also locate **Global stop** on the tablet Controls view and press it once.

## After the sequence
Every sign-off complete means the **path** is proven, not that anything is commissioned. Commission capabilities one at a time from Settings (the register lists each prerequisite). Keep one step of margin: leave the agent execute gate closed overnight until you have watched a full day.

## If something goes wrong
Press Global stop; open an incident (Backups page); check Security events; restore from the newest rehearsed backup (docs/RECOVERY-V0.9.md). Revoke a step's sign-off if the facts change.

## What this does not do
It does not verify the internet-side exposure of your address, your firewall rules, or what is physically attached to the desktop: those are your attestations. It does not measure electricity at the wall. It does not start Ollama, load a model, or change any setting on any device.

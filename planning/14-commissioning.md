# Commissioning questionnaire

Write the answers into a private note. Do not commit serial numbers, tokens, or tariffs if this repository is ever shared. Unknown is an acceptable answer.

## Desktop

- Exact CPU, RAM, and each disk size and type.
- Monitor models, once they arrive.
- Is `nvidia-smi` installed, and what name and VRAM does it print?
- Does any sensor report CPU temperature? If not, leave it null.
- Where should Ollama listen, and will it bind to the tailnet address or to localhost plus a Serve or SSH tunnel?

## Lenovo

- Is Ubuntu Server 24.04 installed?
- `free -h`, `df -h`, and whether the RAM is soldered.
- Is the lid, sleep, and battery policy suitable for always-on, or is a UPS required first?
- Tailscale hostname and whether Serve is already pointed at 127.0.0.1:8080.

## Network

- Measured Wi-Fi download, upload, latency, at the office desk, at a quiet hour.
- Can a cable reach the desk later, or only mesh?
- Which DNS servers does the Hyperhub use today?
- Is any port already forwarded? The target is none.

## Solar and electricity

- Inverter brand and model, as printed on the unit.
- Panel capacity in kW, from the installation paperwork.
- Battery: yes, no, or unknown. If yes, capacity in kWh.
- Who supplies import, and the unit rate, standing charge, and whether it varies by time.
- Export: supplier, scheme, and unit rate. Do not guess Smart Export Guarantee.
- Is there a vendor app or a local web page on the inverter?
- Any clamp meter or smart meter CAD already in the house?

## Home

- List devices you actually own. Do not list devices you might buy.
- Any Zigbee, Thread, or Matter hub already present?
- Cameras or locks: yes or no. If yes, they stay out of the first routines.

## Storage and backup

- Is the 2 TB disk purchased?
- Where will the off-site copy live?
- Where is the restore-key envelope, physically?

## Business

- Which sites should be checked, by URL only.
- Which GitHub repositories are in scope, and who can mint a read-only token.
- Confirm that no customer database will be attached in the next release.

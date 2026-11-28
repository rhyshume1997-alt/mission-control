# Interface

Keep the v0.1.0 tokens: background `#0b1018`, surface `#121924`, text `#e7edf4`, muted `#93a0b3`, accent `#8fb4d4`, ok `#7dba9e`, warn `#c6a36a`. IBM Plex Sans and Plex Mono stay. Light mode stays. Compact density is a setting for the 4K pair, not the default on the tablet.

The concepts below are drawings. Every number on them is an example or an explicit unavailable state. They are not the production UI and they are not measurements.

## Desktop

Two 4K panels can split "today" and a detail page. The rail uses the groups in [02-target-architecture.md](02-target-architecture.md). Healthy widgets collapse to one line. Exceptions stay open.

![Example overview](concepts/overview.jpg)

## Solar

The flow is a diagram, not a decoration. Unavailable stays unavailable. Battery is omitted until confirmed.

![Example solar](concepts/solar.jpg)

## Ozo

The default label is Ozo. Offline local inference is a first-class state. The privacy chip is `local only` unless you change it for that conversation. The mark and its four motions are in [design/ozo.md](design/ozo.md).

![Example Ozo conversation](concepts/assistant.jpg)

## Tablet

1920×1200 landscape. Large targets. Optional rotation among Overview, Energy, Fleet, and Approvals, with a dwell time you set. Screen sleep and a night schedule exist so the panel does not burn the Tab A8 battery for a dashboard nobody is watching. The v0.1.0 tablet route remains the starting point.

![Example tablet](concepts/tablet.jpg)

## Phone

Status, notifications, approvals, and a single conversation. Not the desktop grid reduced until it overflows. The v0.1.0 390-wide layout already scrolls wide tables inside the fleet panel. New tables follow that pattern.

## Empty, stale, and wrong

Empty: "Not configured" plus the one setting that would configure it. Stale: timestamp and the word stale. Error: the adapter name and the last success. Simulated: the existing demonstration banner, never in Actual mode.

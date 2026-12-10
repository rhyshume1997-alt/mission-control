"""Check the reviewed Sysmon configuration against the schema of a pinned Sysmon version.

Sysmon prints its schema with `Sysmon64.exe -s`: a banner, then an XML manifest whose <manifest> element carries
`schemaversion` and `binaryversion`, and whose <event> elements carry `value` (the event ID) and, for filterable
events, `rulename` (the tag a configuration uses). This script reads either that output or the event-tag fixture in
deploy/sysmon/ and checks that:

  - every filter element in the configuration (the children of each RuleGroup) is a known rulename;
  - the configuration's schemaversion is not newer than the schema's;
  - the configuration records only the events Sys reads (3 and 6), with event 1 (process creation) off.

It reads files only. It does not run, install or download Sysmon.

    python sysmon_schema_check.py <sysmon -s output or fixture> [config.xml]
    python sysmon_schema_check.py <sysmon -s output> --write-fixture <fixture path>
"""
from __future__ import annotations

import sys
import xml.etree.ElementTree as ET
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CONFIG = ROOT / "deploy" / "sysmon" / "sysmon-config.xml"
FIXTURE = ROOT / "deploy" / "sysmon" / "sysmon-schema-4.90.events.txt"
# The only events the reviewed configuration may record. Event 1 is opt-in by the owner (docs/SYSMON.md).
RECORDED = {"NetworkConnect", "DriverLoad"}
OPT_IN = {"ProcessCreate"}


class SchemaError(ValueError):
    pass


def _version(text: str) -> tuple[int, ...]:
    try:
        return tuple(int(p) for p in text.strip().split("."))
    except ValueError as e:
        raise SchemaError(f"not a version: {text!r}") from e


def _decode(raw: bytes) -> str:
    """`sysmon -s > file` in Windows PowerShell 5.1 writes UTF-16; elsewhere it is UTF-8 or the console code page."""
    if raw[:2] in (b"\xff\xfe", b"\xfe\xff"):
        return raw.decode("utf-16")
    return raw.decode("utf-8-sig", errors="replace")


def read_schema(path: Path) -> dict:
    """Returns {"schemaversion", "binaryversion", "source", "events": {id: rulename or None}}."""
    text = _decode(path.read_bytes())
    start = text.find("<manifest")
    if start >= 0:
        try:
            root = ET.fromstring(text[start:text.rindex("</manifest>") + len("</manifest>")])
        except (ValueError, ET.ParseError) as e:
            raise SchemaError(f"the schema XML did not parse: {e}") from e
        events = {}
        for e in root.iter("event"):
            value = e.get("value")
            if value is None or not value.isdigit():
                raise SchemaError("an event has no numeric value")
            events[int(value)] = e.get("rulename") or None
        if not events:
            raise SchemaError("the schema lists no events")
        return {"schemaversion": root.get("schemaversion") or "", "binaryversion": root.get("binaryversion") or "",
                "source": "sysmon -s", "events": events}
    meta, events = {}, {}
    for line in text.splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        key, _, value = line.partition(" ")
        if key.isdigit():
            events[int(key)] = None if value.strip() == "-" else value.strip()
        else:
            meta[key] = value.strip()
    if not events or "schemaversion" not in meta:
        raise SchemaError("neither `sysmon -s` output nor an event-tag fixture")
    return {"schemaversion": meta["schemaversion"], "binaryversion": meta.get("binaryversion", ""),
            "source": meta.get("source", "fixture"), "events": events}


def fixture_text(schema: dict) -> str:
    lines = [f"# Sysmon schema {schema['schemaversion']}: event IDs and configuration tags, from `sysmon -s` output.",
             f"schemaversion {schema['schemaversion']}", f"binaryversion {schema['binaryversion']}",
             f"source {schema['source']}"]
    lines += [f"{k} {v or '-'}" for k, v in sorted(schema["events"].items())]
    return "\n".join(lines) + "\n"


def check(schema: dict, config: Path = CONFIG) -> list[str]:
    """Problems with the configuration against the schema; an empty list means it passes."""
    problems = []
    root = ET.parse(config).getroot()
    if root.tag != "Sysmon":
        return ["the configuration's root element is not <Sysmon>"]
    declared = root.get("schemaversion") or ""
    if not declared:
        problems.append("the configuration declares no schemaversion")
    elif _version(declared) > _version(schema["schemaversion"]):
        problems.append(f"the configuration declares schema {declared}, newer than this Sysmon's {schema['schemaversion']}")
    tags = {v for v in schema["events"].values() if v}
    filtering = root.find("EventFiltering")
    if filtering is None:
        return problems + ["the configuration has no <EventFiltering>"]
    for group in filtering:
        if group.tag != "RuleGroup":
            problems.append(f"<{group.tag}> directly under <EventFiltering>; only RuleGroup is expected")
            continue
        for element in group:
            if element.tag not in tags:
                problems.append(f"<{element.tag}> is not an event tag in schema {schema['schemaversion']}")
                continue
            records = element.get("onmatch") == "exclude" or len(element) > 0
            if records and element.tag not in RECORDED:
                problems.append(f"<{element.tag}> records events, but only {sorted(RECORDED)} may"
                                + (" without the owner opting in" if element.tag in OPT_IN else ""))
    return problems


def main(argv: list[str]) -> int:
    if not argv or argv[0] in ("-h", "--help"):
        print(__doc__)
        return 2
    try:
        schema = read_schema(Path(argv[0]))
        if len(argv) == 3 and argv[1] == "--write-fixture":
            Path(argv[2]).write_text(fixture_text(schema), encoding="utf-8")
            print(f"wrote {argv[2]} (schema {schema['schemaversion']}, Sysmon {schema['binaryversion']})")
            return 0
        problems = check(schema, Path(argv[1]) if len(argv) > 1 else CONFIG)
    except (OSError, SchemaError, ET.ParseError) as e:
        print(f"could not check: {e}")
        return 2
    print(f"schema {schema['schemaversion']} ({schema['source']}, Sysmon {schema['binaryversion'] or 'unknown'})")
    for p in problems:
        print(f"PROBLEM: {p}")
    print("ok" if not problems else f"{len(problems)} problem(s)")
    return 0 if not problems else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))

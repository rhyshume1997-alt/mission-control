# Mission Control Animation Handover v0.2 (stored unchanged)

Supplied by the owner on 7 December 2026, made with ChatGPT in the owner's "Character Animation Direction" chat. ChatGPT
could not offer the 60 MB ZIP as one download, so it was sent as eight parts (`Animations.part00` to `part07`). The
parts were joined in numerical order on the desktop.

| Check | Result |
|---|---|
| Rejoined ZIP size | 60,174,529 bytes (as stated by the owner) |
| Rejoined ZIP SHA-256 | `9ece1859bc1d76a94cced226a98bb548ae4b7ae698271daaa2267dfad89e0b5e` |
| ZIP integrity (`zipfile.testzip`) | OK; 328 files, no unsafe paths |
| Pack's own `SHA256SUMS.txt` | 327 of 327 match after extraction |

`pack/` is the archive's single top folder, byte for byte (`.gitattributes` turns off line-ending conversion here, so
`sha256sum -c pack/SHA256SUMS.txt` run inside `pack/` keeps passing). Nothing in it was edited. Read `pack/README.md`
for the contents and the integration contract.

`pack/Extract Sprite Sheet.py` is kept as part of the record. It has not been run, and the app never runs it.

Runtime use: the office and the desktop companion load copies of the atlases and manifest from a versioned folder under
`public/characters/`, never from here. Status: provisional art for Ozo and Claude, awaiting the owner's look in a
running office; the other characters have idle art only (see the pack's README).

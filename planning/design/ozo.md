# Ozo

Mission Control is the platform. Ozo is the assistant inside it.

The default display name is Ozo: capital O, lowercase zo. A setting may replace the label. The mark does not change with the label, and the platform name never follows it.

Ozo is how you reach local models, the knowledge spaces, and, later, read-only answers about energy, the home, the businesses, and automations. It does not start those actions. An approved task is the only thing that may show the executing motion.

Ozo brings the platform’s capabilities together as they become available:
local AI, personal knowledge, home energy, smart home controls, business
operations, and automations. Each capability keeps its own permissions and
availability. Motion communicates state and never grants permission.

The broken ring is the navigation icon and the emblem on his chest. His permanent character is the approved ninja in [ozo/reference/ozo-approved.png](ozo/reference/ozo-approved.png). Personality, poses, and when they play are in [ozo-personality.md](ozo-personality.md), [ozo-character.md](ozo-character.md), and [ozo-behaviour.md](ozo-behaviour.md).

## Where the name appears

Use the configured label, which defaults to Ozo, in the rail, the page title, the empty conversation, notifications that Ozo raised, and approval rows Ozo requested. Use "Mission Control" for the product, the database, the collector, and the host.

Do not write the name in capitals. Do not build a second wordmark.

## Mark

The mark is a broken ring and one node. It is not a face, a letter Z, or a robot.

[ozo-mark.svg](ozo-mark.svg) uses `currentColor`. On the dark theme that color is `#8fb4d4`. On the light theme it is `#2c5274`. Sizes are 16, 20, and 28. Below 16, use the ring only and drop the node.

The node sits just outside the gap, at the upper right. It is the part that moves between states. The ring's gap is about 50 degrees, opening toward that node.

## Motion

Four states, plus idle. All of them are quiet. None of them bounce, shake, or flash the page.

Open [ozo-motion.html](ozo-motion.html) in a browser to see the timings. It is a specimen, not an application route.

| State | What moves | When it is allowed |
| --- | --- | --- |
| Idle | The node rests. No loop. | Ozo is on screen and nothing is happening. |
| Listening | The gap travels once around the ring in 2.4s. The node stays put. | The microphone is actually open. |
| Thinking | The gap travels in 1.2s and the node opacity moves between 0.45 and 1. | A local model has been asked and has not answered. |
| Responding | A second, lighter arc draws along the ring while tokens arrive, then fades in 0.3s. | Streaming text is on screen. |
| Executing | The ring shifts to `#7dba9e` and the gap makes one 1.8s lap. The caption reads "Executing approved action". | An approval hash for this exact action has been accepted. |

If the desktop is offline, Ozo shows the idle mark and the sentence "Local inference is offline." It does not play thinking, and it does not send the prompt elsewhere.

`prefers-reduced-motion: reduce` freezes every state on the idle frame. The caption still changes, so the state is not carried by motion alone.

Executing is unreachable without an approval. A model cannot ask for that color by putting it in a sentence.

## Later implementation

This file does not add a route or a component to the running app. When a release builds Ozo, the default setting is the string `Ozo`, the mark is this drawing, and the five states above are the only ones. A renamed label must not rename Mission Control.

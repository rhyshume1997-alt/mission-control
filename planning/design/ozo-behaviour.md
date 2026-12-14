# Ozo behaviour

Motion follows application state. If the state is unknown, he uses idle and the caption says so. He does not invent a happier state.

Only one full-body pose plays at a time, in the assistant panel or a dedicated empty state. The overview does not run him on every widget. The rail keeps the ring icon.

## States that must not be confused

| Truth | Pose | Caption idea |
| --- | --- | --- |
| Model is working, no tokens yet | Thinking | Thinking |
| An approval exists and the action is running | Working | Executing approved action |
| An action is proposed and not decided | Waiting | Waiting for approval |
| The action finished as requested | Celebrating, or thumbs up if it was small | Completed |
| The action failed | Error | Failed |

A spinner shared across those five is not acceptable. Professional mode may reduce the hop, but it may not reuse the thinking pose for a failure.

## When each pose plays

| Pose | Appears when | Does not appear when |
| --- | --- | --- |
| Idle | Panel open, nothing in flight | A state below is active |
| Listening | The microphone is actually open | Classic idle, or a text-only chat |
| Thinking | A local model was asked and has not streamed | The desktop is offline. That is sleep, not thought |
| Speaking | Tokens are streaming | The reply is finished |
| Typing | A long reply is being composed, or a draft tool call is shown | An action is already running |
| Working | The approval hash for this action was accepted and it is in progress | It is merely recommended |
| Celebrating | A real task completed, and the subject is not an incident | Professional mode uses a small nod instead of the hop. Chaos may hold the hop |
| Thumbs up | A minor success, such as a saved setting | A failed check, or anything still waiting |
| Impatient | A notification passed its snooze and was not opened. Classic and Chaos only | During an incident, or in Professional and Silent |
| Confused | A harmless request is ambiguous, and he still answers carefully | He is unsure about a security or money fact. That is a plain "I don't know" |
| Error | A task, backup, or request failed | A warning that has not failed yet |
| Sleeping | Local inference is offline, or Classic/Chaos idle ran long enough to doze | A critical alert is open. He wakes into the focused pose |
| Waking | The desktop or model just became reachable | It is already answering |
| Monitoring | The fleet or health view is open and nothing is wrong | A warning or a failure on that view |
| Warning | A warning is active: stale collector, disk budget, certificate soon | The same item has already failed |
| Briefing | The daily briefing is open | A critical item inside it. That item uses warning or security |
| Solar | Measured surplus has held for the configured duration | A forecast, a missing inverter, or a single spike |
| Waiting | An approval is pending | It was approved, rejected, or expired |
| Searching | A knowledge query is running in a space he may read | He is guessing without a source |
| Security | A security event is open, or the security page is showing a real alert | A drill or a joke |

Offline sleep always includes the sentence that local inference is offline. The pose is not a substitute for that sentence.

## Interrupt order

Higher rows replace lower ones immediately.

1. Security incident, data loss, or a failed backup
2. Warning
3. Waiting for approval
4. Executing an approved action
5. Thinking, speaking, searching, listening
6. Celebrating or thumbs up, for a few seconds
7. Idle, then the optional doze

Silent Ninja uses the still of the winning row and no loop. Reduced motion does the same in every mode.

## Solar and energy

The surplus pose plays only beside a measured figure that has already passed the duration rule in the energy plan. If the inverter is unknown, he does not hold a sun. The energy page stays honest without him dancing on it.

## What he will not do

- Dance on a tile that says unavailable
- Look busy while a sensor is null
- Approve himself
- Keep joking after the interrupt order has moved him to a serious pose

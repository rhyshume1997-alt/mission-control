# Exploring a station

The Universe page opens in **Realistic (beta)** by default. It opens on the whole universe: every world as a planet with its name, and the links between them. Select a planet or its name (or pick it in the **World** box) and the camera flies in. **Back**, **Wide view**, Home or Escape fly back out to the whole universe. Close to an AI world, use **Enter station**. The orbital camera stays in the Three.js scene. **Workshop** lists tasks, **Control room** shows reported capabilities and **Review desk** shows outstanding approvals. These are records only. Select **Back to orbit** or press Escape to leave. The standard map remains available without WebGL.

Operators can open a question form from a current station. A demonstration is labelled, stays still and has no direct chat. Opening the world or form starts no inference or delegation. Viewers have no composer. Desktop shortcuts open the normal browser session with only a fixed view and character identifier.

## Local questions

Choose an installed Qwen or Llama model before pressing **Send**. This runs inference immediately on the configured local Ollama runtime. The server checks the exact model again. No other provider takes over if the local service is busy or unavailable. The request handle expires after ten minutes or a server restart. If delivery is uncertain, check your conversations before opening a new form.

The result is a local-only transcript. Choose **Ask another question** for a separate request. Prompts and answers stay in the signed-in operator's workspace. A reply already started may finish after sign-out.

## Delegation

Claude Code opens an editable Ozo draft. Check the selected project, tool and work type. Submitting the draft creates a proposal. Work requires a separate approval and all existing server checks. Opening a station, typing a question and preparing a draft cannot approve work. No new executor clearance is granted.

## Motion

**Allow walking** is off by default for each orbital view. Character hover requires verified running work. Courier movement also requires a recorded journey. Pause, reduced motion, static quality or an expired reading stops movement. A station preview never supplies movement evidence.

The companion reads the same default-off `walkingEnabled` preference as the separate walking change. A live running job, matching status and available clearance above the ledge are required for hover. Floating mode, pause, a panel, still art or reduced motion suppresses it. Physical acceptance remains with Rhys.

Ambient life (turning, drifting worlds, idle ships, shuttles, a slowly turning sky) is decoration and never work. It stops under reduced motion, the Static quality and a hidden tab. See `docs/UNIVERSE.md`, Ambient life.

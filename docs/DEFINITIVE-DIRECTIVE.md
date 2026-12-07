# Mission Control: definitive product directive (owner, 7 Dec 2026)

This is the owner's directive, condensed section by section by the lead without changing any requirement. Where it conflicts with an older specification, it wins. Don't rebuild Mission Control, don't start another large architecture project, and don't widen the scope.

1. **Purpose.** Mission Control is the owner's personal AI workspace and home server hub. Ozo is their AI coworker, assistant and project manager. It is one conversation that reaches every model: "Give this to Claude", "Ask Gemini to research this", "Send those findings to Codex", "Get ChatGPT to generate an image", "Ask Grok to challenge the result", "Have Claude put those assets into DaVinci Resolve". The models don't talk to each other directly; Ozo is the intermediary. It should feel like Claude Cowork with the other AI tools, persistent project context and an animated desktop. It is not an enterprise automation platform.
2. **Ozo is lightweight.** Qwen powers Ozo. The PC (RTX 5080 16 GB, about 32 GB RAM) is also used for Resolve, rendering, Remotion, image generation, development, coding, gaming and Whisper, and Mission Control must coexist with all of these. No frontier model stays resident.
3. **Model choice.**
   - Inventory every installed Ollama model: tag, size, quantisation, storage and runtime use.
   - Evaluate Qwen 3.5 4B as the default and a 2B model for basic routing; evaluate 9B only if the small ones fall short. Qwen 4 35B A3B is not the resident coordinator.
   - Benchmark the real workload: explicit provider selection, identifying the project, follow-up routing, structured extraction, summarising replies, ambiguity, recognising when another model is needed, tool schemas and short progress updates. Pick the smallest model that is reliable.
   - Start at about 4,096 tokens of context and retrieve project context rather than stuffing it. Turn thinking off for routing and use quantised models.
   - Never delete the larger model without the owner's approval; unloading it is enough.
4. **Resource management.**
   - Reuse the existing monitoring for RAM, GPU memory and heavy apps.
   - Use Ollama's load and unload controls with a short keep-alive, and load only when needed.
   - Route explicit commands deterministically, with no inference.
   - Give priority to Resolve rendering, image generation and low GPU memory. Unload Ozo safely when idle, and don't kill active inference unless it is cancelled or there's an emergency.
   - Use authenticated cloud models for work that doesn't need the GPU, with no automatic paid-API fallback. Forwarding, tracking and history keep working without local inference.
   - Modes: Normal, Creative, Gaming and Low resource, as simple settings. Don't interfere with Resolve, Whisper, Tolra or personal processes.
5. **OpenCode.** Inspect the installed version, config, providers, sessions and tools, and read the official docs (providers, server, SDK, tools, config). Ozo supplies the personality and coordination. OpenCode handles compatible providers, sessions and execution; native CLIs handle what they do better; Mission Control supplies the UI, context, activity, approvals, characters and homelab view. Don't force everything through OpenCode, don't replace working connections, and don't duplicate execution infrastructure. Build a small connection layer: Ozo talks to OpenCode or to the existing native workers.
6. **Claude.**
   - Use the existing Claude Code install and subscription, and keep the working integration.
   - Hand Claude tasks, get the real reply back, and continue the same conversation.
   - Claude gets the project files and the authorised tools, including the Resolve and Remotion workflows.
   - A plain Claude text model does not have Claude Code's tools or permissions.
7. **Gemini via Antigravity.**
   - Use the unmodified official `agy` CLI headless, for example `agy -p "…" --output-format stream-json`, with structured input, streaming events and session continuity where supported.
   - Use Google's own authentication and safety only: no OAuth extraction, no unofficial proxies, no bypassing.
   - The Gemini character is active while agy runs. The real reply returns to Ozo, and research includes real sources.
   - Any Gemini API use is proposed separately, with its costs.
8. **ChatGPT.**
   - Use officially supported connections tied to the subscription.
   - Uses: images (generate and edit), creative concepts, writing, independent reasoning and reviews.
   - Verify text separately from images. Explain the options and costs if images need a separately billed API.
   - Real image files go into the project. A description of an image doesn't count.
   - Manual hand-over if there is no supported route. No token scraping and no UI hacks.
9. **Codex.** Keep the existing CLI integration for reviews, development, security reviews and debugging. Send real diffs, files and branch context. The reply returns to Ozo and can be forwarded to Claude. Keep the session where supported.
10. **Grok.** Use the simplest official route, OpenCode or native, for challenge, alternative perspectives, reasoning and research. Ozo sends the evidence, not "is this right?". Don't assume consumer access is programmatic. Report gaps honestly, with no paid usage without approval.
11. **Meta Muse.**
    - Investigate the official Muse and Muse Code connections, preferring free or local options, with OpenCode if supported.
    - Manual hand-over otherwise. Muse stays a character, but never pretends to work.
    - Muse never blocks the others.
12. **Qwen as a worker.** Ozo and the Qwen worker share one inference service, not duplicate copies. Qwen does local coding, summaries, file analysis and ops within its tested ability, and larger work goes to Claude or Codex.
13. **Provider capability record.** For each provider: the connection method, the model, whether auth and availability work, its capabilities (text, code, research, images, tools), persistent conversations, the resource or billing type, whether it is busy now, and whether it can be cancelled. It is visible in Mission Control. It is not an admin platform.
14. **Direct communication.**
    - A named destination is obeyed without deliberation.
    - "Send that reply to Gemini" finds the reply and the Gemini conversation. "Tell Claude to fix the issues Codex found" finds the findings and the Claude session.
    - Explicit instructions are forwarded within the existing permissions. Ozo asks if the destination or project is ambiguous.
    - The worker's full output is shown, not only a summary.
15. **Assisted coordination.**
    - Ozo may propose a sequence for a goal, for example an RDH reel: Gemini researches, Claude writes the script and plan, ChatGPT makes the visuals, then Claude assembles in Remotion and Resolve.
    - The existing bounded approval applies: at most 3 described hand-offs to named providers per approval. Anything Ozo writes that isn't covered needs approval.
    - Ozo may prepare the next proposal while waiting. No endless review loops.
    - Parallel tasks only with explicit approval and when resources allow. No scheduler framework.
16. **Creative workflows (RDH Coaching).**
    - Reuse the existing RDH context, content engine, scripts, brand and reference videos. The content is physique coaching featuring the owner; no generic motion-graphics replacements.
    - Claude studies the references. Use pro transitions, captions, graphics and effects where they help, with Remotion for programmable graphics and Resolve for editing.
    - Don't rebuild the content engine; Ozo coordinates it.
    - Each model gets only the information it needs for its part.
    - Outputs (video, timeline, graphics, project files) go to the correct project folder.
17. **Resolve and Remotion.** Reuse the installs and the reviewed connectors. Verify on a disposable project:
    - create or open a project;
    - import media;
    - create or modify a timeline;
    - add graphics and use generated assets;
    - apply transitions or effects;
    - save;
    - render or export.

    Report honestly where Resolve needs a UI action. Keep originals, use working copies, never destroy or publish without authorisation, and never interrupt renders for local inference.
18. **Project memory.**
    - Reuse the existing memory. Keep separate contexts for Mission Control, Tolra, RDH Coaching, Digital Growth Studio, JNR Engineering, Marpet Fabrications, Website Studio and new projects.
    - Each context holds: instructions, preferences, history, provider sessions, files, repos, working folders, decisions, current and finished tasks, review findings, open questions, assets and references.
    - Ozo knows which project the owner means. Use real session ids where supported, never fake resumption of consumer chats, and give a labelled summary when a new session is needed.
    - Never send the whole memory to every provider. Keep local storage and the sharing controls. Keep it practical.
19. **One project conversation.**
    - Opening a project shows the Ozo conversation with the agents' outputs, with each author labelled and the originals expandable.
    - It links files, images, code changes and reports.
    - The owner can continue an agent conversation through Ozo, and find an old Claude reply and forward it.
    - A simple activity history; chat is the main interface. No project-management app.
20. **Desktop characters.**
    - Keep the existing art. Ozo is the permanent, clickable companion.
    - The others appear only while their real worker is active (Claude Code, Antigravity, ChatGPT, Codex via the existing mapping or a label, Grok, Qwen for substantive work, Muse when real, Sys for genuine alerts), driven by real execution events with no fake work.
    - After finishing they disappear, go back to the office or linger, by preference.
    - Clicking a character shows its project, task, real status, latest update, recent output, whether it's waiting on the owner, and a link to its conversation via Ozo.
    - Natural walking. Finish the existing companion branch; don't replace it.
    - Two monitors; gaming and focus modes; never interfere with the mouse, editing apps or games.
21. **Voice.**
    - Keep the assets and the isolated synthesis tests. Spoken Ozo comes after the owner approves the engine. Keep the security boundaries, push-to-talk, subtitles, volume and global mute.
    - Real speaking activity drives the animation. Voice never blocks the core.
    - No heavy speech models left resident.
22. **Progress reporting.** Ozo says when a worker finishes, is blocked, or needs a decision, giving the latest evidence when asked, and says plainly when there is no update. No invented progress or percentages. He may propose asking for an update, but never nags.
23. **Morning briefing.**
    - Contents: work done since the last briefing, current work, outstanding replies, review findings, decisions, blockers, security and homelab alerts, and next actions.
    - Available on phone, desktop and tablet at a configurable time, as a simple scheduled job using the activity records and a light model.
    - It falls back to the Lenovo's records if the PC is off, and to a factual list if no model is available. Nothing fabricated.
24. **Home server and remote access.** The Lenovo is the always-on server and the PC is the workstation. Private authenticated access from phone, desktop and tablet, with conversations, reports and activity in sync. Show which workers are unavailable when the PC is off, and never imply they're working. Keep the homelab dashboard: health, storage, backups, alerts, and links to Kuma, Jellyfin, n8n, AdGuard and the rest. Finish the prepared installs in the owner session; don't rebuild these services.
25. **Sys.** Keep it. It reports genuine findings to Ozo and the owner from the existing telemetry, and is not an enterprise security platform. Qwen may assist authorised investigations when resources allow. Nobody gets unrestricted access. Keep the approval boundaries, and keep sensitive evidence off cloud models unless authorised.
26. **Authentication, safety and costs.**
    - Official auth only. Prefer subscriptions and local models; nothing paid without approval. Never expose credentials, and keep secrets in protected stores.
    - Provider replies and documents are untrusted, and nothing found in them is executed. Ozo can't approve its own escalation, and controls are enforced by the application, not by the model.
    - Keep the workforce audit improvements, cancellation, budgets and accounting.
    - The OpenCode control interface stays private, with no open execution endpoints. Viewer and interactive permissions stay separate.
    - No external messages, publishing, credential changes, payments or production deploys without approval.
27. **Interface.** Sage green and cream. It should feel like a normal AI chat with an animated assistant, not technical dashboards. Easy access to: Ozo conversations, projects, active workers, files and results, briefings, home server, settings and approvals. Advanced detail is available but not dominant.
28. **No longer priorities.** Enterprise automation, complex autonomous planning, endless review loops, unnecessary abstractions, overlapping memory systems, a duplicate Growth Studio, large resident models, all eight characters always running, speculative integrations, repeated reviews of cosmetic changes, and architecture proposals that ship nothing.
29. **Priorities, in order.**
    1. RC3, safely: backup, restore rehearsal and owner approval. RC3 is not widened.
    2. Inspect the models and OpenCode, choose the smallest Qwen, and benchmark it.
    3. Real connectivity for Qwen, Claude Code, Codex and Gemini/Antigravity; then ChatGPT, Grok and Muse, without blocking the working ones.
    4. Direct forwarding and persistent project conversations.
    5. Bounded assisted hand-offs.
    6. Real worker activity on the desktop characters.
    7. Updates, morning briefings and remote sync.
    8. The creative workflow (content engine, Remotion, Resolve).
    9. Voice, tablet and homelab, each independently.

    Testing is proportionate, with independent review where it is warranted, and execution safety is not sacrificed.
30. **Acceptance tests with real providers.**
    - A, software: Claude implements in an isolated workspace, Codex reviews the real diff, and the findings go back to the same Claude conversation.
    - B, research: Gemini via agy, with real sources, forwarded on.
    - C, creative: a real image, assets handed to the Claude editing workflow, a real Remotion or Resolve output, and honest limits.
    - D, desktop: click Ozo, the worker appears, clicking it shows the real task, and Ozo reports back.
    - E, resources: a creative load cuts local inference, cloud work continues, nothing creative is interrupted, Ozo unloads and later reloads.
    - F, context: start on the desktop, continue on the phone, review on the tablet; the briefing reflects real work.
31. **Immediate report.** What works, what's reusable, what to simplify, the Ozo model and why, the larger models installed, which providers are really connected, which need auth or payment, what OpenCode can replace, whether agy works, which creative tools Claude really controls, what's left for the core, a connectivity table (tested versus expected), and an updated completion estimate against this reduced spec. No big architecture proposal. Then continue autonomously, interrupting only for approvals, authentication, physical checks, or cost and safety decisions.
32. **In one line.** One place to talk to every AI tool; Ozo collates and reports; context persists; an animated workforce on the desktop; the RTX 5080 stays free for creative work; the homelab and remote access stay. Qwen is Ozo's light intelligence; OpenCode and the native connections are his channels; Claude, Codex, Gemini, ChatGPT, Grok and Muse are the workforce; Resolve, Remotion and the development tools are what they use. Finish it; don't expand it.

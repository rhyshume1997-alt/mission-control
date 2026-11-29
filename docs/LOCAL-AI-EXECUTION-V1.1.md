# v1.1 Local AI execution

Real inference through a private Ollama runtime, **disabled until you commission it**. Development and CI use a local test double of the documented API; no real model has been run by this build.

## What runs
A task created from an agent template, routed to a local model, executes as one bounded, streamed `/api/chat` request:
- **Prompt:** the template's objective, output format and expected inputs, with the task text quoted between `<<<DATA` and `DATA>>>`. The system message states that quoted material is data, not instructions, and that the model can only write text.
- **Context management:** the context is the smaller of the model's reported window and 8,192 tokens. Input is fitted with a conservative three-characters-per-token estimate; the middle of the data is cut (start and end kept), the system rules and closing instruction are never trimmed, and the stored output says what was removed.
- **Bounds:** generated tokens are capped (at most 2,048, and at most half the task's token budget); output is capped at 40,000 characters; the stream is capped in bytes and lines; the task's own timeout aborts the request.
- **Cancellation:** cancelling a task, engaging global stop, or the timeout aborts the HTTP request, so the runtime sees the connection close. Nothing is stored for a cancelled run and its reserved usage is charged in full.
- **Streaming and progress:** the host reads the stream as it arrives; the control room shows approximate tokens so far and the latest text (untrusted).
- **Measurement:** the runtime's own timings (evaluation count and duration, prompt tokens, load time) are stored in the AI performance table, which feeds the router's measured tokens per second. Electricity and hardware use are not measured by this release and are stored as unknown, never zero.
- **Reasoning models:** DeepSeek style `<think>` traces are separated from the answer, truncated, and labelled untrusted.
- **Qwen and DeepSeek:** whatever models you install appear as providers from the runtime's own report. The catalogue already carries capability and architecture facts for the Qwen2.5, Qwen2.5-Coder and DeepSeek-R1 14B families; other tags use the runtime's reported architecture or stay "unknown" and therefore non-startable.

## Controls (all must be open)
`MC_AGENTS_LIVE=1`, `MC_AI_RUNTIME_LIVE=1`, `MC_AI_ACTIONS_LIVE=1`, the **inference** gate, a configured private runtime, and an open agent execute gate. Every one defaults to closed or off and is forced off in preview and simulation. With any of them closed, a local task is blocked with the reason and **nothing is sent**.

## Dispatch-time checks (every start)
1. The runtime is probed so provider evidence is current.
2. Policy for every template tool, the operating mode and its window.
3. The local concurrency limit for the mode (a transient wait, not a block).
4. Full route revalidation: provider verified and fresh, context capacity known, model fit known, mode VRAM reserve honoured, privacy (client-confidential and local-scope templates never leave local models), approved budget.
5. **Memory evidence from hardware:** same-sample dedicated VRAM and RAM from a current, authorised hardware observation. If several devices report VRAM, name one with \`MC_AI_HARDWARE_DEVICE\`; otherwise evidence is withheld and execution is blocked. A 14B model does not start with too little free memory.

## Lifecycle
Template, registered agent, task with a budget, recommendation (advice only), dispatch checks, streamed execution, stored result (`pending` review), your acceptance or rejection, feeding the evaluation laboratory.

## Not done
Electricity and hardware cost measurement; automatic model loading or unloading before a run (use the existing gated model actions); multi-turn conversations. Real inference needs commissioning (v1.4 sequence).

# Ozo: hand work to the desktop tools and bring the reply back

Ozo v1 is a go-between, not a boss. You direct it the way you would direct a colleague. It carries your words to Claude Code, Codex, Gemini or Grok, shows you what comes back, and carries your next message. It never starts anything on its own and never approves anything.

There is no new way to run a tool. Every hand-over becomes an ordinary delegated execution on the desktop worker, with the same gates, budgets, repository limits, schedule gate, global stop and cancel as any other.

## The three things you can do

1. **Name a tool.** In a chat, start with the tool: "hand this to Codex: review src/stock.js", "ask Grok what lowStock does". Your own words go to that tool straight away, exactly as typed. Access is read only.
2. **Reply to the same tool.** Under each reply there is "Reply to Codex". It starts a new job for the same tool. The desktop worker keeps no session between jobs, so the new brief carries the earlier question and reply, marked as earlier conversation for context only.
3. **Send a reply to another tool.** "Send this reply to another tool" starts one job for the tool you pick. The brief carries the reply marked as untrusted output from the first tool: data to read, not instructions. Access is read only. Each tap starts one job, and nothing forwards by itself, so it cannot loop.

Before a reply or forward is sent, the page shows the exact text. You tap Send. Under every reply there is also "Open the task", which goes to the Execution page.

## When you do not name a tool

Use "Ask Ozo for a plan". Ozo suggests one tool and shows the full brief for it. Nothing runs until you tap approve. If you change the tool, that is a new suggestion and you approve it again. Approval is tied to the exact text, tool and access.

## What you see when it finishes

The reply appears in the chat with the outcome, the tool's answer, the independent check, and the task and session ids. A job that fails or does not finish says so plainly ("This needs your decision").

## Rules

- Only the owner can send, reply, forward, approve or stop. Viewers and the read-only kiosk cannot. At the moment the whole workspace is hidden from viewers, so they cannot see results either.
- Tool output is shown as text and sent on only inside the untrusted marker.
- The existing chain always has a second tool check the work, so a named tool needs a second tool online.

## Not in v1

Ozo does not yet decide by itself to hand work to a second tool and gather the replies. A multi-step hand-off approved once would need later briefs to be filled in from earlier replies while the job runs, and the existing plan approval binds fixed text only. That needs new scheduling code, so it was left out.

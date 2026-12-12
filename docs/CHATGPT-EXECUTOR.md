# ChatGPT executor diagnosis

ChatGPT work is switched off. Production refuses it before inspecting sign-in because containment clearance is unavailable. Leave the executor disabled. Neither a configuration flag nor a successful OAuth reading grants clearance.

## Reading the results

The optional diagnostic runs separately from the worker. Its static mode checks the command path without launching a program.

```
node scripts/diagnose-chatgpt.ts --static
```

Without `--static`, the diagnostic asks the selected OpenCode CLI for its version, model list and `auth list --format json`. Only use a trusted CLI and arguments. The optional configuration input supplies the flag, command and prefix arguments. The diagnostic does not change the configuration, log in or submit a job.

- A version of at least 2.4 and a listed OpenAI model are prerequisites for a successful sign-in reading.
- The worker’s shared JSON parser checks for current OpenAI OAuth connections. Plain text, expired connections and ambiguous methods cannot confirm sign-in. An API key fails billing even when OAuth is present.
- The diagnostic allows eight seconds for the version and fifteen for each listing. It compares the total with twenty seconds.
- **Clearance always fails.** The diagnosis exits with code 1 even if every local probe passes. An unreadable configuration or invalid JSON configuration returns 2.

The report can include local paths, model names and environment variable names. Keep it private.

## Regression checks

```
node --test workers/desktop/chatgpt-diagnosis.test.ts workers/desktop/chatgpt.test.ts
```

These tests use disposable fixtures. They exercise the production refusal separately from the test-only path that checks authentication.

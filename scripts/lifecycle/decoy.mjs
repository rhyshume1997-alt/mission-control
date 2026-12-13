// An unrelated long-lived process, used only by scripts/lifecycle-task-test.mjs to show the lifecycle code leaves strangers alone.
// Its command line deliberately mentions things the code looks for (a claude launcher name and "main.ts run").
setInterval(() => {}, 1000);

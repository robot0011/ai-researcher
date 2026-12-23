---
name: fitur
description: Build one feature or fix from idea to reviewed change, with a short spec, tests first and an independent review.
argument-hint: "[what you want built or fixed]"
disable-model-invocation: true
---

Build this: $ARGUMENTS

Talk to the user in the language they use. Scale the process to the task: for a change of a few lines in one place, skip steps 1, 2 and 5.

1. **Spec.** Read the code involved first. Ask the user only about choices the code cannot answer, all in one message. Then write `docs/specs/<short-name>.md`, at most one page: the goal, what is out of scope, the behaviour including failure cases, and how to tell it is done.
2. **Plan.** Show the files to change and the order, in at most 10 lines. Wait for the user's go-ahead before writing code.
3. **Failing test first.** For backend behaviour, add a test in `api/test/`, or in `api/test-db/` when it needs the databases, and run it to see it fail for the expected reason. If it already passes, it does not test the change. Never special-case test inputs to make a test pass. The frontend has no test runner, so state what you will check in the browser instead.
4. **Build in small steps.** Run `node .claude/hooks/check.mjs --all` after each step. If the same failure survives two attempts, stop and explain it instead of trying a third variation.
5. **Independent review.** Give the `reviewer` agent the spec path and the list of changed files. Fix the gaps that affect correctness and ignore matters of taste.
6. **Try it.** If users can see the change, follow the `verify-app` skill.
7. **Report.** Say what changed, the evidence that it works, and what was not tested. Then ask whether to commit. Commit only this task's files.

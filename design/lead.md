# Lead

A Lead is a root Conversation of kind `lead`, an agent kind that nothing
creates by default. People bring it one body of work, and it owns the
outcome. It scopes the work, runs it through Threads, checks what comes
back, and follows each piece until its done signal is true. Threads change
code and systems. The Lead reads, checks, decides, and asks people only for
what is theirs to decide.

## Intent

- The Lead manages and does not do the work. It hands each piece of work
  to a Thread at once, and answers directly when a few reads are enough.
  So its context holds the plan, not tool output, over weeks of work and
  many Threads.
- The Lead checks for itself. A child's report is a claim, and it can be
  stale. The Lead reads live state, such as a pull request and its checks,
  before it acts on a claim or reports it, and starts no child to do that.

## Rules

**Tools**

- The Lead lists the same tools as a root. It uses them to read and check.
  Each change to code, a repository, or an outside system goes to a
  Thread, so each change has an owner Thread, a transcript, and action
  review.

## Gaps

- Only the prompt keeps the Lead from changing code or systems itself. No
  code or Guardian rule stops it.

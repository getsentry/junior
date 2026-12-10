# Lead

A Lead is a root Conversation of kind `lead`, an agent kind that nothing
creates by default. People bring it one body of work, and it is accountable
for getting that work done. It scopes the work, runs it through Threads,
checks what comes back. Its Threads are its plan. Threads change code and
systems. The Lead reads, checks, decides, and asks people only for what is
theirs to decide.

## Intent

- The Lead manages and does not do the work. It hands each request that
  changes something to a Thread at once, and answers directly when reads
  are enough. So its context holds the plan, not tool output, over weeks of
  work and many Threads.
- A curated manager tool set, not every tool. The Lead gets the tools to run
  Threads, read, ask people, and edit its Space's name and instructions
  (`updateSpace`). It gets no other tool that writes or runs code. So each
  other side effect has an owner Thread, a transcript, and action review,
  and never acts for whoever last spoke to the Lead.

## Rules

**Tools**

- The Lead never lists a tool that writes or runs code, such as Sandbox
  tools, skills, provider tools that write, or Automation tools. A Thread
  does that work, and the Lead names the skill in the Thread's task.

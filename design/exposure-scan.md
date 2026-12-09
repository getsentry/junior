# Exposure scan

Junior does not send confidential data to people who should not read it.
A plugin checks what leaves Junior against the confidential data that came
in, not the tool call that asks to send it.

## Intent

- Check the bytes that go out, not what the model says a call does.
- Confidential data is secrets, credentials, data that identifies a
  customer, private personal data of real people, business financials,
  and details of an undisclosed vulnerability.
- A read is confidential unless the plugin that owns its source marks it
  public.
- Only a write in a Conversation that read confidential data is checked.
  The check compares the write with those reads. Reads and other writes
  go out unchanged.
- A flagged write does not go out. The agent gets the reason, and can
  remove the data or ask the person.

## Rules

- The exposure scan is a plugin. It uses hooks that every plugin gets.
- A write is a request that gets a write credential, a tool call that
  changes state outside Junior, or a reply.
- A label lasts for the whole Conversation.
- The check judges who can read a write from its destination. Confidential
  data can go where only the company can read it.
- A scan that fails blocks the write.

## Gaps

- Sandbox traffic to a domain that no plugin owns does not pass through
  egress, so nothing labels or checks it.
- Text that people write in the thread has no label.
- The scan does not see what an image shows.

export const mockHtmlPage = Buffer.from(`<!doctype html>
<html lang="en">
<head>
<title>Empty state options</title>
<style>
  .tabs { display: inline-flex; gap: 4px; margin-bottom: 12px; }
  .tabs button { border: 1px solid var(--junior-border); background: none; padding: 4px 10px; border-radius: 6px; cursor: pointer; }
  .tabs button[aria-selected="true"] { background: var(--junior-surface); }
  section[hidden] { display: none; }
</style>
</head>
<body>
<div class="tabs" role="tablist">
  <button role="tab" aria-selected="true" data-option="a">A · Minimal</button>
  <button role="tab" aria-selected="false" data-option="b">B · Guided</button>
</div>
<section id="a"><h2>No automations yet</h2><p>Automations run a task on a schedule or when something happens.</p></section>
<section id="b" hidden><h2>Set up your first automation</h2><ol><li>Pick a trigger</li><li>Say what to do</li><li>Choose where results go</li></ol></section>
<p><a href="https://example.com/automations">Read about automations</a></p>
<script>
  document.querySelectorAll("[role=tab]").forEach((tab) => tab.addEventListener("click", () => {
    document.querySelectorAll("[role=tab]").forEach((other) => other.setAttribute("aria-selected", other === tab));
    document.querySelectorAll("section").forEach((section) => { section.hidden = section.id !== tab.dataset.option; });
  }));
</script>
</body>
</html>
`);

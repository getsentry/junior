-- Plugin Inbox items read their ask and name from this view.
-- It starts empty. `junior upgrade` rebuilds it from the plugins' registered
-- kinds after their migrations (`chat/inbox-items/subject-heads.ts`).
CREATE OR REPLACE VIEW "junior_inbox_item_heads" ("item_id", "ask", "name") AS SELECT NULL::text, NULL::text, NULL::text WHERE false;

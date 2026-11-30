# Local-setup failures (final report item)

These 3 tests failed in the old sandbox setup only. With CI's services
(pgvector pg17, Redis 7.4.12, versitygw S3, DATABASE_URL/REDIS_URL, 20 s
timeout) they pass 18/18 on main a5e10b55b and 18/18 on the stack top
0ce7ddb36, and they pass in CI on #4832:
- sidebar-annotations-redis (the "Redis 11 vs 5" test)
- event-automation-management "deletes an event automation"
- event-automations "fans one event out…"
The old setup was lost in the reset, so its exact cause is unknown.

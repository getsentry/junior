# @sentry/junior-mcp-gateway

An MCP server that gives other agents, such as Claude Code, the connected
accounts, tools, and skills of a Junior deployment.

This package never imports `@sentry/junior`. Junior passes in what the server
needs as an `McpGateway`, so the server does not depend on Junior's own agent.

[Set it up](https://junior.sentry.dev/operate/mcp-gateway/).

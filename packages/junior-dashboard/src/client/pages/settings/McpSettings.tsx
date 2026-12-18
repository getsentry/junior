import { getDashboardAgentName } from "../../agentName";
import { useDashboardCoreData } from "../../api";
import { CopyButton } from "../../components/CopyButton";
import { AnchorHeading } from "../../components/layout/AnchorHeading";
import { dashboardInlineLinkClass } from "../../styles";
import { SettingsSection } from "./SettingsPageLayout";
import { OutboundLink } from "../../components/OutboundLink";

const MCP_DOCS_URL = "https://junior.sentry.dev/operate/mcp-server/";
const MCP_GATEWAY_DOCS_URL = "https://junior.sentry.dev/operate/mcp-gateway/";

function mcpServerName(): string {
  return (
    getDashboardAgentName()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "junior"
  );
}

function ConfigBlock(props: { anchor: string; label: string; value: string }) {
  return (
    <div>
      <div className="flex items-center justify-between gap-3">
        <AnchorHeading
          anchor={props.anchor}
          className="m-0 text-sm font-semibold"
          title={props.label}
        />
        <CopyButton getText={() => props.value} label={`Copy ${props.label}`} />
      </div>
      <pre className="mt-2 mb-0 whitespace-pre-wrap break-words rounded-md border border-dashboard-border-emphasis bg-dashboard-ink p-3 font-mono text-xs text-dashboard-text">
        {props.value}
      </pre>
    </div>
  );
}

function McpGatewaySettings(props: { agents: readonly string[] }) {
  const url = new URL("/api/mcp-gateway", window.location.origin).toString();
  const name = `${mcpServerName()}-tools`;
  return (
    <div className="mt-4 grid gap-5">
      <div>
        <AnchorHeading
          anchor="mcp-gateway"
          className="m-0 text-base font-semibold"
          title="MCP gateway"
        />
        <p className="mt-1.5 mb-0 text-sm text-dashboard-text-muted">
          Use your identities, {getDashboardAgentName()}'s tools, and its skills
          in your own agent. Allowed agents: {props.agents.join(", ")}.{" "}
          <OutboundLink
            className={dashboardInlineLinkClass}
            href={MCP_GATEWAY_DOCS_URL}
          >
            Read the MCP gateway docs
          </OutboundLink>
          .
        </p>
      </div>
      <ConfigBlock anchor="gateway-url" label="Gateway URL" value={url} />
      <ConfigBlock
        anchor="gateway-claude-code"
        label="Gateway in Claude Code"
        value={`claude mcp add --transport http ${name} ${url}`}
      />
      <ConfigBlock
        anchor="gateway-codex"
        label="Gateway in Codex"
        value={`codex mcp add ${name} --url ${url}`}
      />
    </div>
  );
}

export function McpSettings() {
  const gatewayAgents = useDashboardCoreData().data?.config.mcpGatewayAgents;
  const url = new URL("/api/mcp", window.location.origin).toString();
  const name = mcpServerName();
  const jsonConfig = JSON.stringify(
    { mcpServers: { [name]: { type: "http", url } } },
    null,
    2,
  );

  return (
    <SettingsSection
      anchor="mcp"
      description={
        <>
          Connect Claude Code or another MCP client to list your{" "}
          {getDashboardAgentName()} threads. The client signs in through this
          dashboard. Personal API tokens do not work here.
        </>
      }
      title="MCP"
    >
      <div className="grid gap-5">
        <ConfigBlock anchor="server-url" label="Server URL" value={url} />
        <ConfigBlock
          anchor="claude-code"
          label="Claude Code"
          value={`claude mcp add --transport http ${name} ${url}`}
        />
        <ConfigBlock
          anchor="json-config"
          label="JSON config"
          value={jsonConfig}
        />
      </div>

      <p className="m-0 text-sm text-dashboard-text-muted">
        The client must support OAuth with Client ID Metadata Documents.{" "}
        <OutboundLink className={dashboardInlineLinkClass} href={MCP_DOCS_URL}>
          Read the MCP server docs
        </OutboundLink>
        .
      </p>

      {gatewayAgents ? <McpGatewaySettings agents={gatewayAgents} /> : null}
    </SettingsSection>
  );
}

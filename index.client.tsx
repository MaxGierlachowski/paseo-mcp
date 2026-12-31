import { agentboxAvailable, workspaceCard } from "./shared/rpc.js";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { makeMcpSettings } from "./client/McpSettings.js";

// A function declaration, not `const contribute = …; export default contribute`: the host's
// bundle interop reads the default export eagerly, before a const would be assigned.
export default function contribute(client: PluginClientContext) {
  const { McpSettingsScreen } = makeMcpSettings(client.rpc);
  let removeCard: ReturnType<typeof client.addCommandCenterItem> | undefined;
  function showCard(available: boolean) {
    if (!available) {
      void removeCard?.();
      removeCard = undefined;
    } else if (!removeCard) {
      removeCard = client.addCommandCenterItem({
        id: "agentbox-card",
        title: "Create Agentbox card from workspace",
        context: "workspace",
        icon: "Plus",
        async onSelect({ workspace, rpc }) {
          await rpc(workspaceCard, { workspaceId: workspace.ref.id });
        },
      });
    }
  }
  const subscription = client.subscribe(agentboxAvailable, {}, showCard, { onClosed: () => showCard(false) });
  void subscription.ready.catch(() => showCard(false));
  const cleanups = [
    () => showCard(false),
    subscription,
    client.addSettingsScreen({
      id: "mcp",
      title: "MCP server",
      icon: "Plug",
      Component: McpSettingsScreen,
    }),
    client.addCommandCenterItem({
      id: "open-mcp",
      title: "MCP server: tokens and client configs for Hermes or Claude Code",
      icon: "Plug",
      keywords: ["mcp", "hermes", "token", "http", "claude code", "connect", "config", "orchestrator", "copy", "stdio"],
      context: "global",
      onSelect: (context) => context.openSettings("mcp"),
    }),
  ];
  return () => {
    for (const cleanup of cleanups.reverse()) void cleanup();
  };
}

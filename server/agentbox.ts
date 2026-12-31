import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { EmptyResultSchema } from "@modelcontextprotocol/sdk/types.js";

/** Only a live event stream can receive a request. Never guess between boards. */
export class AgentboxConnections {
  private boards = new Set<McpServer>();
  private listeners = new Set<(available: boolean) => void>();

  watch(listener: (available: boolean) => void, signal: AbortSignal) {
    this.listeners.add(listener);
    signal.addEventListener("abort", () => this.listeners.delete(listener), { once: true });
    listener(this.boards.size === 1);
  }

  connect(board: McpServer) {
    if (!board.server.getClientCapabilities()?.experimental?.["agentbox/workspaceCard"]) return;
    if (this.boards.has(board)) return;
    this.boards.add(board);
    this.notify();
    return () => {
      this.boards.delete(board);
      this.notify();
    };
  }

  private notify() {
    for (const listener of this.listeners) listener(this.boards.size === 1);
  }

  async create(params: { id: string; title: string; project: string }) {
    const [board] = this.boards;
    if (this.boards.size !== 1) throw new Error("Connect exactly one Agentbox to create a card.");
    await board.server.request({ method: "agentbox/workspaceCard", params }, EmptyResultSchema, { timeout: 10000 });
  }
}

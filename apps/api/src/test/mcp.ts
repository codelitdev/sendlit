import type { SendLitMcpContext, SendLitMcpTool } from "../mcp/context";

/** The MCP context of a team API key. */
export const teamKeyContext = {
  authKind: "team_key" as const,
  teamId: "team-1",
  user: null,
  scopes: [] as string[],
};

/** The MCP context of a signed-in person's OAuth token. */
export function oauthContext(
  scopes: string[],
  user: any = { id: "user-1", email: "owner@example.com", name: "Owner" },
) {
  return { ...teamKeyContext, authKind: "oauth" as const, user, scopes };
}

/** The given MCP tools by name, and a way to call one as the kit would. */
export function toolHarness(
  toolList: SendLitMcpTool[],
  defaultContext: SendLitMcpContext = teamKeyContext,
) {
  const tools = new Map(toolList.map((tool) => [tool.name, tool]));
  const { signal } = new AbortController();
  function call(name: string, args: unknown = {}, context: any = defaultContext) {
    const tool = tools.get(name);
    if (!tool) throw new Error(`unknown tool ${name}`);
    return tool.handler({ context, args, signal }) as Promise<any>;
  }
  return { tools, call };
}

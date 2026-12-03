/**
 * Staff MCP endpoint (Streamable HTTP, stateless). Grok Bot connects with OPS_TOKEN as a custom
 * connector (Remote HTTPS, URL = <public base>/mcp, header Authorization: Bearer <OPS_TOKEN>).
 * Other agents use their own OPS_AGENT_KEYS token: their calls are recorded as "agent:<name>",
 * and read-only keys only see and call tools that change nothing.
 */
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { callTool, toolSchemas, type OpsCaller } from "@dealwatch/core";

const INSTRUCTIONS = `DealWatch operations tools. You operate DealWatch, a predictive shopping service.
When a routine gives you an event_id, call get_event(event_id) first and follow the playbook it returns.
Pass event_id on every call. Finish every workflow with complete_event or fail_event.`;

const READ_ONLY_NOTE = `
This key is read-only: you can look things up (catalog, products, watchlist evaluations, who a change affects) but not change anything.`;

function buildServer(caller: OpsCaller): Server {
  const server = new Server(
    { name: "dealwatch-ops", version: "0.2.0" },
    { capabilities: { tools: {} }, instructions: INSTRUCTIONS + (caller.readOnly ? READ_ONLY_NOTE : "") },
  );
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: toolSchemas({ readOnly: caller.readOnly }) as never }));
  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const { name, arguments: args } = req.params;
    try {
      const result = await callTool(name, (args ?? {}) as Record<string, unknown>, { actor: caller.actor, readOnly: caller.readOnly });
      return { content: [{ type: "text", text: JSON.stringify(result) }] };
    } catch (err) {
      return { content: [{ type: "text", text: `Error: ${(err as Error).message}` }], isError: true };
    }
  });
  return server;
}

export async function handleMcp(request: Request, caller: OpsCaller): Promise<Response> {
  const server = buildServer(caller);
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server.connect(transport);
  try {
    return await transport.handleRequest(request);
  } finally {
    // Stateless: one server per request. Close after the response body is produced.
    queueMicrotask(() => {
      transport.close().catch(() => undefined);
      server.close().catch(() => undefined);
    });
  }
}

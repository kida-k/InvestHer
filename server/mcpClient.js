import path from 'path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

let clientInstance = null;
let toolsCache = null;

// Lazily connect once and reuse the same client for the life of the server process --
// spawning a new child process per request would be slow and wasteful.
async function getClient() {
  if (clientInstance) return clientInstance;

  const transport = new StdioClientTransport({
    command: 'node',
    args: [path.resolve(process.cwd(), 'mcp-server.js')],
  });

  clientInstance = new Client({ name: 'investher-backend', version: '1.0.0' }, { capabilities: {} });
  await clientInstance.connect(transport);
  return clientInstance;
}

// Returns MCP tools converted into OpenAI/OpenRouter's function-calling shape.
// MCP's inputSchema and OpenAI's parameters field are both JSON Schema, so this is a direct map.
export async function getToolsForOpenRouter() {
  if (toolsCache) return toolsCache;

  const client = await getClient();
  const { tools } = await client.listTools();

  toolsCache = tools.map((tool) => ({
    type: 'function',
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.inputSchema,
    },
  }));

  return toolsCache;
}

export async function callMcpTool(name, args) {
  const client = await getClient();
  const result = await client.callTool({ name, arguments: args });
  const textBlock = result.content?.find((c) => c.type === 'text');
  try {
    return JSON.parse(textBlock?.text ?? '{}');
  } catch {
    return textBlock?.text ?? null;
  }
}
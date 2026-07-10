import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { getMarketContext, getStockRecommendations } from './financeService.js';

const server = new Server(
  { name: 'investher-finance-mcp', version: '1.0.0' },
  { capabilities: { tools: {} } }
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: 'get_market_context',
      description: 'Fetch current price and recent performance for a given stock or ETF ticker.',
      inputSchema: {
        type: 'object',
        properties: {
          symbol: { type: 'string', description: 'Stock or ETF ticker, e.g. SPY' },
        },
        required: ['symbol'],
      },
    },
    {
      name: 'get_stock_recommendations',
      description:
        'Get beginner-appropriate ETF/fund suggestions, or individual stock options if the user has surplus beyond their core investing goal. Use this when the user asks where to invest, not just for a price lookup.',
      inputSchema: {
        type: 'object',
        properties: {
          riskTolerance: {
            type: 'string',
            enum: ['conservative', 'moderate', 'aggressive'],
            description: "User's stated risk tolerance",
          },
          hasSurplus: {
            type: 'boolean',
            description: 'Whether the user has investing capacity beyond their core monthly goal',
          },
        },
        required: ['riskTolerance'],
      },
    },
  ],
}));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params;
  let result;

  if (name === 'get_market_context') {
    result = await getMarketContext(args?.symbol || 'SPY');
  } else if (name === 'get_stock_recommendations') {
    result = getStockRecommendations(args?.riskTolerance || 'moderate', Boolean(args?.hasSurplus));
  } else {
    throw new Error(`Unknown tool: ${name}`);
  }

  return {
    content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
  };
});

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error('InvestHer MCP server started');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
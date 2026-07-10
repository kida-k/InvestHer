import fs from 'fs';
import path from 'path';
import { getToolsForOpenRouter, callMcpTool } from './mcpClient.js';

const workspaceRoot = process.cwd();
const BANK_FILE = 'BankAccount.json';
const FIDELITY_FILE = 'Fidelity.json';
const MARKET_FILE = 'market_data.json';

function findDataFile(filename) {
  const candidates = [
    path.resolve(workspaceRoot, filename),
    path.resolve(workspaceRoot, '..', filename),
    path.resolve(workspaceRoot, 'server', filename),
    path.resolve(workspaceRoot, '..', 'server', filename),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

function loadJsonFile(filename) {
  const resolvedPath = findDataFile(filename);
  if (!resolvedPath) {
    console.warn(`Could not locate ${filename}`);
    return null;
  }
  try {
    return JSON.parse(fs.readFileSync(resolvedPath, 'utf8'));
  } catch (error) {
    console.warn(`Unable to read ${filename}:`, error.message);
    return null;
  }
}

function summarizeFidelity(fidelityData, userId) {
  if (!fidelityData) return null;
  const users = Array.isArray(fidelityData.users) ? fidelityData.users : [];
  const user = userId ? users.find((u) => u.user_id === userId) : users[0];
  const firstAccount = user?.accounts?.[0];
  const holdings = Array.isArray(firstAccount?.holdings) ? firstAccount.holdings : [];
  return {
    userId: user?.user_id || null,
    accountType: firstAccount?.account_type || null,
    totalValue: firstAccount?.total_value || 0,
    cashAvailable: firstAccount?.cash_available || 0,
    holdingCount: holdings.length,
    holdings: holdings.slice(0, 5),
  };
}

function buildUserContextFromFiles(input = {}) {
  const bankData = loadJsonFile(BANK_FILE);
  const fidelityData = loadJsonFile(FIDELITY_FILE);
  const users = Array.isArray(bankData?.users) ? bankData.users : [];
  const user = input.userId ? users.find((u) => u.user_id === input.userId) : users[0];
  const transactions = Array.isArray(user?.transactions) ? user.transactions : [];

  const spendingHabits = transactions
    .filter((t) => Number(t.amount) < 0)
    .reduce((acc, t) => {
      const category = (t.category || 'misc').toString().replace(/\s+/g, '_');
      acc[category] = (acc[category] || 0) + Math.abs(Number(t.amount) || 0);
      return acc;
    }, {});

  const sortedSpending = Object.entries(spendingHabits)
    .sort(([, a], [, b]) => Number(b) - Number(a))
    .slice(0, 8)
    .reduce((acc, [k, v]) => ({ ...acc, [k]: Math.round(Number(v)) }), {});

  const incomeTxns = transactions.filter((t) => Number(t.amount) > 0);
  const totalIncome = incomeTxns.reduce((sum, t) => sum + Number(t.amount || 0), 0);
  let monthlyIncome = Number(input.monthlyIncome || 0);
  if (incomeTxns.length > 0) {
    const dates = incomeTxns.map((t) => new Date(t.date).getTime());
    const spanMonths = Math.max((Math.max(...dates) - Math.min(...dates)) / 86400000 / 30, 1);
    monthlyIncome = Math.round(totalIncome / spanMonths);
  }

  const targetInvestmentAmount = Number(input.targetInvestmentAmount || 300);
  const fidelitySummary = summarizeFidelity(fidelityData, input.userId);

  return {
    userId: user?.user_id || null,
    spending_habits: sortedSpending,
    checking_balance: Number(user?.checking?.balance || input.checkingAccountBalance || 0),
    monthly_income: monthlyIncome,
    target_investment_amount: targetInvestmentAmount,
    risk_tolerance: input.riskTolerance || 'moderate',
    fidelity_summary: fidelitySummary,
    bank_summary: user
      ? { name: user.name || null, checkingBalance: Number(user.checking?.balance || 0), savingsBalance: Number(user.savings?.balance || 0) }
      : null,
    // used downstream to decide whether "explore individual stocks" should even be offered
    has_surplus: fidelitySummary ? fidelitySummary.cashAvailable > targetInvestmentAmount : false,
  };
}

// ── Tool implementations (these are what the MCP server actually calls) ──

const marketCache = new Map();
const MARKET_CACHE_TTL_MS = 15 * 60 * 1000;

export async function getMarketContext(symbol = 'SPY') {
  const cached = marketCache.get(symbol);
  if (cached && Date.now() - cached.fetchedAt < MARKET_CACHE_TTL_MS) return cached.data;

  const apiKey = process.env.STOCKS_API_KEY;
  if (!apiKey) return null;

  try {
    const response = await fetch(
      `https://www.alphavantage.co/query?function=GLOBAL_QUOTE&symbol=${encodeURIComponent(symbol)}&apikey=${apiKey}`
    );
    if (!response.ok) return null;
    const payload = await response.json();
    const quote = payload['Global Quote'];
    if (!quote) return null;

    const data = {
      symbol,
      price: quote['05. price'],
      change: quote['09. change'],
      changePercent: quote['10. change percent'],
    };
    marketCache.set(symbol, { data, fetchedAt: Date.now() });
    return data;
  } catch (error) {
    console.warn('Alpha Vantage lookup failed:', error.message);
    return cached?.data ?? null;
  }
}

export function getStockRecommendations(riskTolerance = 'moderate', hasSurplus = false) {
  const marketData = loadJsonFile(MARKET_FILE);
  if (!marketData) return null;

  const beginnerOptions = marketData.recommended_for_beginners || [];
  const result = { beginner_friendly: beginnerOptions };

  // Individual stocks only surface if the user has room beyond their core goal --
  // mirrors the same gating rule used in the UI (Found Money detail screen).
  if (hasSurplus) {
    result.explore_individual_stocks = marketData.explore_individual_stocks || [];
  }
  return result;
}

// ── LLM call with real tool-calling through the MCP client ──

const SYSTEM_PROMPT = `You are a concise financial education assistant for InvestHer, a beginner investing app.
You explain concepts and illustrate estimates using the user's own numbers -- you never guarantee outcomes
and never push a specific trade as certain. Use the available tools when you need live market data or
fund/stock suggestions -- do not guess at prices or make up recommendations.

Once you have what you need, respond with ONLY a JSON object, no markdown fences, no preamble:
{
  "recommendation": "invest_now" | "wait" | "invest_less" | "explore_alternatives",
  "headline": string,   // max 10 words
  "reasoning": string,  // max 25 words, one sentence
  "next_step": string   // max 12 words, imperative
}
No text outside the JSON object.`;

async function callOpenRouter(messages, tools) {
  const apiKey = process.env.OPEN_ROUTER_API_KEY;
  if (!apiKey) return null;

  const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      'HTTP-Referer': 'https://investher.local',
      'X-Title': 'InvestHer',
    },
    body: JSON.stringify({
      model: 'openai/gpt-4o-mini',
      messages,
      tools,
      tool_choice: tools ? 'auto' : undefined,
    }),
  });

  if (!response.ok) {
    console.warn('OpenRouter request failed:', response.status, await response.text());
    return null;
  }
  const data = await response.json();
  return data?.choices?.[0]?.message || null;
}

async function getAiAdvice(userContext, question) {
  const tools = await getToolsForOpenRouter();
  const messages = [
    { role: 'system', content: SYSTEM_PROMPT },
    { role: 'user', content: `User context:\n${JSON.stringify(userContext, null, 2)}\n\nQuestion:\n${question}` },
  ];

  const toolsUsed = [];
  let message = await callOpenRouter(messages, tools);
  if (!message) return { advice: null, toolsUsed };

  // Allow up to 2 rounds of tool calls before forcing a final answer --
  // enough for "check price" + "get recommendations" without risking a loop.
  for (let round = 0; round < 2 && message.tool_calls?.length; round++) {
    messages.push(message);

    for (const call of message.tool_calls) {
      const args = JSON.parse(call.function.arguments || '{}');
      const result = await callMcpTool(call.function.name, args); // <-- real MCP call
      toolsUsed.push({ name: call.function.name, arguments: args });

      messages.push({
        role: 'tool',
        tool_call_id: call.id,
        content: JSON.stringify(result),
      });
    }

    message = await callOpenRouter(messages, tools);
    if (!message) return { advice: null, toolsUsed };
  }

  try {
    const advice = JSON.parse((message.content || '{}').replace(/```json|```/g, '').trim());
    return { advice, toolsUsed };
  } catch {
    return { advice: null, toolsUsed };
  }
}

export async function analyzeFinances(input = {}) {
  const userContext = input.user_context || buildUserContextFromFiles(input);
  const symbol = input.symbol || input.stockSymbol || 'SPY';
  const question =
    input.question ||
    `Should I put my $${input.targetInvestmentAmount || userContext.target_investment_amount || 300} into ${symbol} given my situation?`;

  const { advice, toolsUsed } = await getAiAdvice(userContext, question);

  return {
    success: true,
    user_context: userContext,
    question,
    advice, // { recommendation, headline, reasoning, next_step }
    tools_used: toolsUsed, // real record of what the model actually decided to call, via MCP
  };
}
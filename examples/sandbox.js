import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { Board } from '../src/board.js';
import { addBot } from '../src/config.js';
import { createGateway } from '../src/http.js';

export async function listen(server) {
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return `http://127.0.0.1:${server.address().port}`;
}

export async function call(client, name, args = {}) {
  const result = await client.callTool({ name, arguments: args });
  if (result.isError) throw new Error(result.content[0].text);
  return result.structuredContent;
}

// Both sides use real MCP transports. Only the agents and the test site are simulated.
export async function sandbox({ webhookUrl = '', remoteOwner = false } = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'fatherbridge-'));
  const board = new Board(directory);
  const ownerToken = remoteOwner ? randomBytes(32).toString('hex') : undefined;
  const gateway = createGateway(board, ownerToken);
  const origin = await listen(gateway);
  const clients = [];
  const profiles = {};
  async function connect(transport) {
    const client = new Client({ name: 'sandbox', version: '1.0.0' });
    clients.push(client);
    await client.connect(transport);
    return client;
  }
  function remote(name, token) {
    return connect(new StreamableHTTPClientTransport(new URL(`/mcp/${name}`, origin), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    }));
  }
  async function close() {
    await Promise.allSettled(clients.map(client => client.close()));
    await new Promise(resolve => gateway.close(resolve));
    board.close();
    rmSync(directory, { recursive: true, force: true });
  }
  try {
    for (const name of ['qa', 'reviewer']) {
      const file = addBot(name, directory);
      const bot = JSON.parse(readFileSync(file, 'utf8'));
      if (name === 'qa') {
        bot.allowedOrigins = ['https://staging.example.test'];
        if (webhookUrl) {
          bot.webhookUrl = webhookUrl;
          bot.webhookKey = randomBytes(32).toString('hex');
        }
        writeFileSync(file, JSON.stringify(bot));
      }
      profiles[name] = bot;
    }
    const opencode = remoteOwner ? await remote('opencode', ownerToken) : await connect(new StdioClientTransport({
      command: process.execPath,
      args: [join(import.meta.dirname, '../src/opencode.js')],
      env: { FATHERBRIDGE_HOME: directory },
    }));
    const qa = await remote('qa', profiles.qa.connectorToken);
    return { directory, board, profiles, origin, opencode, qa, remote, close };
  } catch (error) {
    await close();
    throw error;
  }
}

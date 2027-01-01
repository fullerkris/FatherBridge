import { timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { owner, profiles } from './config.js';
import { createMcp } from './mcp.js';

function authorized(board, actor, header, openCodeToken) {
  if (!/^Bearer [a-f0-9]{64}$/i.test(header)) return false;
  const bots = profiles(board.directory);
  const expected = actor === owner ? openCodeToken : bots.get(actor)?.connectorToken;
  if (!expected) return false;
  if (openCodeToken && [...bots.values()].some(bot => bot.connectorToken === openCodeToken)) return false;
  return timingSafeEqual(Buffer.from(header.slice(7)), Buffer.from(expected));
}

export function createGateway(board, openCodeToken) {
  if (openCodeToken !== undefined && !/^[a-f0-9]{64}$/.test(openCodeToken)) {
    throw new Error('FATHERBRIDGE_OPENCODE_TOKEN must be 64 random lowercase hex characters.');
  }
  return createServer({ requestTimeout: 15_000 }, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      // Only non-browser MCP clients behind an HTTPS reverse proxy are intended.
      if (req.headers.origin !== undefined) return res.writeHead(403).end();
      const actor = /^\/mcp\/([a-z][a-z0-9_-]{0,47})$/.exec(req.url)?.[1];
      if (!actor) return res.writeHead(404).end();
      if (!authorized(board, actor, req.headers.authorization, openCodeToken)) {
        return res.writeHead(401, { 'WWW-Authenticate': 'Bearer realm="FatherBridge"' }).end();
      }
      if (req.method !== 'POST') return res.writeHead(405, { Allow: 'POST' }).end();

      let bytes = 0;
      const chunks = [];
      for await (const chunk of req) {
        bytes += chunk.length;
        if (bytes > 128 * 1024) return res.writeHead(413).end();
        chunks.push(chunk);
      }
      let body;
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        return res.writeHead(400).end();
      }

      // Stateless requests never share a transport or an authenticated principal.
      const server = createMcp(board, actor);
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined, enableJsonResponse: true,
      });
      res.once('close', () => server.close().catch(() => {}));
      await server.connect(transport);
      await transport.handleRequest(req, res, body);
    } catch {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    }
  });
}

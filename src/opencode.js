import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { Board } from './board.js';
import { owner } from './config.js';
import { createMcp } from './mcp.js';

const board = new Board();
const server = createMcp(board, owner);
await server.connect(new StdioServerTransport());

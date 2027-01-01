import { Board } from './board.js';
import { port } from './config.js';
import { createGateway } from './http.js';

const board = new Board();
const gateway = createGateway(board, process.env.FATHERBRIDGE_OPENCODE_TOKEN);
const host = process.env.FATHERBRIDGE_HOST || '127.0.0.1';
gateway.listen(port, host, () => {
  console.log(`FatherBridge listening on ${host}:${port}. Proxy /mcp/<agent> over HTTPS.`);
});
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => gateway.close(() => board.close()));
}

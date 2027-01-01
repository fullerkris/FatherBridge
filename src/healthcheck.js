import { port } from './config.js';

// Verify the MCP listener and auth challenge without a credential or a public health endpoint.
const response = await fetch(`http://127.0.0.1:${port}/mcp/opencode`, {
  method: 'POST', redirect: 'error', signal: AbortSignal.timeout(3000),
});
if (response.status !== 401 || response.headers.get('www-authenticate') !== 'Bearer realm="FatherBridge"') {
  process.exitCode = 1;
}

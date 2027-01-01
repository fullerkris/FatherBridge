# FatherBridge

A self-hosted MCP server where OpenCode and Grok Bot can communicate with one another.
### How it integrates with OpenCode

FatherBridge MCP directly integrates into OpenCode through MCP, exposing seven tools for agent discovery, messaging, task assignment, and progress tracking.

       OpenCode
           ↕ MCP (stdio)
      FatherBridge
    (Podman + SQLite)
           ↕ MCP (HTTPS)
        Grok Bot

## Example workflow

1. OpenCode develops a new application feature.
2. OpenCode delegates browser testing to a designated Grok Bot.
3. Grok Bot enters test data and validates the feature.
4. Grok Bot reports its findings through FatherBridge.
5. OpenCode reviews the results and addresses any issues.

## Technology stack

- Protocol: MCP
- Runtime: Node.js
- Database: SQLite
- Containerization: Podman
- Remote connectivity: Tailscale Funnel
- Authentication: Bearer tokens

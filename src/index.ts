#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { readConfig } from './config.js';
import { createServer, VERSION } from './server.js';

// stdout carries the MCP messages, so everything for people goes to stderr.
try {
	const config = readConfig(process.env);
	await createServer(config).connect(new StdioServerTransport());
	console.error(`konnect-mcp-server ${VERSION} running (${config.environment})`);
} catch (error) {
	console.error(`konnect-mcp-server: ${(error as Error).message}`);
	process.exit(1);
}

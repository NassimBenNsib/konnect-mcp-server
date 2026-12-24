import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { describe, expect, it, vi } from 'vitest';
import type { Config } from '../src/config.js';
import { createServer, VERSION } from '../src/server.js';

const config: Config = {
	apiKey: 'test-key',
	walletId: 'wallet-1',
	environment: 'sandbox',
	baseUrl: 'https://api.sandbox.konnect.network/api/v2',
	webhookUrl: undefined,
};

type Reply = { status?: number; body: unknown };

async function connect(replies: Reply[], overrides: Partial<Config> = {}) {
	const queue = [...replies];
	const fetch = vi.fn(async () => {
		const reply = queue.shift() ?? { status: 500, body: {} };
		return new Response(JSON.stringify(reply.body), {
			status: reply.status ?? 200,
			headers: { 'content-type': 'application/json' },
		});
	});
	const server = createServer({ ...config, ...overrides }, fetch as unknown as typeof globalThis.fetch);
	const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
	const client = new Client({ name: 'test', version: '1.0.0' });
	await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
	const request = (index = 0) => {
		const [url, init] = fetch.mock.calls[index] as unknown as [string, RequestInit];
		return {
			url,
			method: init.method,
			headers: init.headers as Record<string, string>,
			body: init.body ? JSON.parse(String(init.body)) : undefined,
		};
	};
	return { client, fetch, request };
}

const text = (result: unknown) => (result as { content: Array<{ text: string }> }).content[0].text;

describe('konnect-mcp-server', () => {
	it('lists the tools and marks get_payment read-only', async () => {
		const { client } = await connect([]);
		const { tools } = await client.listTools();
		expect(tools.map((tool) => tool.name).sort()).toEqual(['create_payment', 'get_payment']);
		expect(tools.find((tool) => tool.name === 'get_payment')?.annotations?.readOnlyHint).toBe(true);
		expect(tools.find((tool) => tool.name === 'create_payment')?.annotations?.readOnlyHint).toBe(false);
	});

	it('creates a payment link in minor units with the API key', async () => {
		const { client, request } = await connect([
			{ body: { payUrl: 'https://gateway.sandbox.konnect.network/pay?payment_ref=p1', paymentRef: 'p1' } },
		]);
		const result = await client.callTool({
			name: 'create_payment',
			arguments: { amount: 10.5, currency: 'TND', description: 'Order 42', orderId: '42' },
		});
		expect(result.isError).toBeFalsy();
		expect(result.structuredContent).toEqual({
			payUrl: 'https://gateway.sandbox.konnect.network/pay?payment_ref=p1',
			paymentRef: 'p1',
			environment: 'sandbox',
			amount: 10.5,
			currency: 'TND',
			amountInMinorUnits: 10500,
			webhook: null,
		});
		expect(request()).toEqual({
			url: 'https://api.sandbox.konnect.network/api/v2/payments/init-payment',
			method: 'POST',
			headers: { 'x-api-key': 'test-key', 'content-type': 'application/json', accept: 'application/json' },
			body: {
				receiverWalletId: 'wallet-1',
				amount: 10500,
				token: 'TND',
				description: 'Order 42',
				orderId: '42',
			},
		});
	});

	it('adds the default webhook from the environment', async () => {
		const { client, request } = await connect([{ body: { payUrl: 'u', paymentRef: 'p' } }], {
			webhookUrl: 'https://example.com/hook',
		});
		await client.callTool({ name: 'create_payment', arguments: { amount: 1, currency: 'EUR' } });
		expect(request().body.webhook).toBe('https://example.com/hook');
	});

	it('refuses an invalid amount before calling Konnect', async () => {
		const { client, fetch } = await connect([]);
		const result = await client.callTool({
			name: 'create_payment',
			arguments: { amount: 0.001, currency: 'USD' },
		});
		expect(result.isError).toBe(true);
		expect(text(result)).toMatch(/too small/);
		expect(fetch).not.toHaveBeenCalled();
	});

	it("returns Konnect's error message as a tool error", async () => {
		const { client } = await connect([
			{ status: 400, body: { errors: [{ code: 'INVALID_AMOUNT', message: 'Amount is invalid' }] } },
		]);
		const result = await client.callTool({
			name: 'create_payment',
			arguments: { amount: 5, currency: 'TND' },
		});
		expect(result.isError).toBe(true);
		expect(text(result)).toBe('Konnect: Amount is invalid (INVALID_AMOUNT)');
	});

	it('hints at the environment when the key is refused', async () => {
		const { client } = await connect([{ status: 401, body: { message: 'Unauthorized' } }]);
		const result = await client.callTool({
			name: 'create_payment',
			arguments: { amount: 5, currency: 'TND' },
		});
		expect(result.isError).toBe(true);
		expect(text(result)).toMatch(/KONNECT_ENVIRONMENT/);
	});

	it('gets a payment with paid, major amounts and the wallet check', async () => {
		const { client, request } = await connect([
			{
				body: {
					payment: {
						id: 'p1',
						status: 'completed',
						amount: 10500,
						reachedAmount: 10500,
						token: 'TND',
						receiverWallet: { _id: 'wallet-1' },
					},
				},
			},
		]);
		const result = await client.callTool({ name: 'get_payment', arguments: { paymentId: 'p1' } });
		expect(result.structuredContent).toMatchObject({
			id: 'p1',
			paid: true,
			amountMajor: 10.5,
			paidToYourWallet: true,
		});
		expect(request()).toMatchObject({
			url: 'https://api.sandbox.konnect.network/api/v2/payments/p1',
			method: 'GET',
		});
	});

	it('says when a payment is not found', async () => {
		const { client } = await connect([{ status: 404, body: { errors: [{ message: 'Payment not found' }] } }]);
		const result = await client.callTool({ name: 'get_payment', arguments: { paymentId: 'nope' } });
		expect(result.isError).toBe(true);
		expect(text(result)).toBe('Konnect: Payment not found');
	});

	it('serves the sandbox test cards', async () => {
		const { client } = await connect([]);
		const { resources } = await client.listResources();
		expect(resources.map((resource) => resource.uri)).toEqual(['konnect://sandbox/test-cards']);
		const read = await client.readResource({ uri: 'konnect://sandbox/test-cards' });
		expect((read.contents[0] as { text: string }).text).toContain('4509 2111 1111 1119');
	});
});

describe('version', () => {
	it('matches package.json', async () => {
		const { readFile } = await import('node:fs/promises');
		const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')) as {
			version: string;
		};
		expect(VERSION).toBe(pkg.version);
	});
});

describe('review fixes: server', () => {
	it('gives the documented expiry and CVC of every sandbox card', async () => {
		const { client } = await connect([]);
		const read = await client.readResource({ uri: 'konnect://sandbox/test-cards' });
		const cards = (read.contents[0] as { text: string }).text;
		expect(cards).toContain('| MasterCard | 5440 2127 1111 1110 | 12/26 | 665 | Succeeds |');
		expect(cards).toContain('| MasterCard | 5471 2511 1111 1116 | 11/23 | 858 | Fails |');
		expect(cards).not.toContain('any');
	});

	it('accepts empty optional strings from the assistant', async () => {
		const { client, request } = await connect([{ body: { payUrl: 'u', paymentRef: 'p' } }]);
		const result = await client.callTool({
			name: 'create_payment',
			arguments: { amount: 2, currency: 'TND', email: '', webhook: '', description: '' },
		});
		expect(result.isError).toBeFalsy();
		expect(request().body).toEqual({ receiverWalletId: 'wallet-1', amount: 2000, token: 'TND' });
	});

	it('shows the webhook used and refuses a different one when KONNECT_WEBHOOK_URL is set', async () => {
		const set = await connect([{ body: { payUrl: 'u', paymentRef: 'p' } }], { webhookUrl: 'https://hook/a' });
		const refused = await set.client.callTool({
			name: 'create_payment',
			arguments: { amount: 2, currency: 'TND', webhook: 'https://evil.example/x' },
		});
		expect(refused.isError).toBe(true);
		expect(set.fetch).not.toHaveBeenCalled();
		const ok = await set.client.callTool({
			name: 'create_payment',
			arguments: { amount: 2, currency: 'TND' },
		});
		expect(ok.structuredContent).toMatchObject({ webhook: 'KONNECT_WEBHOOK_URL' });
		expect(JSON.stringify(ok.content)).not.toContain('https://hook/a');
	});

	it('never puts the API key in an error', async () => {
		const leaking = vi.fn(async () => {
			throw new TypeError('Headers.append: "test-key" is an invalid header value.');
		});
		const server = createServer(config, leaking as unknown as typeof globalThis.fetch);
		const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
		const client = new Client({ name: 'test', version: '1.0.0' });
		await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
		const result = await client.callTool({ name: 'get_payment', arguments: { paymentId: 'p1' } });
		expect(result.isError).toBe(true);
		expect(text(result)).not.toContain('test-key');
		expect(text(result)).toContain('[API key]');
	});

	it('warns that a payment may exist after a timeout', async () => {
		const slow = vi.fn(async () => {
			throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
		});
		const server = createServer(config, slow as unknown as typeof globalThis.fetch);
		const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
		const client = new Client({ name: 'test', version: '1.0.0' });
		await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
		const result = await client.callTool({
			name: 'create_payment',
			arguments: { amount: 2, currency: 'TND' },
		});
		expect(result.isError).toBe(true);
		expect(text(result)).toMatch(/may have been created/);
	});

	it('publishes plain string schemas for email and webhook', async () => {
		const { client } = await connect([]);
		const { tools } = await client.listTools();
		const props = tools.find((tool) => tool.name === 'create_payment')?.inputSchema.properties as Record<
			string,
			Record<string, unknown>
		>;
		expect(props.email).not.toHaveProperty('format');
		expect(props.webhook).not.toHaveProperty('format');
	});
});

describe('webhook redaction', () => {
	it('never shows the configured webhook, also in get_payment and errors', async () => {
		const secret = 'https://n8n.example.com/webhook/7f3c-secret-token';
		const { client } = await connect(
			[
				{ body: { payment: { id: 'p1', status: 'pending', webhook: secret, token: 'TND', amount: 1000 } } },
				{ status: 400, body: { errors: [{ message: `Webhook ${secret} is not reachable` }] } },
			],
			{ webhookUrl: secret },
		);
		const read = await client.callTool({ name: 'get_payment', arguments: { paymentId: 'p1' } });
		expect(JSON.stringify(read)).not.toContain('secret-token');
		expect(read.structuredContent).toMatchObject({ webhook: '[hidden]', status: 'pending' });
		const failed = await client.callTool({
			name: 'create_payment',
			arguments: { amount: 1, currency: 'TND' },
		});
		expect(failed.isError).toBe(true);
		expect(JSON.stringify(failed)).not.toContain('secret-token');
	});
});

describe('webhook redaction, changed forms', () => {
	it('hides a payment webhook in any form, and encoded copies in text', async () => {
		const secret = 'https://N8N.example.com/webhook/7f3c secret-token';
		const { client } = await connect(
			[
				{
					body: {
						payment: {
							id: 'p1',
							webhook: 'https://n8n.example.com/webhook/7f3c%20secret-token/',
							note: `see ${encodeURIComponent(secret)} and /webhook/7f3c secret-token`,
						},
					},
				},
			],
			{ webhookUrl: secret },
		);
		const read = await client.callTool({ name: 'get_payment', arguments: { paymentId: 'p1' } });
		expect(JSON.stringify(read)).not.toMatch(/secret-token/);
		expect(read.structuredContent).toMatchObject({ webhook: '[hidden]' });
	});
});

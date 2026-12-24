import { createRequire } from 'node:module';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import type { Config } from './config.js';
import {
	buildInitPaymentBody,
	CURRENCIES,
	fromMinorUnits,
	KonnectError,
	konnectMessage,
	PAYMENT_METHODS,
	paymentPath,
	shapePayment,
	toMinorUnits,
	type PaymentInput,
} from './konnect.js';

/** From package.json, which sits next to src/ and dist/. */
export const VERSION = (createRequire(import.meta.url)('../package.json') as { version: string }).version;

const TEST_CARDS = `# Konnect sandbox test cards

Only in the sandbox (KONNECT_ENVIRONMENT=sandbox). Never use real cards there.

| Card | Number | Expiry | CVC | Result |
|---|---|---|---|---|
| Visa | 4509 2111 1111 1119 | 12/26 | 748 | Succeeds |
| MasterCard | 5440 2127 1111 1110 | 12/26 | 665 | Succeeds |
| MasterCard | 5471 2511 1111 1116 | 11/23 | 858 | Fails |

From Konnect's documentation (https://docs.konnect.network/docs/en/overview/environments). If an expiry date has passed, check that page for new cards.
`;

async function readBody(response: Response): Promise<unknown> {
	const raw = await response.text();
	try {
		return JSON.parse(raw);
	} catch {
		return raw;
	}
}

type Redact = (text: string) => string;

/**
 * The ways a webhook URL can come back: as given, normalized, percent-encoded, and its
 * path with query (which holds any token), longest first so each is replaced whole.
 */
function webhookForms(url: string | undefined): string[] {
	if (!url) return [];
	const forms = new Set([url]);
	try {
		const parsed = new URL(url);
		forms.add(parsed.href);
		const tail = parsed.pathname + parsed.search;
		for (const part of [tail, decodeURIComponent(tail)]) if (part.length >= 8) forms.add(part);
	} catch {
		// not a URL: only the text as given is hidden
	}
	for (const form of [...forms]) {
		forms.add(encodeURIComponent(form));
		forms.add(form.replace(/\/+$/, ''));
	}
	return [...forms].filter((form) => form.length >= 8).sort((a, b) => b.length - a.length);
}

/** Replaces the secrets in every string of a value, however deeply nested. */
function redactValue(value: unknown, redact: Redact): unknown {
	if (typeof value === 'string') return redact(value);
	if (Array.isArray(value)) return value.map((entry) => redactValue(entry, redact));
	if (typeof value === 'object' && value !== null) {
		return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, redactValue(entry, redact)]));
	}
	return value;
}

function result(data: Record<string, unknown>, redact: Redact): CallToolResult {
	const safe = redactValue(data, redact) as Record<string, unknown>;
	return { content: [{ type: 'text', text: JSON.stringify(safe, null, 2) }], structuredContent: safe };
}

function failure(error: unknown, redact: Redact): CallToolResult {
	const message =
		error instanceof KonnectError
			? error.message
			: `Konnect could not be reached: ${(error as Error).message}`;
	return { content: [{ type: 'text', text: redact(message) }], isError: true };
}

function isTimeout(error: unknown): boolean {
	const name = (error as { name?: unknown })?.name;
	return name === 'TimeoutError' || name === 'AbortError';
}

/** The MCP server, with Konnect reached through `fetch` (replaced in tests). */
export function createServer(config: Config, fetch: typeof globalThis.fetch = globalThis.fetch): McpServer {
	// Nothing the assistant sees may hold the key or the operator's webhook URL (which
	// may carry a secret token): a message from fetch can quote the request headers, and
	// Konnect's payment can include its webhook.
	const secrets: Array<[string, string]> = [[config.apiKey, '[API key]']];
	for (const form of webhookForms(config.webhookUrl)) secrets.push([form, 'KONNECT_WEBHOOK_URL']);
	const redact: Redact = (text) =>
		secrets.reduce((out, [secret, name]) => out.split(secret).join(name), text);

	const server = new McpServer(
		{ name: 'konnect-mcp-server', version: VERSION },
		{
			instructions:
				`Konnect (konnect.network) is a Tunisian payment gateway. This server is connected to the ${config.environment} environment. ` +
				'create_payment makes a payment link for the configured wallet; no money moves until someone pays it. ' +
				'get_payment reads a payment by its paymentRef. Before treating an order as paid, check paid, paidToYourWallet, the amount and the orderId.',
		},
	);

	async function call(method: 'GET' | 'POST', path: string, body?: unknown): Promise<unknown> {
		let response: Response;
		try {
			response = await fetch(`${config.baseUrl}${path}`, {
				method,
				headers: {
					'x-api-key': config.apiKey,
					'content-type': 'application/json',
					accept: 'application/json',
				},
				body: body === undefined ? undefined : JSON.stringify(body),
				signal: AbortSignal.timeout(30_000),
			});
		} catch (error) {
			if (!isTimeout(error)) throw error;
			throw new KonnectError(
				method === 'POST'
					? 'Konnect did not answer within 30 seconds. The payment may have been created anyway: check the Konnect dashboard before creating it again.'
					: 'Konnect did not answer within 30 seconds; try again.',
			);
		}
		const data = await readBody(response);
		if (response.ok) return data;
		const message = konnectMessage(data);
		if (response.status === 401 || response.status === 403) {
			throw new KonnectError(
				`${message ?? 'Konnect refused the API key'} (HTTP ${response.status}). Check KONNECT_API_KEY, and that KONNECT_ENVIRONMENT (now ${config.environment}) is the environment of that key.`,
				response.status,
			);
		}
		throw new KonnectError(message ?? `Konnect answered HTTP ${response.status}`, response.status);
	}

	server.registerTool(
		'create_payment',
		{
			title: 'Create a Konnect payment link',
			description:
				`Creates a payment link (${config.environment}) for the configured Konnect wallet and returns payUrl, to send to the payer, and paymentRef, to check it later with get_payment. ` +
				'The amount is in major units: 10.5 means 10.500 TND or 10.50 EUR.',
			inputSchema: {
				amount: z.number().positive().describe('Amount in major units, for example 10.5'),
				currency: z.enum(CURRENCIES).default('TND').describe('Currency charged'),
				description: z.string().max(500).optional().describe('What the payment is for, shown to the payer'),
				orderId: z.string().max(100).optional().describe('Your order or invoice reference'),
				firstName: z.string().optional().describe("Payer's first name"),
				lastName: z.string().optional().describe("Payer's last name"),
				phoneNumber: z.string().optional().describe("Payer's phone number"),
				email: z.string().optional().describe("Payer's email"),
				acceptedPaymentMethods: z
					.array(z.enum(PAYMENT_METHODS))
					.optional()
					.describe('Payment methods offered: Konnect wallet, bank card, e-DINAR. All when left out.'),
				lifespan: z.number().int().positive().optional().describe('Minutes before the link expires'),
				type: z
					.enum(['immediate', 'partial'])
					.optional()
					.describe('immediate: pay in full at once; partial: may be paid in several parts'),
				checkoutForm: z.boolean().optional().describe('Ask the payer for their details on the payment page'),
				addPaymentFeesToAmount: z.boolean().optional().describe('Make the payer pay the Konnect fees'),
				theme: z.enum(['light', 'dark']).optional().describe('Payment page theme'),
				webhook: z
					.string()
					.optional()
					.describe(
						config.webhookUrl
							? 'Leave out: notifications go to the webhook this server is configured with'
							: 'http(s) URL Konnect calls when the payment changes',
					),
			},
			annotations: {
				readOnlyHint: false,
				destructiveHint: false,
				idempotentHint: false,
				openWorldHint: true,
			},
		},
		async (input) => {
			try {
				const body = buildInitPaymentBody(config.walletId, input as PaymentInput, config.webhookUrl);
				const response = (await call('POST', '/payments/init-payment', body)) as Record<string, unknown>;
				if (typeof response?.payUrl !== 'string') {
					throw new KonnectError(konnectMessage(response) ?? 'Konnect: the response had no payUrl');
				}
				return result(
					{
						payUrl: response.payUrl,
						paymentRef: response.paymentRef,
						environment: config.environment,
						amount: fromMinorUnits(toMinorUnits(input.amount, input.currency), input.currency),
						currency: input.currency,
						amountInMinorUnits: body.amount,
						webhook: body.webhook ?? null,
					},
					redact,
				);
			} catch (error) {
				return failure(error, redact);
			}
		},
	);

	server.registerTool(
		'get_payment',
		{
			title: 'Get a Konnect payment',
			description:
				'Reads a payment by its paymentRef: status, amount and reachedAmount (in minor units, and as amountMajor / reachedAmountMajor), orderId, expirationDate and transactions. ' +
				'paid is true only when the status is completed. paidToYourWallet is false for a payment to another wallet: do not treat it as your payment.',
			inputSchema: { paymentId: z.string().min(1).describe('The paymentRef returned by create_payment') },
			annotations: { readOnlyHint: true, openWorldHint: true },
		},
		async ({ paymentId }) => {
			try {
				const payment = shapePayment(await call('GET', paymentPath(paymentId)), config.walletId);
				// A payment's webhook may carry a secret token, in whatever form Konnect returns it.
				if (typeof payment.webhook === 'string' && payment.webhook !== '') payment.webhook = '[hidden]';
				return result(payment, redact);
			} catch (error) {
				return failure(error, redact);
			}
		},
	);

	server.registerResource(
		'sandbox-test-cards',
		'konnect://sandbox/test-cards',
		{
			title: 'Konnect sandbox test cards',
			description: 'Cards to test payments in the sandbox',
			mimeType: 'text/markdown',
		},
		async (uri) => ({ contents: [{ uri: uri.href, mimeType: 'text/markdown', text: TEST_CARDS }] }),
	);

	return server;
}

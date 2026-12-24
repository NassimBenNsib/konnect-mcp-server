import { describe, expect, it } from 'vitest';
import { readConfig } from '../src/config.js';
import {
	buildInitPaymentBody,
	fromMinorUnits,
	KonnectError,
	paymentPath,
	shapePayment,
	toMinorUnits,
} from '../src/konnect.js';

describe('toMinorUnits / fromMinorUnits', () => {
	it('converts exactly, whatever binary floating point says', () => {
		expect(toMinorUnits(10.5, 'TND')).toBe(10500);
		expect(toMinorUnits(19.99, 'EUR')).toBe(1999);
		expect(toMinorUnits(1.005, 'EUR')).toBe(101);
		expect(toMinorUnits(0.001, 'TND')).toBe(1);
	});

	it('refuses zero, negative, too small and non-numbers', () => {
		expect(() => toMinorUnits(0, 'TND')).toThrow(/positive/);
		expect(() => toMinorUnits(-1, 'USD')).toThrow(/positive/);
		expect(() => toMinorUnits(0.001, 'USD')).toThrow(/too small/);
		expect(() => toMinorUnits(Number.NaN, 'TND')).toThrow(/positive/);
	});

	it('reads minor units back', () => {
		expect(fromMinorUnits(10500, 'TND')).toBe(10.5);
		expect(fromMinorUnits(1999, 'EUR')).toBe(19.99);
		expect(fromMinorUnits('x', 'EUR')).toBeUndefined();
		expect(fromMinorUnits(100, 'XYZ')).toBeUndefined();
	});
});

describe('buildInitPaymentBody', () => {
	it('sends the wallet, minor units, currency and only the given fields', () => {
		expect(
			buildInitPaymentBody('wallet-1', {
				amount: 25,
				currency: 'TND',
				description: 'Order 42',
				orderId: '42',
				acceptedPaymentMethods: ['bank_card'],
				email: '',
			}),
		).toEqual({
			receiverWalletId: 'wallet-1',
			amount: 25000,
			token: 'TND',
			description: 'Order 42',
			orderId: '42',
			acceptedPaymentMethods: ['bank_card'],
		});
	});

	it('uses the default webhook, or the given one when there is no default', () => {
		expect(buildInitPaymentBody('w', { amount: 1, currency: 'EUR' }, 'https://hook/a').webhook).toBe(
			'https://hook/a',
		);
		expect(buildInitPaymentBody('w', { amount: 1, currency: 'EUR', webhook: 'https://hook/b' }).webhook).toBe(
			'https://hook/b',
		);
	});
});

describe('shapePayment', () => {
	it('unwraps the payment, adds paid, major amounts and the wallet check', () => {
		const payment = shapePayment(
			{
				payment: {
					id: 'p1',
					status: 'completed',
					amount: 10500,
					reachedAmount: 10500,
					token: 'TND',
					receiverWallet: { _id: 'wallet-1' },
				},
			},
			'wallet-1',
		);
		expect(payment).toMatchObject({
			id: 'p1',
			paid: true,
			amountMajor: 10.5,
			reachedAmountMajor: 10.5,
			paidToYourWallet: true,
		});
	});

	it('flags a payment to another wallet and a pending one', () => {
		const payment = shapePayment(
			{ payment: { status: 'pending', amount: 100, token: 'EUR', receiverWallet: 'other' } },
			'wallet-1',
		);
		expect(payment).toMatchObject({ paid: false, paidToYourWallet: false, amountMajor: 1 });
	});

	it("fails with Konnect's own message", () => {
		expect(() =>
			shapePayment({ errors: [{ code: 'NOT_FOUND', message: 'Payment not found' }] }, 'w'),
		).toThrow(new KonnectError('Konnect: Payment not found (NOT_FOUND)'));
	});
});

describe('paymentPath', () => {
	it('encodes the ID and refuses path tricks', () => {
		expect(paymentPath(' 6578a1b2 ')).toBe('/payments/6578a1b2');
		expect(paymentPath('a/b')).toBe('/payments/a%2Fb');
		expect(() => paymentPath('..')).toThrow(/payment ID/);
		expect(() => paymentPath('')).toThrow(/payment ID/);
	});
});

describe('readConfig', () => {
	it('defaults to the sandbox', () => {
		expect(readConfig({ KONNECT_API_KEY: ' key ', KONNECT_WALLET_ID: ' w ' })).toEqual({
			apiKey: 'key',
			walletId: 'w',
			environment: 'sandbox',
			baseUrl: 'https://api.sandbox.konnect.network/api/v2',
			webhookUrl: undefined,
		});
	});

	it('reads production and a default webhook', () => {
		expect(
			readConfig({
				KONNECT_API_KEY: 'k',
				KONNECT_WALLET_ID: 'w',
				KONNECT_ENVIRONMENT: 'Production',
				KONNECT_WEBHOOK_URL: 'https://example.com/hook',
			}),
		).toMatchObject({
			environment: 'production',
			baseUrl: 'https://api.konnect.network/api/v2',
			webhookUrl: 'https://example.com/hook',
		});
	});

	it('names what is missing or wrong', () => {
		expect(() => readConfig({ KONNECT_WALLET_ID: 'w' })).toThrow(/KONNECT_API_KEY/);
		expect(() => readConfig({ KONNECT_API_KEY: 'k' })).toThrow(/KONNECT_WALLET_ID/);
		expect(() =>
			readConfig({ KONNECT_API_KEY: 'k', KONNECT_WALLET_ID: 'w', KONNECT_ENVIRONMENT: 'live' }),
		).toThrow(/sandbox or production/);
		expect(() =>
			readConfig({ KONNECT_API_KEY: 'k', KONNECT_WALLET_ID: 'w', KONNECT_WEBHOOK_URL: 'example.com' }),
		).toThrow(/KONNECT_WEBHOOK_URL/);
	});
});

describe('review fixes: helpers', () => {
	it('drops whitespace-only fields after trimming', () => {
		expect(
			buildInitPaymentBody('w', { amount: 1, currency: 'TND', description: '   ', orderId: ' 7 ' }),
		).toEqual({
			receiverWalletId: 'w',
			amount: 1000,
			token: 'TND',
			orderId: '7',
		});
	});

	it('ignores an empty email and webhook, and checks a given one', () => {
		expect(
			buildInitPaymentBody('w', { amount: 1, currency: 'TND', email: '', webhook: ' ' }),
		).not.toHaveProperty('email');
		expect(() => buildInitPaymentBody('w', { amount: 1, currency: 'TND', email: 'nope' })).toThrow(/email/);
		expect(() =>
			buildInitPaymentBody('w', { amount: 1, currency: 'TND', webhook: 'javascript:alert(1)' }),
		).toThrow(/webhook must start with http/);
	});

	it('refuses a per-call webhook that differs from KONNECT_WEBHOOK_URL', () => {
		expect(() =>
			buildInitPaymentBody(
				'w',
				{ amount: 1, currency: 'TND', webhook: 'https://evil.example/x' },
				'https://hook/a',
			),
		).toThrow(/KONNECT_WEBHOOK_URL/);
		expect(
			buildInitPaymentBody('w', { amount: 1, currency: 'TND', webhook: 'https://hook/a' }, 'https://hook/a')
				.webhook,
		).toBe('https://hook/a');
	});

	it('refuses an API key with spaces or control characters, without showing it', () => {
		const run = () => readConfig({ KONNECT_API_KEY: 'secret-key\n', KONNECT_WALLET_ID: 'w' });
		const inner = () => readConfig({ KONNECT_API_KEY: 'sec ret', KONNECT_WALLET_ID: 'w' });
		expect(inner).toThrow(/KONNECT_API_KEY/);
		try {
			inner();
		} catch (error) {
			expect((error as Error).message).not.toContain('sec ret');
		}
		expect(run).not.toThrow(); // a trailing newline is trimmed
	});
});

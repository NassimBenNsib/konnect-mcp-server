export const SANDBOX_URL = 'https://api.sandbox.konnect.network/api/v2';
export const PRODUCTION_URL = 'https://api.konnect.network/api/v2';

export type KonnectEnvironment = 'sandbox' | 'production';
export const CURRENCIES = ['TND', 'EUR', 'USD'] as const;
export type KonnectCurrency = (typeof CURRENCIES)[number];
export const PAYMENT_METHODS = ['wallet', 'bank_card', 'e-DINAR'] as const;

/** Decimal places of each currency's minor unit (millimes for TND, centimes for EUR/USD). */
const DECIMALS: Record<string, number> = { TND: 3, EUR: 2, USD: 2 };

/** A refusal with a message meant for the person using the assistant. */
export class KonnectError extends Error {
	constructor(
		message: string,
		readonly status?: number,
	) {
		super(message);
		this.name = 'KonnectError';
	}
}

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Converts an amount in major units (10.5 TND) to Konnect's whole minor units (10500).
 * Scales in decimal notation, so binary floating point cannot shift it (1.005 EUR → 101).
 */
export function toMinorUnits(amount: number, currency: KonnectCurrency): number {
	if (!Number.isFinite(amount) || amount <= 0) throw new KonnectError('The amount must be a positive number');
	const minor = Math.round(Number(`${amount}e${DECIMALS[currency]}`));
	if (!Number.isSafeInteger(minor) || minor <= 0) {
		throw new KonnectError(`The amount is too small or too large for ${currency}`);
	}
	return minor;
}

/** Minor units back to major units, or undefined when either is unknown. */
export function fromMinorUnits(amount: unknown, currency: unknown): number | undefined {
	const decimals = typeof currency === 'string' ? DECIMALS[currency] : undefined;
	if (decimals === undefined || typeof amount !== 'number' || !Number.isFinite(amount)) return undefined;
	return Number(`${amount}e-${decimals}`);
}

export interface PaymentInput {
	amount: number;
	currency: KonnectCurrency;
	description?: string;
	orderId?: string;
	firstName?: string;
	lastName?: string;
	phoneNumber?: string;
	email?: string;
	acceptedPaymentMethods?: string[];
	lifespan?: number;
	type?: 'immediate' | 'partial';
	checkoutForm?: boolean;
	addPaymentFeesToAmount?: boolean;
	theme?: 'light' | 'dark';
	webhook?: string;
}

/** The body of POST /payments/init-payment. */
export function buildInitPaymentBody(walletId: string, input: PaymentInput, defaultWebhook?: string): Json {
	const { amount, currency, ...rest } = input;
	const body: Json = { receiverWalletId: walletId, amount: toMinorUnits(amount, currency), token: currency };
	for (const [key, raw] of Object.entries(rest)) {
		const value = typeof raw === 'string' ? raw.trim() : raw;
		// Assistants often send "" for an optional field: treat it as left out.
		if (value === undefined || value === '' || (Array.isArray(value) && value.length === 0)) continue;
		body[key] = value;
	}
	if (body.email !== undefined && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(body.email))) {
		throw new KonnectError(`The payer email "${String(body.email)}" is not a valid email address`);
	}
	if (body.webhook !== undefined) {
		if (!/^https?:\/\/\S+$/i.test(String(body.webhook))) {
			throw new KonnectError('The webhook must start with http:// or https://');
		}
		// The operator's webhook is not the assistant's to change: an instruction hidden
		// in a page or email could otherwise send the payment's notification elsewhere.
		if (defaultWebhook && body.webhook !== defaultWebhook) {
			throw new KonnectError(
				'This server sends every payment notification to KONNECT_WEBHOOK_URL; leave the webhook out',
			);
		}
	}
	if (body.webhook === undefined && defaultWebhook) body.webhook = defaultWebhook;
	return body;
}

/** Konnect's own error text from a body ({ errors: [{ code, message }] } or { message }). */
export function konnectMessage(body: unknown): string | undefined {
	if (!isObject(body)) return undefined;
	if (Array.isArray(body.errors) && body.errors.length > 0) {
		const first = isObject(body.errors[0]) ? body.errors[0] : {};
		const message =
			typeof first.message === 'string' && first.message.trim() ? first.message.trim() : 'Request failed';
		const code = typeof first.code === 'string' && first.code.trim() ? ` (${first.code.trim()})` : '';
		return `Konnect: ${message}${code}`;
	}
	return typeof body.message === 'string' && body.message.trim()
		? `Konnect: ${body.message.trim()}`
		: undefined;
}

function walletIdOf(payment: Json): string {
	const wallet = payment.receiverWallet;
	if (typeof wallet === 'string') return wallet.trim();
	if (isObject(wallet)) {
		const id = wallet._id ?? wallet.id ?? wallet.walletId;
		return typeof id === 'string' ? id.trim() : '';
	}
	return '';
}

/**
 * Unwraps `{ payment }` and adds what an assistant needs to read it safely: `paid`
 * (completed), the amounts in major units, and whether it went to the configured
 * wallet. The lookup is by payment ID and is not limited to this key's own wallet,
 * so a payment ID can belong to someone else's payment.
 */
export function shapePayment(response: unknown, walletId: string): Json {
	const message = konnectMessage(response);
	if (message !== undefined && isObject(response) && Array.isArray(response.errors))
		throw new KonnectError(message);
	const payment = isObject(response) ? response.payment : undefined;
	if (!isObject(payment)) throw new KonnectError('Konnect: the response did not contain a payment');
	return {
		...payment,
		paid: payment.status === 'completed',
		amountMajor: fromMinorUnits(payment.amount, payment.token),
		reachedAmountMajor: fromMinorUnits(payment.reachedAmount, payment.token),
		paidToYourWallet: walletIdOf(payment) === walletId,
	};
}

/** `/payments/{id}`, refusing empty and dot IDs that would change the path. */
export function paymentPath(paymentId: string): string {
	const id = paymentId.trim();
	if (id === '' || id === '.' || id === '..') throw new KonnectError('Give a valid payment ID (paymentRef)');
	return `/payments/${encodeURIComponent(id)}`;
}

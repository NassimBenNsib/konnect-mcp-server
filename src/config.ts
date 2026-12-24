import { PRODUCTION_URL, SANDBOX_URL, type KonnectEnvironment } from './konnect.js';

export interface Config {
	apiKey: string;
	walletId: string;
	environment: KonnectEnvironment;
	baseUrl: string;
	/** Sent as the webhook of every new payment unless the tool call gives one. */
	webhookUrl: string | undefined;
}

/** Reads the settings from environment variables, naming any that are missing or wrong. */
export function readConfig(env: Record<string, string | undefined>): Config {
	const apiKey = (env.KONNECT_API_KEY ?? '').trim();
	if (apiKey === '') throw new Error('Set KONNECT_API_KEY to your Konnect API key');
	// Never echo the key: an invalid one would end up in error messages otherwise.
	if (!/^[\x21-\x7e]+$/.test(apiKey)) {
		throw new Error('KONNECT_API_KEY has spaces or characters an API key cannot have; paste it again');
	}
	const walletId = (env.KONNECT_WALLET_ID ?? '').trim();
	if (walletId === '') throw new Error('Set KONNECT_WALLET_ID to the wallet that receives payments');

	const name = (env.KONNECT_ENVIRONMENT ?? 'sandbox').trim().toLowerCase() || 'sandbox';
	if (name !== 'sandbox' && name !== 'production') {
		throw new Error('KONNECT_ENVIRONMENT must be sandbox or production');
	}

	const webhook = (env.KONNECT_WEBHOOK_URL ?? '').trim();
	if (webhook !== '' && !/^https?:\/\/\S+$/i.test(webhook)) {
		throw new Error('KONNECT_WEBHOOK_URL must start with http:// or https://');
	}

	return {
		apiKey,
		walletId,
		environment: name,
		baseUrl: name === 'production' ? PRODUCTION_URL : SANDBOX_URL,
		webhookUrl: webhook === '' ? undefined : webhook,
	};
}

# Changelog

## 0.1.0

- `create_payment`: creates a Konnect payment link for the configured wallet, with the amount in major units converted exactly to minor units (TND, EUR, USD) and Konnect's optional payment fields.
- `get_payment`: reads a payment and adds `paid`, the amounts in major units and `paidToYourWallet`. It is marked read-only.
- `konnect://sandbox/test-cards` resource.
- Configured with `KONNECT_API_KEY`, `KONNECT_WALLET_ID`, `KONNECT_ENVIRONMENT` (sandbox by default) and `KONNECT_WEBHOOK_URL`. It runs over stdio.

# Changelog

## Unreleased

- The sandbox test cards now give the documented expiry and CVC of the MasterCards.
- With `KONNECT_WEBHOOK_URL` set, a different per-call `webhook` is refused, so a hidden instruction cannot redirect notifications. A per-call webhook must be http(s). The result shows the webhook passed, or only the name `KONNECT_WEBHOOK_URL` for the configured one.
- The API key and `KONNECT_WEBHOOK_URL` are never shown to the assistant: an invalid key is refused at start without echoing it, and both are replaced by their names in every result and error, including normalized or encoded copies. A payment's `webhook` from `get_payment` is shown as `[hidden]`.
- Empty or blank optional values are treated as left out. Email and webhook are checked in the server, not with JSON Schema formats.
- A timeout while creating a payment warns that the payment may exist.
- The version comes from package.json.

## 0.1.0

- `create_payment`: creates a Konnect payment link for the configured wallet, with the amount in major units converted exactly to minor units (TND, EUR, USD) and Konnect's optional payment fields.
- `get_payment`: reads a payment and adds `paid`, the amounts in major units and `paidToYourWallet`. It is marked read-only.
- `konnect://sandbox/test-cards` resource.
- Configured with `KONNECT_API_KEY`, `KONNECT_WALLET_ID`, `KONNECT_ENVIRONMENT` (sandbox by default) and `KONNECT_WEBHOOK_URL`. It runs over stdio.

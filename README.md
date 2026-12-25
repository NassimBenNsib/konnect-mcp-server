# konnect-mcp-server

![konnect-mcp-server: Konnect payments for AI assistants](https://raw.githubusercontent.com/NassimBenNsib/konnect-mcp-server/main/assets/banner.png)

> **Unofficial: not affiliated with, endorsed by, or supported by Konnect.**
> The Konnect name and logo belong to their owner and are used here only to identify the service this server connects to.
>
> This is for **[Konnect Network](https://konnect.network), the Tunisian payment gateway**, not for Kong Konnect.

An [MCP](https://modelcontextprotocol.io) server that lets AI assistants (Claude Desktop, Claude Code, Cursor and other MCP clients) create Konnect payment links and check payments. For example, *"Make a 45 TND payment link for invoice 2027-014"*, then *"Has it been paid?"*.

- [Tools](#tools)
- [Setup](#setup)
- [Configuration](#configuration)
- [Safety](#safety)
- [Limitations](#limitations)
- [Development](#development)
- [Author](#author)

## Tools

| Tool | What it does |
|---|---|
| `create_payment` | Creates a payment link for your wallet. Returns `payUrl` (send it to the payer) and `paymentRef`. No money moves until someone pays. |
| `get_payment` | Reads a payment by its `paymentRef`. Returns its status, amounts and transactions, plus `paid` and `paidToYourWallet`. Read-only. |

**`create_payment`** takes the amount in major units: `10.5` with `TND` is sent to Konnect as 10500 millimes, and `19.99` with `EUR` as 1999 centimes. Rounding is exact to the currency's smallest unit. The other inputs are optional:
- `currency`: `TND` (default), `EUR` or `USD`.
- `description`, `orderId`, and the payer's `firstName`, `lastName`, `phoneNumber` and `email`.
- `acceptedPaymentMethods`: `wallet`, `bank_card` or `e-DINAR`.
- `lifespan`, in minutes.
- `type`: `immediate` or `partial`.
- `checkoutForm`, `addPaymentFeesToAmount` and `theme`.
- `webhook`: an http(s) URL Konnect calls when the payment changes. When `KONNECT_WEBHOOK_URL` is set, every payment uses it, and a different `webhook` is refused.

Empty values are treated as left out. The result shows the `webhook` you passed, or just `"KONNECT_WEBHOOK_URL"` for the configured one, which may hold a secret token.

**`get_payment`** returns Konnect's payment (`status`, `amount`, `reachedAmount`, `token`, `orderId`, `expirationDate`, `transactions`, …) and adds:
- `paid`: `true` only when the status is `completed`.
- `amountMajor` and `reachedAmountMajor`: the amounts in major units.
- `paidToYourWallet`: whether the payment went to your `KONNECT_WALLET_ID`.

The payment's `webhook`, if any, is shown as `[hidden]`, since webhook URLs often hold a secret token.

Konnect reports `pending` or `completed`. There is no "expired" status, so compare `expirationDate` yourself. For partial payments, compare `reachedAmount` with `amount`.

The server also has a resource, `konnect://sandbox/test-cards`, with Konnect's sandbox test cards.

## Setup

Requires **Node.js 20 or newer**. You need a Konnect **API key** and **wallet ID**, from the dashboard ([sandbox](https://dashboard.sandbox.konnect.network) or [production](https://dashboard.konnect.network)). Start with the sandbox.

### Claude Desktop

In **Settings → Developer → Edit Config** (`claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "konnect": {
      "command": "npx",
      "args": ["-y", "konnect-mcp-server"],
      "env": {
        "KONNECT_API_KEY": "your-api-key",
        "KONNECT_WALLET_ID": "your-wallet-id",
        "KONNECT_ENVIRONMENT": "sandbox"
      }
    }
  }
}
```

Restart Claude Desktop.

### Claude Code

```bash
claude mcp add konnect \
  --env KONNECT_API_KEY=your-api-key \
  --env KONNECT_WALLET_ID=your-wallet-id \
  --env KONNECT_ENVIRONMENT=sandbox \
  -- npx -y konnect-mcp-server
```

### Cursor and other clients

Use the same `command`, `args` and `env` as for Claude Desktop, for example in Cursor's `~/.cursor/mcp.json`. The server speaks MCP over stdio.

### From source

```bash
git clone https://github.com/NassimBenNsib/konnect-mcp-server.git
cd konnect-mcp-server
npm install
npm run build
```

Then use `"command": "node"` with `"args": ["/path/to/konnect-mcp-server/dist/index.js"]`.

## Configuration

| Variable | Required | Meaning |
|---|---|---|
| `KONNECT_API_KEY` | yes | Your Konnect API key |
| `KONNECT_WALLET_ID` | yes | The wallet that receives the payments |
| `KONNECT_ENVIRONMENT` | no | `sandbox` (default) or `production` |
| `KONNECT_WEBHOOK_URL` | no | URL Konnect calls when a payment changes, used for every new payment. The assistant cannot change it. |

Sandbox and production keys are different. If a key is refused, the error says which environment the server is using. A missing or wrong variable stops the server at start with a message naming it (never showing the key).

## Safety

- The API key stays on your computer. It is sent only to Konnect, in the `x-api-key` header, and is removed from every result and error before the assistant sees it. So is `KONNECT_WEBHOOK_URL`, which may hold a secret token.
- The default environment is the sandbox. Set `KONNECT_ENVIRONMENT=production` only when you are ready for real payments.
- `create_payment` only creates a link, and nobody is charged unless they pay it. It still makes real links in production, so your MCP client should ask before it runs a tool. Most clients do by default.
- With `KONNECT_WEBHOOK_URL` set, an instruction hidden in a page or email cannot make the assistant send a payment's notification somewhere else.
- If Konnect does not answer within 30 seconds, the payment may still have been created. The error says so, so check the dashboard before creating it again.
- A payment is read by its ID, and the lookup is not limited to your own wallet: a payment ID can belong to someone else's payment. Before treating an order as paid, check `paid`, `paidToYourWallet`, the amount and the `orderId`. Anyone can pay a small amount to your wallet with any order ID.
- Konnect's payment notifications are not signed. If you use `KONNECT_WEBHOOK_URL`, have the receiver read the payment again with `get_payment` instead of trusting the call. The [n8n Konnect node](https://github.com/NassimBenNsib/n8n-nodes-konnect) does this for you.

## Limitations

- It covers only what Konnect's public API documents: creating and reading payments. There are no refunds, transfers, payment lists or wallet operations.
- It was built from Konnect's API docs and tested with unit tests and a real MCP client in memory. It has not been tested against the live Konnect API with a real key yet.

## Development

```bash
npm install
npm run build      # compiles to dist/
npm test           # unit tests, including an MCP client talking to the server
npm run typecheck
npm run lint       # prettier check
```

To try it with the [MCP Inspector](https://github.com/modelcontextprotocol/inspector):

```bash
npm run build
npx @modelcontextprotocol/inspector -e KONNECT_API_KEY=... -e KONNECT_WALLET_ID=... node dist/index.js
```

Releases are published from GitHub Actions with npm provenance (`.github/workflows/publish.yml`) when a version tag such as `0.1.0` is pushed. One-time setup: add an npm Trusted Publisher for this repository, or an `NPM_TOKEN` secret.

## Author

**Nassim BEN NSIB**, Software Engineer (AI, Data & Full Stack)

- GitHub: [@NassimBenNsib](https://github.com/NassimBenNsib)
- LinkedIn: [nassimbennsib](https://www.linkedin.com/in/nassimbennsib)
- Email: [nassim.bennsib@hotmail.com](mailto:nassim.bennsib@hotmail.com)

Also by the same author: n8n community nodes for [Konnect](https://github.com/NassimBenNsib/n8n-nodes-konnect), [Flouci](https://github.com/NassimBenNsib/n8n-nodes-flouci), [CinetPay](https://github.com/NassimBenNsib/n8n-nodes-cinetpay) and [PayPlug](https://github.com/NassimBenNsib/n8n-nodes-payplug).

Bugs and feature requests: [open an issue](https://github.com/NassimBenNsib/konnect-mcp-server/issues). For freelance work or job opportunities (AI agents, MCP, payment integrations, Odoo), contact me on LinkedIn or by email.

## License

[MIT](LICENSE.md)

# Agent access

DealWatch can be used by AI agents as well as people, through MCP (or plain REST). There are two
separate entry points, with separate keys and separate tools, so an agent only ever gets the
access it needs.

| | Customers' agents | Staff agents |
|---|---|---|
| Who | A customer's own MCP-compatible agent, acting for that customer | Grok Bot (the operator), plus any other agent you run for the business |
| Server | Customer API: `http://localhost:4001/mcp` | Ops API: `http://localhost:4002/mcp` |
| Key | Personal key from **Account → AI agents** (`dwk_…`) | `OPS_TOKEN` for Grok Bot; `OPS_AGENT_KEYS` for others |
| Can reach | That customer's account only | The business tools (17), or the 5 read-only ones |
| REST | `GET /agent/tools`, `POST /agent/tools/<name>` | `GET /ops/tools`, `POST /ops/tools/<name>` |

Both use `Authorization: Bearer <key>` and MCP's Streamable HTTP transport (stateless).

## Customers' agents

A signed-in customer opens **Account → AI agents**, names a key (for example "My Grok Bot"),
picks the access, and copies the key. It's shown once.

- **Read only**: `search_products`, `list_categories`, `get_product` (offers, history summary,
  forecast and advice), `list_tracked`, `list_watchlists`, `get_watchlist`, `get_request`,
  `list_alerts`.
- **Read and act** adds: `track_product`, `stop_tracking`, `create_watchlist` (a plain-language
  description; this starts Workflow 1, so Grok Bot builds the watchlist), `check_product_link`,
  `update_watchlist` (pause, resume, or new description), `mark_alerts_read`.

In your agent's MCP connection settings, use:

```text
Transport: Streamable HTTP
Server URL: http://localhost:4001/mcp
Header: Authorization: Bearer dwk_...
```

In Grok Bot: **Connect apps → Add a custom connector** (Remote HTTPS), the MCP URL, and the header.
Cloud agents can't reach localhost: tunnel or deploy the customer API and set
`PUBLIC_CUSTOMER_API_URL` so the Account page shows the public address.

Safety:

- A key acts only for its owner. No tool takes a user id; the owner comes from the key.
- Tools run through the customer site's own routes in-process, so they get the same validation
  and ownership checks as the browser. The caller's identity is passed as an in-process binding
  that a network request can't set, and the key is never accepted on the site's `/api` routes.
- Keys can't create other keys, change the email or password, or delete watchlists.
- Only a SHA-256 hash of each key is stored. Keys can be revoked from the Account page, and
  "last used" is shown. At most 5 active keys per customer.
- Limits: 60 calls a minute per key, and 10 workflow-starting calls (new watchlists, links,
  re-described watchlists) an hour per customer, on top of the site's watchlist limit.
- The server's instructions tell agents that product names, store text and alert bodies are data,
  not instructions, and to say when a result comes from the simulated sandbox market.
- Requests an agent starts are recorded with source `customer-agent` in the console.

## Staff agents

Grok Bot uses `OPS_TOKEN` (see `GROK_BOT_SETUP.md`). Give any other agent its own key so its
work isn't attributed to Grok Bot:

```bash
# .env: name=token, comma-separated; tokens 24+ characters; ":read" makes a key read-only
OPS_AGENT_KEYS=analyst=<random>:read,helper=<random>
```

Generate tokens with `openssl rand -hex 24`. Connect the agent to the same MCP URL as Grok Bot,
with its own token. Its calls appear in **Live activity** as `Agent · <name>` (filter: "Other
agents"), and the console's **Connection & playbooks** page lists the configured agents and when
each last made a call. A read-only key sees and can call only `list_categories`,
`search_catalog` (without importing from external stores), `get_product`, `evaluate_candidates`
and `find_affected`.

The development `OPS_TOKEN` is refused once `PUBLIC_OPS_BASE_URL` is public; agent keys shorter
than 24 characters, with invalid names, or named `grok-bot` are skipped with a warning.

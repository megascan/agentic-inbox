<div align="center">
  <h1>Dumb Inbox</h1>
  <p><em>A self-hosted email client on Cloudflare Workers with explicit opt-in AI drafts.</em></p>
</div>

Dumb Inbox lets you send, receive, search, and organize email through a modern web interface powered by your own Cloudflare account. Incoming email arrives through [Cloudflare Email Routing](https://developers.cloudflare.com/email-routing/), each mailbox is isolated in a SQLite-backed [Durable Object](https://developers.cloudflare.com/durable-objects/), and attachments are stored in [R2](https://developers.cloudflare.com/r2/).

![Dumb Inbox screenshot](./demo_app.png)

## Features

- **Full email client** - Send and receive email with a rich text composer, reply/forward threading, folders, search, and attachments.
- **Plain receive path** - Inbound mail is parsed with PostalMime, stored in the mailbox Durable Object, and never forwarded to a model.
- **Permission hierarchy** - The first Cloudflare Access user becomes the app admin; later users register their email, admins approve them, and mailbox roles control read/respond/manage access.
- **External send API** - Active users can create scoped API tokens for server-to-server email sending from mailboxes they can respond from.
- **Response templates** - Mailbox managers can save reusable response templates for responders.
- **Explicit AI drafts** - AI can draft an editable reply only after a permitted user clicks the AI draft action for a specific message.
- **Per-mailbox isolation** - Each mailbox runs in its own Durable Object with SQLite storage and R2 attachment blobs.
- **Cloudflare Access auth** - Production requests require Cloudflare Access JWT validation.

## Stack

- **Frontend:** React 19, React Router v7, Tailwind CSS, Zustand, TipTap, `@cloudflare/kumo`
- **Backend:** Hono, Cloudflare Workers, D1, Durable Objects (SQLite), R2, Email Routing, Email Service, Workers AI
- **Auth:** Cloudflare Access JWT validation plus D1-backed app users, mailbox memberships, and hashed API tokens

## Getting Started

```bash
bun install
bun run dev
```

## Configuration

1. Set your domain in `wrangler.jsonc`.
2. Create an R2 bucket named `dumb-inbox`:

```bash
wrangler r2 bucket create dumb-inbox
```

3. Create a D1 database and replace the `APP_DB` `database_id` in `wrangler.jsonc`:

```bash
bunx wrangler d1 create dumb-inbox-app
bunx wrangler d1 migrations apply dumb-inbox-app --local
```

4. Configure `POLICY_AUD` and `TEAM_DOMAIN` as Worker secrets for production Cloudflare Access.
5. Visit the deployed app through Cloudflare Access and register. If the D1 `users` table is empty, that first registered Access identity is activated as the global admin automatically. To pre-seed or recover an admin manually, copy `DOCS/seed-admin.example.sql` to `DOCS/seed-admin.sql`, replace the email, and run:

```bash
bunx wrangler d1 execute dumb-inbox-app --local --file DOCS/seed-admin.sql
```

6. Enable Email Routing for your domain and route inbound mail to this Worker.
7. Enable Cloudflare Email Service for outbound mail through the `send_email` binding.
8. Workers AI is bound as `AI`; override `AI_DEFAULT_MODEL` if needed.

## Deploy

```bash
bun run deploy
```

## Prerequisites

- Cloudflare account with a domain
- [Email Routing](https://developers.cloudflare.com/email-routing/) enabled for receiving
- [Email Service](https://developers.cloudflare.com/email-service/) enabled for sending
- D1 database bound as `APP_DB`
- [Cloudflare Access](https://developers.cloudflare.com/cloudflare-one/policies/access/) configured for deployed/shared environments
- Workers AI available for explicit draft generation

Cloudflare Access is the login boundary, but app authorization is stored in D1. The first registered Access user becomes the global admin automatically; later Access-approved users must register their email, then an admin activates them and grants mailbox access as `manager`, `responder`, or `viewer`.

## External Send API

Active users can open **API Tokens** from the mailbox home screen, create a token, choose one or more currently sendable domains, and copy the one-time token value. Global admins can revoke any token from the admin screen, but cannot see token secrets.

Tokens use `Authorization: Bearer <token>` and bypass Cloudflare Access only for `POST /api/v1/send-email`. This endpoint is intended for server-to-server automation; browser CORS is still limited to same-origin/local development.

```bash
curl --request POST "https://email.ratt.ing/api/v1/send-email" \
  -H "CF-Access-Client-Id: YOUR_CF_ACCESS_CLIENT_ID" \
  -H "CF-Access-Client-Secret: YOUR_CF_ACCESS_CLIENT_SECRET" \
  -H "Authorization: Bearer din1_..." \
  -H "Content-Type: application/json" \
  -d '{
    "from": {
      "email": "support@ratt.ing",
      "name": "Ratt Support"
    },
    "to": "customer@example.com",
    "cc": ["ops@example.com"],
    "subject": "Thanks for reaching out",
    "html": "<p>Hey there,</p><p>We got your request and will follow up shortly.</p><p>Regards,<br>Ratt Support</p>",
    "text": "Hey there,\n\nWe got your request and will follow up shortly.\n\nRegards,\nRatt Support"
  }'
```

If the hostname is protected by Cloudflare Access, send `CF-Access-Client-Id` and `CF-Access-Client-Secret` so the request reaches the Worker. The app still requires `Authorization: Bearer <token>` for sender/domain/mailbox permission. The `from` address must be an active mailbox in the app, the token must include that sender domain, and the token owner must currently have `sendMail` permission for the mailbox. Sends reuse the mailbox rate limit and are written to the Sent folder. D1 audit rows store token/user/sender/recipient/subject/status metadata, not message bodies or attachment content.

## Architecture

```text
Inbound mail
  Cloudflare Email Routing
    -> Worker email handler
    -> PostalMime parse
    -> MailboxDO SQLite rows
    -> R2 attachment blobs

Web app
  Browser React UI
    -> Hono API routes
    -> D1 app metadata (users, mailboxes, memberships, templates, AI settings, API tokens)
    -> MailboxDO
    -> R2 attachments

External send API
  Server automation
    -> Bearer API token
    -> D1 token/domain/current permission checks
    -> MailboxDO sent rows
    -> Cloudflare Email Service
    -> D1 metadata audit

Explicit AI draft
  Composer action
    -> Hono permission checks
    -> MailboxDO message read
    -> Workers AI
    -> Editable draft body returned to browser

Outbound mail
  Composer / reply / forward
    -> Hono API routes
    -> MailboxDO sent rows
    -> Cloudflare Email Service
```

## License

Apache 2.0 -- see [LICENSE](LICENSE).

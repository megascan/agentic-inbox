import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { app } from "../workers";
import {
	createApiToken,
	deleteMailboxMembership,
	ensureAppSchema,
	listApiSendAudit,
	registerIdentityUser,
	updateUser,
	upsertMailboxMembership,
	upsertMailboxRecord,
} from "../workers/lib/app-db";
import type { AppUserRecord } from "../workers/lib/permissions";
import type { Env } from "../workers/types";

type SqlValue = string | number | boolean | null | ArrayBuffer | Uint8Array;
type QueryRow = Record<string, unknown>;

class TestD1PreparedStatement {
	constructor(
		private readonly database: Database,
		private readonly sql: string,
		private readonly values: SqlValue[] = [],
	) {}

	bind(...values: SqlValue[]): TestD1PreparedStatement {
		return new TestD1PreparedStatement(this.database, this.sql, values);
	}

	async first<T = QueryRow>(): Promise<T | null> {
		const row = this.database.query(this.sql).get(...this.values) as T | null | undefined;
		return row ?? null;
	}

	async all<T = QueryRow>(): Promise<{ results: T[] }> {
		const rows = this.database.query(this.sql).all(...this.values) as T[];
		return { results: rows };
	}

	async run(): Promise<{ success: true; meta: { changes: number } }> {
		const result = this.database.query(this.sql).run(...this.values) as { changes?: number };
		return { success: true, meta: { changes: result.changes ?? 0 } };
	}
}

class TestD1Database {
	constructor(private readonly database: Database) {}

	prepare(sql: string): TestD1PreparedStatement {
		return new TestD1PreparedStatement(this.database, sql);
	}

	async exec(sql: string): Promise<void> {
		this.database.exec(sql);
	}
}

function createTestDb(): D1Database {
	const database = new Database(":memory:");
	database.exec("PRAGMA foreign_keys = ON");
	return new TestD1Database(database) as unknown as D1Database;
}

async function createActiveUser(db: D1Database, email: string): Promise<AppUserRecord> {
	const registered = await registerIdentityUser(
		db,
		{ sub: `sub:${email}`, email },
		"2026-06-05T09:00:00.000Z",
	);
	const user = await updateUser(
		db,
		registered.id,
		{ status: "active", globalRole: "none" },
		"2026-06-05T09:01:00.000Z",
	);
	if (!user) throw new Error(`Failed to create ${email}`);
	return user;
}

interface CapturedEmail {
	folder: string;
	email: {
		id: string;
		subject: string;
		sender: string;
		recipient: string;
		body: string;
	};
}

interface ExternalSendHarness {
	db: D1Database;
	user: AppUserRecord;
	env: Env;
	executionCtx: ExecutionContext;
	waitUntilPromises: Promise<unknown>[];
	capturedEmails: CapturedEmail[];
}

async function createHarness(): Promise<ExternalSendHarness> {
	const db = createTestDb();
	await ensureAppSchema(db);
	const user = await createActiveUser(db, "sender-owner@example.com");
	await upsertMailboxRecord(db, { email: "alpha@example.com", name: "Alpha" }, "2026-06-05T09:02:00.000Z");
	await upsertMailboxMembership(db, "alpha@example.com", user.id, "responder", "2026-06-05T09:03:00.000Z");

	const capturedEmails: CapturedEmail[] = [];
	const stub = {
		checkSendRateLimit: async () => null,
		createEmail: async (folder: string, email: CapturedEmail["email"]) => {
			capturedEmails.push({ folder, email });
		},
	} as unknown as DurableObjectStub<import("../workers/durableObject").MailboxDO>;

	const env = {
		APP_DB: db,
		BUCKET: {
			head: async (key: string) => (key === "mailboxes/alpha@example.com.json" ? { key } : null),
			put: async () => null,
		},
		MAILBOX: {
			idFromName: (name: string) => name,
			get: () => stub,
		},
		EMAIL: {
			send: async () => ({ messageId: "delivered-message" }),
		},
		AI: {
			run: async () => ({}),
		},
		DOMAINS: "example.com",
		EMAIL_ADDRESSES: [],
		AI_DEFAULT_MODEL: "@cf/meta/llama-3.1-8b-instruct",
		DEV_ACCESS_EMAIL: "dev@example.com",
		POLICY_AUD: "aud",
		TEAM_DOMAIN: "https://team.cloudflareaccess.com",
	} as unknown as Env;

	const waitUntilPromises: Promise<unknown>[] = [];
	const executionCtx = {
		waitUntil: (promise: Promise<unknown>) => {
			waitUntilPromises.push(promise);
		},
		passThroughOnException: () => {},
		props: {},
	} as unknown as ExecutionContext;

	return { db, user, env, executionCtx, waitUntilPromises, capturedEmails };
}

describe("external API-token send route", () => {
	test("requires bearer auth before body parsing and rejects empty JSON bodies cleanly", async () => {
		const harness = await createHarness();

		const missingTokenResponse = await app.request(
			"/api/v1/send-email",
			{ method: "POST" },
			harness.env,
			harness.executionCtx,
		);
		expect(missingTokenResponse.status).toBe(401);
		expect(await missingTokenResponse.json()).toEqual({ error: "Missing API token" });

		const created = await createApiToken(
			harness.db,
			harness.user,
			{ name: "Webhook", domains: ["example.com"], expiresAt: null },
			"2026-06-05T09:04:00.000Z",
		);

		const emptyBodyResponse = await app.request(
			"/api/v1/send-email",
			{
				method: "POST",
				headers: {
					Authorization: `Bearer ${created.token}`,
					"Content-Type": "application/json",
				},
				body: "",
			},
			harness.env,
			harness.executionCtx,
		);
		expect(emptyBodyResponse.status).toBe(400);
		expect(await emptyBodyResponse.json()).toEqual({ error: "Request body must be valid JSON" });
		expect(harness.capturedEmails).toHaveLength(0);
		expect(await listApiSendAudit(harness.db)).toHaveLength(0);
	});

	test("sends from a scoped mailbox and writes metadata audit only", async () => {
		const harness = await createHarness();
		const created = await createApiToken(
			harness.db,
			harness.user,
			{ name: "Webhook", domains: ["example.com"], expiresAt: null },
			"2026-06-05T09:04:00.000Z",
		);

		const response = await app.request(
			"/api/v1/send-email",
			{
				method: "POST",
				headers: {
					Authorization: `Bearer ${created.token}`,
					"Content-Type": "application/json",
				},
				body: JSON.stringify({
					to: "customer@example.net",
					from: "alpha@example.com",
					subject: "Hello",
					html: "<p>Secret body</p>",
				}),
			},
			harness.env,
			harness.executionCtx,
		);

		expect(response.status).toBe(202);
		expect(await response.json()).toMatchObject({ status: "sent" });
		expect(harness.capturedEmails).toHaveLength(1);
		expect(harness.capturedEmails[0]).toMatchObject({
			folder: "sent",
			email: {
				subject: "Hello",
				sender: "alpha@example.com",
				recipient: "customer@example.net",
				body: "<p>Secret body</p>",
			},
		});
		await Promise.all(harness.waitUntilPromises);

		const audits = await listApiSendAudit(harness.db);
		expect(audits).toHaveLength(1);
		expect(audits[0]).toMatchObject({
			tokenId: created.record.id,
			userId: harness.user.id,
			mailboxId: "alpha@example.com",
			sender: "alpha@example.com",
			recipients: "customer@example.net",
			subject: "Hello",
			status: "accepted",
			error: null,
		});
		expect(JSON.stringify(audits)).not.toContain("Secret body");
	});

	test("rejects authenticated sends outside domain scope or current mailbox permission", async () => {
		const harness = await createHarness();
		const wrongDomain = await createApiToken(
			harness.db,
			harness.user,
			{ name: "Wrong domain", domains: ["other.test"], expiresAt: null },
			"2026-06-05T09:04:00.000Z",
		);

		const domainResponse = await app.request(
			"/api/v1/send-email",
			{
				method: "POST",
				headers: {
					Authorization: `Bearer ${wrongDomain.token}`,
					"Content-Type": "application/json",
				},
				body: JSON.stringify({
					to: "customer@example.net",
					from: "alpha@example.com",
					subject: "Hello",
					text: "Body",
				}),
			},
			harness.env,
			harness.executionCtx,
		);
		expect(domainResponse.status).toBe(403);
		expect(harness.capturedEmails).toHaveLength(0);

		const scoped = await createApiToken(
			harness.db,
			harness.user,
			{ name: "Scoped", domains: ["example.com"], expiresAt: null },
			"2026-06-05T09:05:00.000Z",
		);
		await deleteMailboxMembership(harness.db, "alpha@example.com", harness.user.id);

		const permissionResponse = await app.request(
			"/api/v1/send-email",
			{
				method: "POST",
				headers: {
					Authorization: `Bearer ${scoped.token}`,
					"Content-Type": "application/json",
				},
				body: JSON.stringify({
					to: "customer@example.net",
					from: "alpha@example.com",
					subject: "Hello",
					text: "Body",
				}),
			},
			harness.env,
			harness.executionCtx,
		);
		expect(permissionResponse.status).toBe(403);
		expect(harness.capturedEmails).toHaveLength(0);

		const audits = await listApiSendAudit(harness.db);
		expect(audits.map((audit) => audit.status)).toEqual(["rejected", "rejected"]);
		expect(audits.map((audit) => audit.messageId)).toEqual([null, null]);
	});
});

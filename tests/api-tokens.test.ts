import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import {
	authenticateApiToken,
	createApiToken,
	ensureAppSchema,
	listAdminApiTokens,
	listApiSendAudit,
	listApiTokenDomainOptions,
	listApiTokensForUser,
	recordApiSendAudit,
	registerIdentityUser,
	revokeApiToken,
	updateUser,
	upsertMailboxMembership,
	upsertMailboxRecord,
} from "../workers/lib/app-db";
import type { AppUserRecord } from "../workers/lib/permissions";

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

async function createActiveUser(
	db: D1Database,
	email: string,
	globalRole: AppUserRecord["globalRole"] = "none",
): Promise<AppUserRecord> {
	const registered = await registerIdentityUser(
		db,
		{ sub: `sub:${email}`, email },
		"2026-06-05T09:00:00.000Z",
	);
	const user = await updateUser(
		db,
		registered.id,
		{ status: "active", globalRole },
		"2026-06-05T09:01:00.000Z",
	);
	if (!user) throw new Error(`Failed to create ${email}`);
	return user;
}

describe("API token metadata database", () => {
	test("creates one-time tokens, stores only metadata, and authenticates the secret", async () => {
		const db = createTestDb();
		await ensureAppSchema(db);
		const user = await createActiveUser(db, "owner@example.com");

		const created = await createApiToken(
			db,
			user,
			{
				name: "Zapier",
				domains: ["Example.com", "example.com"],
				expiresAt: null,
			},
			"2026-06-05T09:02:00.000Z",
		);

		expect(created.token.startsWith(`din1_${created.record.id}_`)).toBe(true);
		expect(created.record).toMatchObject({
			userId: user.id,
			name: "Zapier",
			status: "active",
			domains: ["example.com"],
			expiresAt: null,
			revokedAt: null,
			revokedBy: null,
		});
		expect(JSON.stringify(await listApiTokensForUser(db, user.id))).not.toContain(created.token);

		const auth = await authenticateApiToken(db, created.token, "2026-06-05T09:03:00.000Z");
		expect(auth?.user.email).toBe(user.email);
		expect(auth?.token.id).toBe(created.record.id);
		expect(auth?.domains).toEqual(["example.com"]);
		expect(await authenticateApiToken(db, `${created.token}x`, "2026-06-05T09:03:00.000Z")).toBeNull();
	});

	test("rejects expired, revoked, and disabled-owner tokens", async () => {
		const db = createTestDb();
		await ensureAppSchema(db);
		const user = await createActiveUser(db, "owner@example.com");
		const created = await createApiToken(
			db,
			user,
			{ name: "Cron", domains: ["example.com"], expiresAt: "2026-06-06T00:00:00.000Z" },
			"2026-06-05T09:02:00.000Z",
		);

		expect(await authenticateApiToken(db, created.token, "2026-06-05T23:59:00.000Z")).not.toBeNull();
		expect(await authenticateApiToken(db, created.token, "2026-06-06T00:00:00.000Z")).toBeNull();

		const neverExpires = await createApiToken(
			db,
			user,
			{ name: "Webhook", domains: ["example.com"], expiresAt: null },
			"2026-06-05T09:04:00.000Z",
		);
		expect(await revokeApiToken(db, neverExpires.record.id, user.id, "2026-06-05T09:05:00.000Z")).toBe(true);
		expect(await authenticateApiToken(db, neverExpires.token, "2026-06-05T09:06:00.000Z")).toBeNull();
		expect(await listApiTokensForUser(db, user.id)).toHaveLength(1);
		expect((await listAdminApiTokens(db)).find((token) => token.id === neverExpires.record.id)?.status).toBe("revoked");

		const disabled = await createApiToken(
			db,
			user,
			{ name: "Disabled", domains: ["example.com"], expiresAt: null },
			"2026-06-05T09:07:00.000Z",
		);
		await updateUser(db, user.id, { status: "disabled" }, "2026-06-05T09:08:00.000Z");
		expect(await authenticateApiToken(db, disabled.token, "2026-06-05T09:09:00.000Z")).toBeNull();
	});

	test("domain options are derived from currently sendable mailboxes", async () => {
		const db = createTestDb();
		await ensureAppSchema(db);
		const admin = await createActiveUser(db, "admin@example.com", "admin");
		const responder = await createActiveUser(db, "responder@example.com");
		await upsertMailboxRecord(db, { email: "alpha@example.com", name: "Alpha" }, "2026-06-05T09:02:00.000Z");
		await upsertMailboxRecord(db, { email: "beta@example.com", name: "Beta" }, "2026-06-05T09:02:00.000Z");
		await upsertMailboxRecord(db, { email: "gamma@other.test", name: "Gamma" }, "2026-06-05T09:02:00.000Z");
		await upsertMailboxMembership(db, "alpha@example.com", responder.id, "responder", "2026-06-05T09:03:00.000Z");
		await upsertMailboxMembership(db, "gamma@other.test", responder.id, "viewer", "2026-06-05T09:03:00.000Z");

		expect(await listApiTokenDomainOptions(db, responder)).toEqual(["example.com"]);
		expect(await listApiTokenDomainOptions(db, admin)).toEqual(["example.com", "other.test"]);
	});

	test("send audit stores metadata without message bodies", async () => {
		const db = createTestDb();
		await ensureAppSchema(db);
		const user = await createActiveUser(db, "owner@example.com");
		const created = await createApiToken(
			db,
			user,
			{ name: "Webhook", domains: ["example.com"], expiresAt: null },
			"2026-06-05T09:02:00.000Z",
		);

		await recordApiSendAudit(db, {
			tokenId: created.record.id,
			userId: user.id,
			mailboxId: "alpha@example.com",
			sender: "alpha@example.com",
			recipients: "customer@example.net",
			subject: "Hello",
			messageId: "message-1",
			status: "accepted",
			error: null,
			createdAt: "2026-06-05T09:03:00.000Z",
		});

		const audits = await listApiSendAudit(db);
		expect(audits).toHaveLength(1);
		expect(audits[0]).toEqual({
			id: audits[0]?.id,
			tokenId: created.record.id,
			userId: user.id,
			mailboxId: "alpha@example.com",
			sender: "alpha@example.com",
			recipients: "customer@example.net",
			subject: "Hello",
			messageId: "message-1",
			status: "accepted",
			error: null,
			createdAt: "2026-06-05T09:03:00.000Z",
		});
		expect(JSON.stringify(audits)).not.toContain("<p>");
	});
});

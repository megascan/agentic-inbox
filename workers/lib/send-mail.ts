import type { MailboxDO } from "../durableObject";
import { sendEmail as deliverEmail } from "../email-sender";
import type { Env } from "../types";
import { Folders } from "../../shared/folders";
import { storeAttachments } from "./attachments";
import {
	buildThreadingHeaders,
	generateMessageId,
	SenderValidationError,
	validateSender,
} from "./email-helpers";
import type { SendEmailRequest } from "./schemas";

export interface SentMailboxEmail {
	id: string;
	status: "sent";
	sender: string;
	recipients: string;
	subject: string;
}

export class SendMailboxError extends Error {
	status: number;

	constructor(status: number, message: string) {
		super(message);
		this.name = "SendMailboxError";
		this.status = status;
	}
}

export function getSenderEmail(from: SendEmailRequest["from"]): string {
	return (typeof from === "string" ? from : from.email).toLowerCase();
}

export function getSenderDomain(from: SendEmailRequest["from"]): string | null {
	return getSenderEmail(from).split("@")[1] || null;
}

export function getRecipientsForAudit(body: SendEmailRequest): string {
	const recipients: string[] = [];
	const append = (value: string | string[] | undefined) => {
		if (!value) return;
		if (Array.isArray(value)) recipients.push(...value);
		else recipients.push(value);
	};
	append(body.to);
	append(body.cc);
	append(body.bcc);
	return recipients.map((recipient) => recipient.toLowerCase()).join(", ");
}

export async function sendMailboxEmail(
	env: Env,
	executionCtx: ExecutionContext,
	stub: DurableObjectStub<MailboxDO>,
	mailboxId: string,
	body: SendEmailRequest,
): Promise<SentMailboxEmail> {
	const { to, cc, bcc, from, subject, html, text, attachments, in_reply_to, references, thread_id } = body;
	let toStr: string;
	let fromEmail: string;
	let fromDomain: string;
	try {
		({ toStr, fromEmail, fromDomain } = validateSender(to, from, mailboxId));
	} catch (error) {
		if (error instanceof SenderValidationError) throw new SendMailboxError(400, error.message);
		throw error;
	}

	const rateLimitError = await stub.checkSendRateLimit();
	if (rateLimitError) throw new SendMailboxError(429, rateLimitError);

	const { messageId, outgoingMessageId } = generateMessageId(fromDomain);
	const attachmentData = await storeAttachments(env.BUCKET, messageId, attachments);
	const date = new Date().toISOString();

	await stub.createEmail(Folders.SENT, {
		id: messageId,
		subject,
		sender: fromEmail,
		recipient: toStr,
		cc: cc ? (Array.isArray(cc) ? cc.join(", ") : cc).toLowerCase() : null,
		bcc: bcc ? (Array.isArray(bcc) ? bcc.join(", ") : bcc).toLowerCase() : null,
		date,
		body: html || text || "",
		in_reply_to: in_reply_to || null,
		email_references: references ? JSON.stringify(references) : null,
		thread_id: thread_id || in_reply_to || messageId,
		message_id: outgoingMessageId,
		raw_headers: JSON.stringify([
			{ key: "from", value: typeof from === "string" ? from : `${from.name} <${from.email}>` },
			{ key: "to", value: Array.isArray(to) ? to.join(", ") : to },
			...(cc ? [{ key: "cc", value: Array.isArray(cc) ? cc.join(", ") : cc }] : []),
			...(bcc ? [{ key: "bcc", value: Array.isArray(bcc) ? bcc.join(", ") : bcc }] : []),
			{ key: "subject", value: subject },
			{ key: "date", value: date },
			{ key: "message-id", value: `<${outgoingMessageId}>` },
		]),
	}, attachmentData);

	executionCtx.waitUntil(
		deliverEmail(env.EMAIL, {
			to,
			cc,
			bcc,
			from,
			subject,
			html,
			text,
			attachments: attachments?.map((attachment) => ({
				content: attachment.content,
				filename: attachment.filename,
				type: attachment.type,
				disposition: attachment.disposition,
				contentId: attachment.contentId,
			})),
			...(in_reply_to ? { headers: buildThreadingHeaders(in_reply_to, references || []) } : {}),
		}).catch((error: unknown) => {
			const message = error instanceof Error ? error.message : String(error);
			console.error("Deferred email delivery failed:", message);
		}),
	);

	return {
		id: messageId,
		status: "sent",
		sender: fromEmail,
		recipients: toStr,
		subject,
	};
}

import { sql, type Kysely } from 'kysely'

// The outbox for emails about orders. A row says an email is owed and where its delivery got to;
// the email itself is rendered when it's sent, so no content is stored here.
// - order_messages: the customer's confirmation and reminder, one of each per order (the primary
//   key), so a retried request can't queue one twice
// - daily_summaries: the owner's evening summary, one per day
export async function up(db: Kysely<any>): Promise<void> {
	await db.schema.createType('order_message_kind').asEnum(['confirmation', 'reminder']).execute()
	await db.schema
		.createType('message_status')
		.asEnum(['pending', 'sent', 'failed', 'skipped'])
		.execute()

	await db.schema
		.createTable('order_messages')
		.addColumn('order_id', 'uuid', col => col.notNull().references('orders.id').onDelete('cascade'))
		.addColumn('kind', sql`order_message_kind`, col => col.notNull())
		.$call(deliveryColumns)
		.addPrimaryKeyConstraint('order_messages_pkey', ['order_id', 'kind'])
		.execute()

	// The day is the New York date the summary covers (the 24 hours up to that evening).
	await db.schema
		.createTable('daily_summaries')
		.addColumn('day', 'date', col => col.primaryKey())
		.$call(deliveryColumns)
		.execute()

	// What the delivery loop asks for every minute
	for (const table of ['order_messages', 'daily_summaries']) {
		await db.schema
			.createIndex(`${table}_due`)
			.on(table)
			.column('next_attempt_at')
			.where(sql.ref('status'), '=', 'pending')
			.execute()
	}
}

// Where a message's delivery got to: shared by both tables
function deliveryColumns<T extends { addColumn: (...args: any[]) => T }>(table: T): T {
	return (
		table
			.addColumn('status', sql`message_status`, (col: any) => col.notNull().defaultTo('pending'))
			.addColumn('attempts', 'integer', (col: any) => col.notNull().defaultTo(0))
			.addColumn('next_attempt_at', 'timestamptz', (col: any) =>
				col.notNull().defaultTo(sql`now()`),
			)
			// The provider's answer for the last failed attempt (may quote the recipient's address)
			.addColumn('last_error', 'text')
			// Resend's ID for the sent email
			.addColumn('provider_id', 'varchar(255)')
			.addColumn('created_at', 'timestamptz', (col: any) => col.notNull().defaultTo(sql`now()`))
			.addColumn('sent_at', 'timestamptz')
	)
}

export async function down(db: Kysely<any>): Promise<void> {
	await db.schema.dropTable('daily_summaries').execute()
	await db.schema.dropTable('order_messages').execute()
	await db.schema.dropType('message_status').execute()
	await db.schema.dropType('order_message_kind').execute()
}

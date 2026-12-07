import { sql, type Kysely } from 'kysely'

// The outbox for messages about orders: the customer's confirmation and reminder emails, and the
// owner's notification of each new order. A row says a message is owed and where its delivery got
// to; the message itself is rendered from the order when it's sent, so no content is stored here.
// One of each kind per order (the primary key), so a retried request can't queue it twice.
export async function up(db: Kysely<any>): Promise<void> {
	await db.schema
		.createType('order_message_kind')
		.asEnum(['confirmation', 'reminder', 'owner_alert'])
		.execute()
	await db.schema
		.createType('order_message_status')
		.asEnum(['pending', 'sent', 'failed', 'skipped'])
		.execute()

	await db.schema
		.createTable('order_messages')
		.addColumn('order_id', 'uuid', col => col.notNull().references('orders.id').onDelete('cascade'))
		.addColumn('kind', sql`order_message_kind`, col => col.notNull())
		.addColumn('status', sql`order_message_status`, col => col.notNull().defaultTo('pending'))
		.addColumn('attempts', 'integer', col => col.notNull().defaultTo(0))
		.addColumn('next_attempt_at', 'timestamptz', col => col.notNull().defaultTo(sql`now()`))
		// The provider's answer for the last failed attempt (may quote the recipient's address)
		.addColumn('last_error', 'text')
		// The provider's ID for the sent message (Resend's email ID, ntfy's message ID)
		.addColumn('provider_id', 'varchar(255)')
		.addColumn('created_at', 'timestamptz', col => col.notNull().defaultTo(sql`now()`))
		.addColumn('sent_at', 'timestamptz')
		.addPrimaryKeyConstraint('order_messages_pkey', ['order_id', 'kind'])
		.execute()

	// What the delivery loop asks for every minute
	await db.schema
		.createIndex('order_messages_due')
		.on('order_messages')
		.column('next_attempt_at')
		.where(sql.ref('status'), '=', 'pending')
		.execute()
}

export async function down(db: Kysely<any>): Promise<void> {
	await db.schema.dropTable('order_messages').execute()
	await db.schema.dropType('order_message_status').execute()
	await db.schema.dropType('order_message_kind').execute()
}

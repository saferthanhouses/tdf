import { sql, type Kysely } from 'kysely'

// Emails to the owner about a run, through the same outbox as the order emails: queued when the run
// closes, in the same transaction, and sent by the delivery loop.
// - pick_list: the run's pick list, when ordering closes
// - no_open_run: a warning when a run closes and no other is open, so /order doesn't sit empty
// One of each per run (the primary key). The email is rendered when it's sent; nothing stored here.
export async function up(db: Kysely<any>): Promise<void> {
	await db.schema.createType('run_message_kind').asEnum(['pick_list', 'no_open_run']).execute()
	await db.schema
		.createTable('run_messages')
		.addColumn('run_id', 'integer', col =>
			col.notNull().references('delivery_runs.id').onDelete('cascade'),
		)
		.addColumn('kind', sql`run_message_kind`, col => col.notNull())
		// The delivery columns, as on order_messages and daily_summaries
		.addColumn('status', sql`message_status`, col => col.notNull().defaultTo('pending'))
		.addColumn('attempts', 'integer', col => col.notNull().defaultTo(0))
		.addColumn('next_attempt_at', 'timestamptz', col => col.notNull().defaultTo(sql`now()`))
		.addColumn('last_error', 'text') // may quote the recipient's address
		.addColumn('provider_id', 'varchar(255)')
		.addColumn('created_at', 'timestamptz', col => col.notNull().defaultTo(sql`now()`))
		.addColumn('sent_at', 'timestamptz')
		.addPrimaryKeyConstraint('run_messages_pkey', ['run_id', 'kind'])
		.execute()
	await db.schema
		.createIndex('run_messages_due')
		.on('run_messages')
		.column('next_attempt_at')
		.where(sql.ref('status'), '=', 'pending')
		.execute()
}

export async function down(db: Kysely<any>): Promise<void> {
	await db.schema.dropTable('run_messages').execute()
	await db.schema.dropType('run_message_kind').execute()
}

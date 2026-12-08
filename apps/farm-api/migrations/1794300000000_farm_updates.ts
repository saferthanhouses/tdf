import { sql, type Kysely } from 'kysely'

// Farm update emails, written in the admin and sent to an audience: farm updates subscribers,
// past customers, or both.
// - farm_updates: one email. Drafted, then sent now or scheduled; the delivery loop starts it when
//   it falls due, writing one update_recipients row per address, then sends those like any other
//   outbox email.
// - update_recipients: who it went to and how far each send got. A null email is a test send to the
//   owner. Each row has its own unsubscribe token, so the link works for customers who were never
//   on the subscriber list.
// - email_opt_outs: addresses that unsubscribed from farm updates. Covers customers too, so a
//   past customer who unsubscribes is never picked up again by the "past customers" audience.
export async function up(db: Kysely<any>): Promise<void> {
	await db.schema
		.createType('update_status')
		.asEnum(['draft', 'scheduled', 'sending', 'sent', 'cancelled'])
		.execute()
	await db.schema
		.createType('update_audience')
		.asEnum(['subscribers', 'customers', 'everyone'])
		.execute()

	await db.schema
		.createTable('farm_updates')
		.addColumn('id', 'serial', col => col.primaryKey())
		.addColumn('subject', 'varchar(200)', col => col.notNull())
		.addColumn('heading', 'varchar(200)', col => col.notNull())
		.addColumn('body', 'text', col => col.notNull())
		.addColumn('image_url', 'varchar(1000)')
		.addColumn('button_text', 'varchar(100)')
		.addColumn('button_url', 'varchar(1000)')
		.addColumn('audience', sql`update_audience`, col => col.notNull())
		.addColumn('status', sql`update_status`, col => col.notNull().defaultTo('draft'))
		// When it's due to go: set when scheduled, or to now for "send now"
		.addColumn('send_at', 'timestamptz')
		.addColumn('started_at', 'timestamptz')
		.addColumn('finished_at', 'timestamptz')
		.addColumn('created_at', 'timestamptz', col => col.notNull().defaultTo(sql`now()`))
		.addColumn('updated_at', 'timestamptz', col => col.notNull().defaultTo(sql`now()`))
		.addCheckConstraint(
			'farm_updates_scheduled_has_time',
			sql`status not in ('scheduled', 'sending', 'sent') or send_at is not null`,
		)
		.execute()
	await db.schema
		.createIndex('farm_updates_due')
		.on('farm_updates')
		.column('send_at')
		.where(sql.ref('status'), '=', 'scheduled')
		.execute()

	await db.schema
		.createTable('update_recipients')
		.addColumn('id', 'serial', col => col.primaryKey())
		.addColumn('update_id', 'integer', col =>
			col.notNull().references('farm_updates.id').onDelete('cascade'),
		)
		.addColumn('email', 'varchar(254)') // null: a test send to the owner
		.addColumn('unsubscribe_token', 'uuid', col =>
			col
				.notNull()
				.unique()
				.defaultTo(sql`gen_random_uuid()`),
		)
		// The delivery columns, as on order_messages, daily_summaries and run_messages
		.addColumn('status', sql`message_status`, col => col.notNull().defaultTo('pending'))
		.addColumn('attempts', 'integer', col => col.notNull().defaultTo(0))
		.addColumn('next_attempt_at', 'timestamptz', col => col.notNull().defaultTo(sql`now()`))
		.addColumn('last_error', 'text') // may quote the recipient's address
		.addColumn('provider_id', 'varchar(255)')
		.addColumn('created_at', 'timestamptz', col => col.notNull().defaultTo(sql`now()`))
		.addColumn('sent_at', 'timestamptz')
		// One email per address per update (test sends have no address, so any number of them)
		.addUniqueConstraint('update_recipients_once', ['update_id', 'email'])
		.execute()
	await db.schema
		.createIndex('update_recipients_due')
		.on('update_recipients')
		.column('next_attempt_at')
		.where(sql.ref('status'), '=', 'pending')
		.execute()

	await db.schema
		.createTable('email_opt_outs')
		.addColumn('email', 'varchar(254)', col => col.primaryKey())
		.addColumn('created_at', 'timestamptz', col => col.notNull().defaultTo(sql`now()`))
		.addCheckConstraint('email_opt_outs_email_normalized', sql`email = lower(btrim(email))`)
		.execute()
}

export async function down(db: Kysely<any>): Promise<void> {
	await db.schema.dropTable('email_opt_outs').execute()
	await db.schema.dropTable('update_recipients').execute()
	await db.schema.dropTable('farm_updates').execute()
	await db.schema.dropType('update_audience').execute()
	await db.schema.dropType('update_status').execute()
}

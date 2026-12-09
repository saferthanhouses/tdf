// The farm database's tables, and a Kysely instance for a given connection. src/db.ts makes the
// app's instance from the environment; tests make their own.
import { Kysely, PostgresDialect, type ColumnType, type Generated } from 'kysely'
import pg from 'pg'

// numeric (avg_weight_lb) as a JS number rather than a string. Weights are small, so float is exact enough.
pg.types.setTypeParser(pg.types.builtins.NUMERIC, (value: string) => Number.parseFloat(value))

export interface SubscriberTable {
	id: Generated<number>
	// Stored trimmed and lowercased, so the unique constraint catches the same address typed differently.
	email: string
	// The page the form was submitted from, e.g. "/" or "/markets".
	source: string | null
	// For unsubscribe links in the emails we send.
	unsubscribe_token: Generated<string>
	created_at: ColumnType<Date, never, never>
	unsubscribed_at: Date | null
}

export type RunStatus = 'draft' | 'open' | 'closed' | 'done'
export type MenuPricing = 'fixed' | 'per_lb'
export type OrderStatus = 'pending' | 'confirmed' | 'failed' | 'cancelled' | 'fulfilled' | 'no_show'

export interface DeliveryRunTable {
	id: Generated<number>
	name: string
	order_deadline: Date
	status: ColumnType<RunStatus, RunStatus | undefined, RunStatus>
	deposit_cents: number // also the order minimum
	opened_at: Date | null
	closed_at: Date | null
	created_at: ColumnType<Date, never, never>
}

export interface StopTable {
	id: Generated<number>
	run_id: number
	name: string
	address: string
	instructions: string | null // for customers, with the address
	pickup_start: Date
	pickup_end: Date
	sort: ColumnType<number, number | undefined, number>
}

export interface RunMenuItemTable {
	run_id: number
	square_item_id: string
	square_variation_id: string
	item_name: string
	variation_name: string
	category: string | null
	description: string | null
	image_urls: ColumnType<string[], string, string> // jsonb; written as JSON text
	pricing: MenuPricing
	unit_price_cents: number
	avg_weight_lb: number | null
	est_price_cents: number
	max_qty: number | null
	sold_out: ColumnType<boolean, boolean | undefined, boolean>
	sort: number
}

export interface OrderTable {
	id: Generated<string>
	short_code: string
	run_id: number
	stop_id: number
	name: string
	email: string
	phone: string
	est_total_cents: number
	deposit_cents: number
	square_payment_id: string | null
	status: ColumnType<OrderStatus, OrderStatus | undefined, OrderStatus>
	created_at: ColumnType<Date, never, never>
	// From the browser: a repeated submit with the same key returns this order instead of a new one
	idempotency_key: string | null
}

export interface OrderLineTable {
	order_id: string
	square_variation_id: string
	qty: number
	item_name: string
	variation_name: string
	pricing: MenuPricing
	unit_price_cents: number
	avg_weight_lb: number | null
	est_price_cents: number
}

export type OrderMessageKind = 'confirmation' | 'reminder'
export type MessageStatus = 'pending' | 'sent' | 'failed' | 'skipped'

// Where an email's delivery got to (the outbox tables)
interface DeliveryColumns {
	status: ColumnType<MessageStatus, MessageStatus | undefined, MessageStatus>
	attempts: ColumnType<number, number | undefined, number>
	next_attempt_at: ColumnType<Date, Date | undefined, Date>
	last_error: string | null
	provider_id: string | null
	created_at: ColumnType<Date, never, never>
	sent_at: Date | null
}

export interface OrderMessageTable extends DeliveryColumns {
	order_id: string
	kind: OrderMessageKind
}

// day: the New York date it covers, as 'YYYY-MM-DD'
export interface DailySummaryTable extends DeliveryColumns {
	day: ColumnType<string, string, never>
}

export type RunMessageKind = 'pick_list' | 'no_open_run'

// The owner's emails about a run: its pick list when it closes, and a warning if none is left open
export interface RunMessageTable extends DeliveryColumns {
	run_id: number
	kind: RunMessageKind
}

export type UpdateStatus = 'draft' | 'scheduled' | 'sending' | 'sent' | 'cancelled'
export type UpdateAudience = 'subscribers' | 'customers' | 'everyone'

// A farm update email, written in the admin and sent to an audience
export interface FarmUpdateTable {
	id: Generated<number>
	subject: string
	heading: string
	body: string // paragraphs, **bold** and [links](https://…); see updates/update.mapper.ts
	image_url: string | null
	button_text: string | null
	button_url: string | null
	audience: UpdateAudience
	status: ColumnType<UpdateStatus, UpdateStatus | undefined, UpdateStatus>
	send_at: Date | null
	started_at: Date | null
	finished_at: Date | null
	created_at: ColumnType<Date, never, never>
	updated_at: ColumnType<Date, Date | undefined, Date>
}

// One address an update goes to, through the outbox. A null email is a test send to the owner.
export interface UpdateRecipientTable extends DeliveryColumns {
	id: Generated<number>
	update_id: number
	email: string | null
	unsubscribe_token: Generated<string>
}

// Unsubscribed from farm updates, whether a subscriber or a past customer
export interface EmailOptOutTable {
	email: string
	created_at: ColumnType<Date, never, never>
}

export interface Database {
	subscriber: SubscriberTable
	delivery_runs: DeliveryRunTable
	stops: StopTable
	run_menu_items: RunMenuItemTable
	orders: OrderTable
	order_lines: OrderLineTable
	order_messages: OrderMessageTable
	daily_summaries: DailySummaryTable
	run_messages: RunMessageTable
	farm_updates: FarmUpdateTable
	update_recipients: UpdateRecipientTable
	email_opt_outs: EmailOptOutTable
}

export function createDb(config: pg.PoolConfig) {
	return new Kysely<Database>({ dialect: new PostgresDialect({ pool: new pg.Pool(config) }) })
}

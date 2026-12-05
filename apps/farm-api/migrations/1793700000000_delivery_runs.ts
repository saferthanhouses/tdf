import { sql, type Kysely } from 'kysely'

// Online pre-orders for delivery runs (online-ordering-menu-spec.md). A run has stops and a menu,
// snapshotted from Square when the run opens and frozen while it's open (except sold-out status).
// Orders and their lines copy what they need from the snapshot at order time.
export async function up(db: Kysely<any>): Promise<void> {
	await db.schema.createType('run_status').asEnum(['draft', 'open', 'closed', 'done']).execute()
	await db.schema.createType('menu_pricing').asEnum(['fixed', 'per_lb']).execute()
	await db.schema
		.createType('order_status')
		.asEnum(['pending', 'confirmed', 'failed', 'cancelled', 'fulfilled', 'no_show'])
		.execute()

	await db.schema
		.createTable('delivery_runs')
		.addColumn('id', 'serial', col => col.primaryKey())
		.addColumn('name', 'varchar(255)', col => col.notNull())
		.addColumn('order_deadline', 'timestamptz', col => col.notNull())
		.addColumn('status', sql`run_status`, col => col.notNull().defaultTo('draft'))
		// Charged when ordering, and also the order minimum
		.addColumn('deposit_cents', 'integer', col => col.notNull().check(sql`deposit_cents > 0`))
		.addColumn('opened_at', 'timestamptz')
		.addColumn('closed_at', 'timestamptz')
		.addColumn('created_at', 'timestamptz', col => col.notNull().defaultTo(sql`now()`))
		.execute()

	await db.schema
		.createTable('stops')
		.addColumn('id', 'serial', col => col.primaryKey())
		.addColumn('run_id', 'integer', col => col.notNull().references('delivery_runs.id').onDelete('cascade'))
		.addColumn('name', 'varchar(255)', col => col.notNull())
		.addColumn('address', 'varchar(500)', col => col.notNull())
		.addColumn('pickup_start', 'timestamptz', col => col.notNull())
		.addColumn('pickup_end', 'timestamptz', col => col.notNull())
		.addColumn('sort', 'integer', col => col.notNull().defaultTo(0))
		.addCheckConstraint('stops_pickup_window', sql`pickup_end > pickup_start`)
		.execute()
	await db.schema.createIndex('stops_run_id').on('stops').column('run_id').execute()

	await db.schema
		.createTable('run_menu_items')
		.addColumn('run_id', 'integer', col => col.notNull().references('delivery_runs.id').onDelete('cascade'))
		.addColumn('square_item_id', 'varchar(64)', col => col.notNull())
		.addColumn('square_variation_id', 'varchar(64)', col => col.notNull())
		.addColumn('item_name', 'varchar(255)', col => col.notNull())
		.addColumn('variation_name', 'varchar(255)', col => col.notNull())
		.addColumn('description', 'text')
		.addColumn('image_urls', 'jsonb', col => col.notNull().defaultTo(sql`'[]'::jsonb`))
		.addColumn('pricing', sql`menu_pricing`, col => col.notNull())
		// The fixed price, or the price per lb
		.addColumn('unit_price_cents', 'integer', col => col.notNull().check(sql`unit_price_cents > 0`))
		.addColumn('avg_weight_lb', 'numeric(8, 2)')
		// The fixed price, or round(price per lb x average weight)
		.addColumn('est_price_cents', 'integer', col => col.notNull().check(sql`est_price_cents > 0`))
		.addColumn('max_qty', 'integer', col => col.check(sql`max_qty > 0`))
		.addColumn('sold_out', 'boolean', col => col.notNull().defaultTo(false))
		.addColumn('sort', 'integer', col => col.notNull())
		.addPrimaryKeyConstraint('run_menu_items_pkey', ['run_id', 'square_variation_id'])
		.addCheckConstraint(
			'run_menu_items_weight',
			sql`(pricing = 'per_lb') = (avg_weight_lb IS NOT NULL AND avg_weight_lb > 0)`,
		)
		.execute()

	await db.schema
		.createTable('orders')
		.addColumn('id', 'uuid', col => col.primaryKey().defaultTo(sql`gen_random_uuid()`))
		// The order number customers see, e.g. K7M3QX
		.addColumn('short_code', 'varchar(8)', col => col.notNull().unique())
		.addColumn('run_id', 'integer', col => col.notNull().references('delivery_runs.id'))
		.addColumn('stop_id', 'integer', col => col.notNull().references('stops.id'))
		.addColumn('name', 'varchar(255)', col => col.notNull())
		.addColumn('email', 'varchar(254)', col => col.notNull())
		.addColumn('phone', 'varchar(32)', col => col.notNull())
		.addColumn('est_total_cents', 'integer', col => col.notNull())
		.addColumn('deposit_cents', 'integer', col => col.notNull())
		.addColumn('square_payment_id', 'varchar(64)')
		.addColumn('status', sql`order_status`, col => col.notNull().defaultTo('pending'))
		.addColumn('created_at', 'timestamptz', col => col.notNull().defaultTo(sql`now()`))
		.execute()
	await db.schema.createIndex('orders_run_id').on('orders').columns(['run_id', 'stop_id']).execute()

	await db.schema
		.createTable('order_lines')
		.addColumn('order_id', 'uuid', col => col.notNull().references('orders.id').onDelete('cascade'))
		.addColumn('square_variation_id', 'varchar(64)', col => col.notNull())
		.addColumn('qty', 'integer', col => col.notNull().check(sql`qty > 0`))
		.addColumn('item_name', 'varchar(255)', col => col.notNull())
		.addColumn('variation_name', 'varchar(255)', col => col.notNull())
		.addColumn('pricing', sql`menu_pricing`, col => col.notNull())
		.addColumn('unit_price_cents', 'integer', col => col.notNull())
		.addColumn('avg_weight_lb', 'numeric(8, 2)')
		.addColumn('est_price_cents', 'integer', col => col.notNull())
		.addPrimaryKeyConstraint('order_lines_pkey', ['order_id', 'square_variation_id'])
		.execute()
}

export async function down(db: Kysely<any>): Promise<void> {
	for (const table of ['order_lines', 'orders', 'run_menu_items', 'stops', 'delivery_runs']) {
		await db.schema.dropTable(table).execute()
	}
	for (const type of ['order_status', 'menu_pricing', 'run_status']) await db.schema.dropType(type).execute()
}

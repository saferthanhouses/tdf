import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadAdminConfig } from './config.js'

const square = {
	SQUARE_ACCESS_TOKEN: 'EAAA-token',
	SQUARE_ENV: 'sandbox',
	SQUARE_ONLINE_LOCATION_ID: 'LOC',
	SQUARE_ATTR_ORDERABLE_ID: 'O',
	SQUARE_ATTR_MAXQTY_ID: 'M',
	SQUARE_ATTR_AVGWEIGHT_ID: 'A',
}

test('defaults: port 3003, no deposit default, Square not set up (with what is missing)', () => {
	const config = loadAdminConfig({})
	assert.equal(config.port, 3003)
	assert.equal(config.defaultDepositCents, undefined)
	assert.deepEqual(config.square, {
		ok: false,
		missing: ['SQUARE_ACCESS_TOKEN', 'SQUARE_ONLINE_LOCATION_ID', 'SQUARE_ATTR_ORDERABLE_ID', 'SQUARE_ATTR_MAXQTY_ID', 'SQUARE_ATTR_AVGWEIGHT_ID'],
	})
})

test('empty values count as unset (compose passes them as empty strings)', () => {
	const config = loadAdminConfig({ ...square, SQUARE_ATTR_AVGWEIGHT_ID: '', DEFAULT_DEPOSIT_CENTS: '' })
	assert.deepEqual(config.square, { ok: false, missing: ['SQUARE_ATTR_AVGWEIGHT_ID'] })
	assert.equal(config.defaultDepositCents, undefined)
})

test('fully set up', () => {
	const config = loadAdminConfig({ ...square, DEFAULT_DEPOSIT_CENTS: '2500', ADMIN_PORT: '4000' })
	assert.equal(config.port, 4000)
	assert.equal(config.defaultDepositCents, 2500)
	assert.deepEqual(config.square, {
		ok: true,
		token: 'EAAA-token',
		environment: 'sandbox',
		snapshot: { locationId: 'LOC', orderableAttributeId: 'O', maxQtyAttributeId: 'M', avgWeightAttributeId: 'A' },
	})
})

test('bad values fail loudly', () => {
	assert.throws(() => loadAdminConfig({ DEFAULT_DEPOSIT_CENTS: '25.50' }), /whole number of cents/)
	assert.throws(() => loadAdminConfig({ SQUARE_ENV: 'staging' }), /production or sandbox/)
	assert.throws(() => loadAdminConfig({ ADMIN_PORT: 'abc' }), /port/)
})

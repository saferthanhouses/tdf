import { createDb } from './database.js'
import { env } from './env.js'

export type * from './database.js'

export const db = createDb({ ...env.pg })

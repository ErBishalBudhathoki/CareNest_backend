/**
 * B54 repair: invoice idempotency index.
 *
 * `uniq_invoice_idempotency` was created as a unique *sparse* index on
 * `metadata.idempotencyKey`. Sparse indexes still index explicit `null`, and the
 * Invoice schema used to default that field to `null`, so every keyless
 * POST /api/invoices after the first one failed with E11000.
 *
 * This script:
 *   1. removes stored `metadata.idempotencyKey: null` values (field becomes absent);
 *   2. replaces `uniq_invoice_idempotency` with a unique *partial* index that only
 *      covers string keys.
 *
 * Safe to run more than once. Defaults to a dry run.
 *
 * Usage:
 *   cd backend
 *   node scripts/fix_invoice_idempotency_index.js           # dry run
 *   node scripts/fix_invoice_idempotency_index.js --apply   # make changes
 */

const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../.env') });
const { MongoClient } = require('mongodb');

const APPLY = process.argv.includes('--apply');
const uri = process.env.MONGODB_URI;
const DB_NAME = process.env.DB_NAME || 'Invoice';
const INDEX_NAME = 'uniq_invoice_idempotency';
const PARTIAL_OPTIONS = {
  unique: true,
  partialFilterExpression: { 'metadata.idempotencyKey': { $type: 'string' } },
  name: INDEX_NAME,
};

async function main() {
  if (!uri) throw new Error('MONGODB_URI is not set');
  if (/prod/i.test(DB_NAME) || process.env.NODE_ENV === 'production') {
    console.warn('WARNING: this looks like a production database. Re-check before using --apply.');
  }

  const client = new MongoClient(uri);
  await client.connect();
  try {
    const invoices = client.db(DB_NAME).collection('invoices');

    const nullCount = await invoices.countDocuments({
      'metadata.idempotencyKey': { $type: 'null' },
    });
    const indexes = await invoices.indexes();
    const current = indexes.find((ix) => ix.name === INDEX_NAME);
    console.log(`Invoices with metadata.idempotencyKey = null: ${nullCount}`);
    console.log(`Current ${INDEX_NAME}:`, current ? JSON.stringify(current) : 'missing');

    if (!APPLY) {
      console.log('Dry run only. Re-run with --apply to make changes.');
      return;
    }

    if (nullCount > 0) {
      const res = await invoices.updateMany(
        { 'metadata.idempotencyKey': { $type: 'null' } },
        { $unset: { 'metadata.idempotencyKey': '' } },
      );
      console.log(`Unset null idempotency keys on ${res.modifiedCount} invoices`);
    }

    const alreadyPartial =
      current && current.unique && current.partialFilterExpression && !current.sparse;
    if (!alreadyPartial) {
      if (current) {
        await invoices.dropIndex(INDEX_NAME);
        console.log(`Dropped legacy ${INDEX_NAME}`);
      }
      await invoices.createIndex({ 'metadata.idempotencyKey': 1 }, PARTIAL_OPTIONS);
      console.log(`Created partial unique ${INDEX_NAME}`);
    } else {
      console.log(`${INDEX_NAME} is already partial; nothing to do`);
    }
  } finally {
    await client.close();
  }
}

main().catch((err) => {
  console.error('Failed:', err.message);
  process.exit(1);
});

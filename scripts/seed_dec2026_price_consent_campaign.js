#!/usr/bin/env node
/**
 * Seeds the first real price-change consent case: the December 2026 NDIS
 * price update (effective 1 Dec 2026).
 *
 * Creates ONE DRAFT campaign per --org covering the raised support items and
 * one pending consent per active client in that org. Deliberately NOT sent —
 * review it in the admin UI (Price Change Consents), then send from there so
 * the notification fan-out is a deliberate, auditable action.
 *
 * Usage: node scripts/seed_dec2026_price_consent_campaign.js --org <organizationId>
 */
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../.env') });
const mongoose = require('mongoose');
const SupportItem = require('../models/SupportItem');
const service = require('../services/priceChangeConsentService');

// National caps after the 1-Dec-2026 increase (01_004/01_016 self-care &
// standard supports, 01_019, 01_020). Used to locate the raised items in the
// catalogue so the seed never hardcodes item numbers that could drift.
const RAISED_NATIONAL_CAPS = [65.73, 63.42, 64.59];

const DESCRIPTION = [
  'NDIS Pricing Arrangements price update effective 1 December 2026.',
  'National caps rose: 01_004/01_016 61.16/85.62/91.74 -> 65.73;',
  '01_019 59.01/82.61/88.52 -> 63.42; 01_020 60.10/84.14/90.15 -> 64.59.',
  'Participants must agree to the new prices before they apply to their',
  'supports (NDIA consent rule). Superseded November caps remain valid for',
  'back-dated November invoices.',
].join(' ');

async function main() {
  const orgIdx = process.argv.indexOf('--org');
  const organizationId = orgIdx >= 0 ? process.argv[orgIdx + 1] : null;
  if (!organizationId) {
    console.error('Usage: node scripts/seed_dec2026_price_consent_campaign.js --org <organizationId>');
    process.exit(2);
  }

  // Same connection contract as the other backend scripts: the URI may omit
  // the database; DB_NAME (or 'Invoice') supplies it. Without dbName this
  // silently lands on the default 'test' database.
  await mongoose.connect(process.env.MONGODB_URI, {
    dbName: process.env.DB_NAME || 'Invoice',
  });

  const items = await SupportItem.find({
    $or: [
      { 'priceCaps.national': { $in: RAISED_NATIONAL_CAPS } },
      { price: { $in: RAISED_NATIONAL_CAPS } },
    ],
  }).lean();
  const numbers = [...new Set(items.map((i) => i.supportItemNumber))].sort();
  if (numbers.length === 0) {
    console.error('No raised Dec-1 items found in the catalogue — aborting.');
    process.exit(1);
  }

  const campaign = await service.createCampaign(
    organizationId,
    {
      title: 'NDIS price update — December 2026',
      description: DESCRIPTION,
      effectiveDate: '2026-12-01T00:00:00Z',
      source: 'ndis_price_update',
      supportItemNumbers: numbers,
      // omitted affectedClientIds = every active client in the org
    },
    { userId: 'seed', email: 'seed@carenest.local', name: 'Seed script' }
  );

  console.log(
    `Created DRAFT campaign ${campaign._id}\n` +
      `  org:            ${organizationId}\n` +
      `  participants:   ${campaign.affectedClientIds.length}\n` +
      `  raised items:   ${numbers.join(', ')}\n` +
      `Review + send it from the admin Price Change Consents screen.`
  );
  await mongoose.disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
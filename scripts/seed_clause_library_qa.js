/* eslint-disable no-console */
/**
 * QA seed for the organisation clause-library / custom service-agreement flow.
 *
 * Creates (idempotently) on the configured dev database:
 *   - a registered QA organisation (NSW)
 *   - an admin login (role admin + admin UserOrganization)
 *   - two participant clients + their client-portal logins
 *   - the NDIS support catalogue from assets/ndis_support_items.json (including
 *     the Public Holiday items used for holiday-rate billing)
 *   - one custom public holiday (2026-12-25) so the holiday-rated preview is
 *     deterministic even when the Nager.Date feed is unreachable
 *
 * Usage (dev only):
 *   node scripts/seed_clause_library_qa.js
 */

const path = require('path');
const fs = require('fs');
const bcrypt = require('bcryptjs');
const mongoose = require('mongoose');
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });

const connectMongoose = require('../config/mongoose');
const Organization = require('../models/Organization');
const User = require('../models/User');
const Client = require('../models/Client');
const UserOrganization = require('../models/UserOrganization');
const SupportItem = require('../models/SupportItem');

const ADMIN_EMAIL = 'qa.clause.admin@mailinator.com';
const ADMIN_PASSWORD = process.env.QA_ADMIN_PASSWORD || '';
const CLIENT_PASSWORD = process.env.QA_CLIENT_PASSWORD || '';

const CLIENTS = [
  {
    email: 'qa.clause.client1@mailinator.com',
    first: 'Ada',
    last: 'Lovelace',
    ndisNumber: '431000001',
    fundingType: 'plan_managed',
  },
  {
    email: 'qa.clause.client2@mailinator.com',
    first: 'Grace',
    last: 'Hopper',
    ndisNumber: '431000002',
    fundingType: 'self_managed',
  },
];

function organizationCode() {
  return 'CLAUSEQA';
}

function isValidAbn(abn) {
  const d = String(abn || '').replace(/\s/g, '');
  if (!/^\d{11}$/.test(d)) return false;
  const n = d.split('').map(Number);
  n[0] -= 1;
  const w = [10, 1, 3, 5, 7, 9, 11, 13, 15, 17, 19];
  return n.reduce((a, x, i) => a + x * w[i], 0) % 89 === 0;
}

function parseNdisPrice(value) {
  if (value === null || value === undefined) return null;
  const cleaned = String(value).replace(/[^0-9.]/g, '').trim();
  if (!cleaned) return null;
  const n = Number(cleaned);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function parseNdisDate(value) {
  const s = String(value || '').replace(/[^0-9]/g, '');
  if (s.length !== 8) return null;
  return new Date(Date.UTC(Number(s.slice(0, 4)), Number(s.slice(4, 6)) - 1, Number(s.slice(6, 8))));
}

async function ensureOrganization() {
  const code = organizationCode();
  let org = await Organization.findOne({
    $or: [{ organizationCode: code }, { code }, { ownerEmail: ADMIN_EMAIL }],
  });
  if (!org) {
    org = await Organization.create({
      name: 'Carenest Clause QA Provider',
      organizationName: 'Carenest Clause QA Provider',
      code,
      organizationCode: code,
      ownerEmail: ADMIN_EMAIL,
      abn: isValidAbn('53004085616') ? '53004085616' : undefined,
      address: {
        street: '1 QA Street',
        city: 'Sydney',
        state: 'NSW',
        postcode: '2000',
        country: 'Australia',
      },
      contactDetails: { email: ADMIN_EMAIL, emailVerified: true },
      ndisRegistration: {
        isRegistered: true,
        status: 'registered',
        registrationNumber: '93940595',
      },
      subscription: { status: 'active' },
      isActive: true,
    });
    console.log('org: created', org._id.toString());
  } else {
    await Organization.updateOne(
      { _id: org._id },
      {
        $set: {
          name: org.name || 'Carenest Clause QA Provider',
          organizationName: org.organizationName || 'Carenest Clause QA Provider',
          organizationCode: code,
          code,
          abn: isValidAbn(org.abn) ? org.abn : '53004085616',
          'address.state': 'NSW',
          'contactDetails.email': org.contactDetails?.email || ADMIN_EMAIL,
          'contactDetails.emailVerified': true,
          'ndisRegistration.isRegistered': true,
          'ndisRegistration.status': 'registered',
          'ndisRegistration.registrationNumber':
            org.ndisRegistration?.registrationNumber || '93940595',
          'subscription.status': 'active',
          isActive: true,
        },
      },
    );
    console.log('org: updated', org._id.toString());
  }
  return org;
}

async function ensureLogin(email, password, profile) {
  const login = mongoose.connection.collection('login');
  const hash = bcrypt.hashSync(password, 12);
  await login.updateOne(
    { email: email.toLowerCase() },
    {
      $set: {
        email: email.toLowerCase(),
        password: hash,
        loginAttempts: 0,
        lockUntil: null,
        isActive: true,
        updatedAt: new Date(),
        ...profile,
      },
      $setOnInsert: { createdAt: new Date() },
    },
    { upsert: true },
  );
  console.log('login:', email);
}

async function ensureUserProfile(email, profile) {
  const users = mongoose.connection.collection('users');
  const existing = await users.findOne({ email: email.toLowerCase() });
  const doc = {
    email: email.toLowerCase(),
    firstName: profile.firstName,
    lastName: profile.lastName,
    role: profile.role,
    roles: profile.roles,
    organizationId: String(profile.organizationId),
    organizationCode: organizationCode(),
    isActive: true,
    isDeleted: false,
    updatedAt: new Date(),
    ...(profile.clientId ? { clientId: profile.clientId } : {}),
  };
  if (existing) {
    await users.updateOne({ _id: existing._id }, { $set: doc });
    return existing._id;
  }
  doc.createdAt = new Date();
  const result = await users.insertOne(doc);
  return result.insertedId;
}

async function ensureAdmin(org) {
  const userId = await ensureUserProfile(ADMIN_EMAIL, {
    firstName: 'Quinn',
    lastName: 'Admin',
    role: 'admin',
    roles: ['admin'],
    organizationId: org._id,
  });
  await ensureLogin(ADMIN_EMAIL, ADMIN_PASSWORD, {
    firstName: 'Quinn',
    lastName: 'Admin',
    role: 'admin',
    roles: ['admin'],
    organizationId: String(org._id),
  });
  await UserOrganization.updateOne(
    { userId, organizationId: org._id },
    {
      $set: {
        role: 'admin',
        permissions: ['read', 'write', 'delete', 'manage_users', 'manage_billing'],
        isActive: true,
        lastAccessedAt: new Date(),
      },
      $setOnInsert: { joinedAt: new Date() },
    },
    { upsert: true },
  );
  console.log('admin ready:', ADMIN_EMAIL);
}

async function ensureClient(org, spec) {
  let client = await Client.findOne({
    organizationId: String(org._id),
    clientEmail: spec.email,
  });
  if (!client) {
    client = await Client.create({
      organizationId: String(org._id),
      clientEmail: spec.email,
      clientFirstName: spec.first,
      clientLastName: spec.last,
      clientPhone: '0400000001',
      clientAddress: '1 QA Street',
      clientCity: 'Sydney',
      clientState: 'NSW',
      clientZip: '2000',
      fundingType: spec.fundingType,
      ndisNumber: spec.ndisNumber,
      isActive: true,
    });
  }
  const userId = await ensureUserProfile(spec.email, {
    firstName: spec.first,
    lastName: spec.last,
    role: 'client',
    roles: ['client'],
    organizationId: org._id,
    clientId: client._id,
  });
  await ensureLogin(spec.email, CLIENT_PASSWORD, {
    firstName: spec.first,
    lastName: spec.last,
    role: 'client',
    roles: ['client'],
    organizationId: String(org._id),
    clientId: client._id,
  });
  await UserOrganization.updateOne(
    { userId, organizationId: org._id },
    {
      $set: { role: 'employee', permissions: ['read'], isActive: true, lastAccessedAt: new Date() },
      $setOnInsert: { joinedAt: new Date() },
    },
    { upsert: true },
  );
  console.log('client ready:', spec.email, client._id.toString());
  return client;
}

async function seedSupportItems() {
  const jsonPath = path.resolve(__dirname, '../../assets/ndis_support_items.json');
  if (!fs.existsSync(jsonPath)) {
    throw new Error(`NDIS catalogue not found at ${jsonPath}`);
  }
  const raw = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
  const ops = [];
  let skipped = 0;
  for (const item of raw) {
    const supportItemNumber = String(item['Support Item Number'] || '').trim();
    const supportItemName = String(item['Support Item Name'] || '').trim();
    if (!supportItemNumber || !supportItemName) {
      skipped += 1;
      continue;
    }
    const national = parseNdisPrice(item.National);
    const remote = parseNdisPrice(item.Remote);
    const veryRemote = parseNdisPrice(item['Very Remote']);
    const startDate = parseNdisDate(item['Start date']) || new Date('2026-07-01T00:00:00Z');
    const endDate = parseNdisDate(item['End Date']) || new Date('9999-12-31T00:00:00Z');
    const priceCaps = {};
    if (national != null) priceCaps.national = national;
    if (remote != null) priceCaps.remote = remote;
    if (veryRemote != null) priceCaps.veryRemote = veryRemote;
    if (!Object.keys(priceCaps).length) {
      skipped += 1;
      continue;
    }
    ops.push({
      updateOne: {
        filter: { supportItemNumber, startDate },
        update: {
          $set: {
            supportItemNumber,
            supportItemName,
            price: national ?? 0,
            priceCaps,
            unit: String(item.Unit || '').trim(),
            isLegacy: item.isLegacy === true,
            isActive: true,
            startDate,
            endDate,
            priceGuideVersion: '2026-27-qa',
            supportCategoryNumberPACE: String(item['Support Category Number (PACE)'] || ''),
            supportCategoryNamePACE: String(item['Support Category Name (PACE)'] || ''),
            supportType: String(item.Type || ''),
          },
        },
        upsert: true,
      },
    });
  }
  if (ops.length) await SupportItem.bulkWrite(ops, { ordered: false });
  console.log(`support items: upserted ${ops.length} (skipped ${skipped})`);
}

async function seedHoliday(org) {
  const db = mongoose.connection.db;
  await db.collection('holidaysList').updateOne(
    { organizationId: String(org._id), Date: '2026-12-25' },
    {
      $set: {
        organizationId: String(org._id),
        Holiday: 'Christmas Day (QA)',
        Date: '2026-12-25',
        Day: 'Friday',
        isCustom: true,
        jurisdiction: 'AU-NSW',
        source: 'qa-seed',
        updatedAt: new Date(),
      },
      $setOnInsert: { createdAt: new Date() },
    },
    { upsert: true },
  );
  console.log('holiday seeded: 2026-12-25, org', String(org._id));
}


if (!ADMIN_PASSWORD || !CLIENT_PASSWORD) {
  console.error('Set QA_ADMIN_PASSWORD and QA_CLIENT_PASSWORD env vars.');
  process.exit(1);
}

async function main() {
  await connectMongoose();
  const org = await ensureOrganization();
  await ensureAdmin(org);
  for (const spec of CLIENTS) await ensureClient(org, spec);
  await seedSupportItems();
  await seedHoliday(org);
  console.log('\nQA seed complete.');
  console.log('  admin:', ADMIN_EMAIL);
  console.log('  clients:', CLIENTS.map((c) => c.email).join(', '));
  console.log('  orgId:', org._id.toString());
  await mongoose.connection.close();
}

main().catch(async (error) => {
  console.error('QA seed failed:', error.message);
  await mongoose.connection.close().catch(() => {});
  process.exit(1);
});

#!/usr/bin/env node
/* eslint-disable no-console */
/**
 * QA seed for client invoicing (NDIS time bands + SIL) and payslips.
 *
 * Idempotent. Targets the configured database (dev only):
 *
 * Registered org VPMU72 ("Onboard Care Co"):
 *   - NDIS registration, valid ABN, NSW address, holidays 25/26 Dec 2026
 *   - NDIA-managed non-SIL client + assignment + worked times covering
 *     weekday daytime (with a 30-min break), weekday evening, overnight into
 *     night, Saturday, Sunday, and an overnight shift into Christmas Day (PH)
 *   - NDIA-managed SIL client + SIL property + occupancy + ratio rules +
 *     accepted quote + active roster of care (day/evening/active night/
 *     sleepover) + SIL shifts and worked times (Sat/Sun/PH/break)
 *   - plan-managed client + worked times (excluded from NDIS claims)
 *
 * Unregistered org QUPM1:
 *   - client/assignment/worked time in a modifier category (participation 4)
 *     and a blocked category (SIL 8), dated in 2027 (after the 2027-01-01
 *     registration pricing policy effective date)
 *
 * Payroll: runs scripts/seed_payroll_qa.js first so the payroll employees,
 * onboarding bank/super profiles, leave and worked times exist.
 *
 * Usage: node scripts/seed_billing_payroll_qa.js
 */

const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const mongoose = require('mongoose');
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });
const { firebaseConfig } = require('../config/firebase');
const User = require('../models/User');

const Organization = require('../models/Organization');
const Client = require('../models/Client');
const ClientAssignment = require('../models/ClientAssignment');
const WorkedTime = require('../models/WorkedTime');
const SupportItem = require('../models/SupportItem');
const SILProperty = require('../models/SILProperty');
const SILOccupancy = require('../models/SILOccupancy');
const SILRatioRule = require('../models/SILRatioRule');
const SILQuote = require('../models/SILQuote');
const SILRosterOfCare = require('../models/SILRosterOfCare');
const Shift = require('../models/Shift');

const REGISTERED_ORG_CODE = 'VPMU72';
const UNREGISTERED_ORG_CODE = 'QUPM1';
const PERIOD_FROM = '2026-12-14';
const PERIOD_TO = '2026-12-27';

const NDIA_CLIENT_EMAIL = 'billing.ndia.client@mailinator.com';
const PLAN_CLIENT_EMAIL = 'billing.plan.client@mailinator.com';
const FLOW_CLIENT_EMAIL = 'invoice.flow.client@mailinator.com';
const FLOW_EMPLOYEE_EMAIL = 'roiraket@guerrillamailblock.com';
const SIL_CLIENT_EMAIL = 'billing.sil.client@mailinator.com';
const WORKER_EMAIL = 'billing.worker@mailinator.com';
const SIL_WORKER_EMAIL = 'billing.sil.worker@mailinator.com';
const UNREG_MODIFIER_EMAIL = 'billing.unreg.modifier@mailinator.com';
const UNREG_BLOCKED_EMAIL = 'billing.unreg.blocked@mailinator.com';
const QA_ADMIN_EMAIL = 'billing.qa.admin@mailinator.com';
const QA_ADMIN_PASSWORD = 'Qa#Billing2026!';

const BAND_RE = /\s-\s(Weekday Daytime|Weekday Evening|Weekday Night|Saturday|Sunday|Public Holiday)$/i;

/** Sydney wall-clock string (Dec/Jan are AEDT, UTC+11) → Date. */
const sydney = (local) => new Date(`${local}+11:00`);

function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function capOf(item) {
  const caps = item?.priceCaps;
  if (caps && typeof caps === 'object') {
    const national = Number(caps.national);
    if (Number.isFinite(national) && national > 0) return national;
    const standard = caps.standard && typeof caps.standard === 'object' ? caps.standard : null;
    if (standard) {
      const nsw = Number(standard.NSW);
      if (Number.isFinite(nsw) && nsw > 0) return nsw;
    }
  }
  const price = Number(item?.price);
  return Number.isFinite(price) && price > 0 ? price : null;
}

/** Find a support item stem (cat + standard/high intensity) with all six band siblings. */
async function findBandSet(categoryNumber, { highIntensity = false } = {}) {
  const items = await SupportItem.find({
    supportCategoryNumberPACE: String(categoryNumber),
    isActive: { $ne: false },
  }).lean();
  const byStem = new Map();
  for (const item of items) {
    const name = String(item.supportItemName || '');
    if (/ - TTP$/i.test(name)) continue;
    if (highIntensity && !/High Intensity/i.test(name)) continue;
    const match = name.match(BAND_RE);
    if (!match) continue;
    const band = match[1].toLowerCase();
    const stem = name.slice(0, name.length - match[0].length);
    if (!byStem.has(stem)) byStem.set(stem, {});
    byStem.get(stem)[band] = item;
  }
  for (const [stem, map] of byStem.entries()) {
    if (Object.keys(map).length >= 6) return { stem, items: map, category: String(categoryNumber) };
  }
  return null;
}

/** First modifier category (participation 4 preferred, then daily living 1) with a full band set. */
async function findModifierBandSet() {
  for (const cat of ['4', '1', '15', '9']) {
    const set = await findBandSet(cat);
    if (set) return set;
  }
  return null;
}

async function findSilSupportItems() {
  const items = await SupportItem.find({
    supportCategoryNumberPACE: '8',
    unit: { $regex: /^h$/i },
    isActive: { $ne: false },
  })
    .sort({ startDate: -1 })
    .limit(60)
    .lean();
  const seen = new Set();
  const unique = [];
  for (const item of items) {
    if (seen.has(item.supportItemNumber)) continue;
    seen.add(item.supportItemNumber);
    unique.push(item);
  }
  return unique;
}

const richItem = (doc) => ({
  itemNumber: doc.supportItemNumber,
  itemName: doc.supportItemName,
  supportCategoryNumber: doc.supportCategoryNumberPACE,
  supportCategoryName: doc.supportCategoryNamePACE,
  registrationGroupNumber: doc.registrationGroupNumber ?? null,
  registrationGroupName: doc.registrationGroupName ?? '',
  unit: doc.unit || 'H',
  type: 'Priced Supports',
  isQuotable: false,
  startDate: doc.startDate || null,
  endDate: doc.endDate || null,
  supportPurposeId: 1,
  generalCategory: doc.generalCategory || 'Core Supports',
});

async function ensureClient(orgId, def) {
  let client = await Client.findOne({ organizationId: orgId, clientEmail: def.email });
  if (!client) {
    client = await Client.create({
      organizationId: orgId,
      clientEmail: def.email,
      clientFirstName: def.first,
      clientLastName: def.last,
      clientPhone: '0400000000',
      clientAddress: '1 QA Street',
      clientCity: 'Sydney',
      clientState: 'NSW',
      clientZip: '2000',
      fundingType: def.fundingType,
      ndisNumber: def.ndisNumber || '',
      plan: def.plan || undefined,
      isActive: true,
    });
    console.log(`  client created: ${def.email}`);
  } else {
    const patch = {
      fundingType: def.fundingType,
      ndisNumber: def.ndisNumber || client.ndisNumber || '',
      clientState: 'NSW',
      clientZip: '2000',
      isActive: true,
      deletedAt: null,
    };
    if (def.plan) patch.plan = def.plan;
    await Client.updateOne({ _id: client._id }, { $set: patch });
    console.log(`  client ok: ${def.email}`);
  }
  return client;
}

function shiftRecord({
  orgId,
  employeeEmail,
  client,
  assignment,
  item,
  dateKey,
  startLocal,
  endLocal,
  breakMinutes = 0,
  silShiftId = null,
  shiftType = 'standard',
}) {
  const start = sydney(startLocal);
  const end = sydney(endLocal);
  const grossHours = (end.getTime() - start.getTime()) / 3600000;
  const paidHours = round2(Math.max(0, grossHours - breakMinutes / 60));
  const hh = Math.floor(paidHours);
  const mm = Math.round((paidHours - hh) * 60);
  const timeWorked = `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:00`;
  return {
    userEmail: employeeEmail,
    clientEmail: client.clientEmail,
    assignedClientId: silShiftId ? undefined : assignment?._id,
    silShiftId: silShiftId || undefined,
    organizationId: orgId,
    workDate: new Date(`${dateKey}T00:00:00.000Z`),
    date: new Date(`${dateKey}T00:00:00.000Z`),
    shiftDate: dateKey,
    shiftStartTime: startLocal.slice(11, 16),
    shiftEndTime: endLocal.slice(11, 16),
    shiftBreak: breakMinutes > 0 ? breakMinutes : 'No',
    breakDuration: breakMinutes,
    shiftIndex: 0,
    shiftKey: `${dateKey}_${startLocal.slice(11, 16)}`,
    clientRequestId: `seed-billing-${client.clientEmail}-${dateKey}-${startLocal.slice(11, 16)}`,
    ndisItem: item ? richItem(item) : undefined,
    highIntensity: false,
    shiftType,
    startTime: start,
    endTime: end,
    timeWorked,
    totalSeconds: Math.round(paidHours * 3600),
    totalHours: paidHours,
    providerType: 'standard',
    state: 'NSW',
    postcode: '2000',
    serviceLocationPostcode: '2000',
    isActive: true,
  };
}

async function ensureAssignment({ orgId, employeeEmail, client, item, slots }) {
  await ClientAssignment.deleteMany({ organizationId: orgId, clientEmail: client.clientEmail });
  return ClientAssignment.create({
    schedule: (slots || []).map((slot) => ({
      date: slot.date,
      startTime: slot.startTime,
      endTime: slot.endTime,
      break: slot.break || 'No',
      highIntensity: false,
      ndisItem: richItem(item),
    })),
    userEmail: employeeEmail,
    clientEmail: client.clientEmail,
    clientId: client._id,
    organizationId: orgId,
    assignedNdisItemNumber: item.supportItemNumber,
    isActive: true,
  });
}

const RANDOM_GMAIL_ADDRESS = 'carenest.qa.mailbox@gmail.com';

/** Random 16-letter Gmail-style app password (no spaces, lowercase). */
function randomAppPassword() {
  const letters = 'abcdefghijklmnopqrstuvwxyz';
  return Array.from(crypto.randomBytes(16))
    .map((byte) => letters[byte % letters.length])
    .join('');
}

/**
 * Encrypt an app password the same way the app does: ChaCha20-Poly1305 under
 * SHA-256(clientSecret), packed as `v2:` + base64url(nonce[12] || ct || mac[16]).
 */
function encryptAppPasswordV2(password, clientSecret) {
  const key = crypto.createHash('sha256').update(clientSecret, 'utf8').digest();
  const nonce = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('chacha20-poly1305', key, nonce);
  const ciphertext = Buffer.concat([cipher.update(password, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return 'v2:' + Buffer.concat([nonce, ciphertext, tag]).toString('base64url');
}

/**
 * Seed the org's Email Settings (Gmail address + app password) with RANDOM
 * values so the invoicing/claiming/SIL workflows pass their setup gate. No
 * email is actually sent in QA. The key is wrapped with the server-side wrap
 * secret so orgMailService can decrypt the password if sending is enabled.
 */
async function ensureOrgMailSettings({
  organizationId,
  userEmail,
  businessName,
  useRealMailbox = false,
}) {
  const InvoicingEmailDetail = require('../models/InvoicingEmailDetail');
  const InvoicingEmailKey = require('../models/InvoicingEmailKey');
  const { wrap } = require('../utils/invoicingKeyWrap');
  const orgMailService = require('../services/orgMailService');

  const normalizedEmail = String(userEmail || '').trim().toLowerCase();

  // With SEED_REAL_MAIL=1, use the real Gmail mailbox + app password from the
  // environment (ADMIN_EMAIL/OWNER_EMAIL + APP_PASSWORD) so email delivery can
  // be tested end-to-end. Otherwise seed random, non-deliverable credentials.
  const envMailbox = String(
    process.env.ADMIN_EMAIL || process.env.OWNER_EMAIL || '',
  )
    .trim()
    .toLowerCase();
  // Gmail displays app passwords in 4-letter groups; strip whitespace so SMTP
  // auth receives the 16-character password.
  const envAppPassword = String(process.env.APP_PASSWORD || '').replace(/\s+/g, '');
  const usingRealMailbox = Boolean(
    useRealMailbox && envMailbox && envAppPassword,
  );
  const mailboxEmail = usingRealMailbox ? envMailbox : RANDOM_GMAIL_ADDRESS;
  const appPassword = usingRealMailbox ? envAppPassword : randomAppPassword();
  const clientSecret = crypto.randomBytes(32).toString('base64url');
  const encryptedPassword = encryptAppPasswordV2(appPassword, clientSecret);

  await InvoicingEmailDetail.findOneAndUpdate(
    { userEmail: normalizedEmail, organizationId: String(organizationId) },
    {
      $set: {
        userEmail: normalizedEmail,
        organizationId: String(organizationId),
        invoicingBusinessName: businessName || 'CareNest QA',
        email: mailboxEmail,
        encryptedPassword,
        isActive: true,
      },
    },
    { upsert: true, new: true, setDefaultsOnInsert: true },
  );
  await InvoicingEmailKey.findOneAndUpdate(
    { userEmail: normalizedEmail, organizationId: String(organizationId) },
    {
      $set: {
        userEmail: normalizedEmail,
        organizationId: String(organizationId),
        invoicingBusinessKey: wrap(clientSecret),
      },
    },
    { upsert: true, new: true, setDefaultsOnInsert: true },
  );

  const resolved = await orgMailService.resolveOrgMailCredentials({
    organizationId: String(organizationId),
    userEmail: normalizedEmail,
  });
  if (!resolved || resolved.email !== mailboxEmail || resolved.password !== appPassword) {
    console.warn(
      '  email settings: stored but could not be decrypted in this process — ' +
        'set INVOICING_EMAIL_KEY_WRAP_SECRET in the backend env so the server can unwrap the key',
    );
  } else {
    console.log(
      `  email settings seeded for ${normalizedEmail}: ${
        usingRealMailbox
          ? 'real env mailbox + app password'
          : 'random Gmail + app password'
      } (decrypt verified)`,
    );
  }
}

async function seedRegisteredOrg() {
  const org = await Organization.findOne({
    $or: [{ code: REGISTERED_ORG_CODE }, { organizationCode: REGISTERED_ORG_CODE }],
  });
  if (!org) throw new Error(`Organisation ${REGISTERED_ORG_CODE} not found (run seed_payroll_qa.js first)`);
  const orgId = String(org._id);
  console.log(`\nRegistered org ${REGISTERED_ORG_CODE} (${orgId})`);

  await Organization.updateOne(
    { _id: org._id },
    {
      $set: {
        'ndisRegistration.isRegistered': true,
        'ndisRegistration.status': 'registered',
        'ndisRegistration.registrationNumber': '93940595',
        abn: '53004085616',
        address: { street: '1 QA Lane', city: 'Sydney', state: 'NSW', postcode: '2000', country: 'Australia' },
        contactDetails: {
          phone: '0400000001',
          email: QA_ADMIN_EMAIL,
          website: 'https://qa.example.com',
          emailVerified: true,
        },
        updatedAt: new Date(),
      },
    },
  );

  const holidays = mongoose.connection.collection('holidaysList');
  for (const [date, name, day] of [
    ['25-12-2026', 'Christmas Day', 'Friday'],
    ['26-12-2026', 'Boxing Day', 'Saturday'],
  ]) {
    await holidays.updateOne(
      { Date: date, organizationId: orgId },
      { $set: { Holiday: name, Date: date, Day: day, organizationId: orgId, isCustom: true } },
      { upsert: true },
    );
  }
  console.log('  holidays: 25/26 Dec 2026');

  // QA admin login for API + device verification (Firebase user marked
  // verified at creation, as with the other QA seeds; the mailbox never
  // receives mail).
  const auth = firebaseConfig.getAdmin().auth();
  let fbUser = null;
  try {
    fbUser = await auth.getUserByEmail(QA_ADMIN_EMAIL);
  } catch {
    fbUser = await auth.createUser({
      email: QA_ADMIN_EMAIL,
      password: QA_ADMIN_PASSWORD,
      emailVerified: true,
    });
  }
  if (!fbUser.emailVerified) {
    await auth.updateUser(fbUser.uid, { emailVerified: true });
  }
  const qaAdmin = await User.findOneAndUpdate(
    { email: QA_ADMIN_EMAIL },
    {
      $set: {
        email: QA_ADMIN_EMAIL,
        firstName: 'Billing',
        lastName: 'Admin',
        role: 'admin',
        roles: ['admin'],
        organizationId: orgId,
        firebaseUid: fbUser.uid,
        isActive: true,
      },
    },
    { upsert: true, new: true },
  );
  // Org-scoped API middleware authorises through the UserOrganization
  // membership, not just the User.organizationId column.
  const UserOrganization = require('../models/UserOrganization');
  await UserOrganization.findOneAndUpdate(
    { userId: qaAdmin._id, organizationId: org._id },
    {
      $set: {
        userId: qaAdmin._id,
        organizationId: org._id,
        role: 'admin',
        permissions: ['read', 'write', 'delete', 'manage_users', 'manage_billing'],
        isActive: true,
        lastAccessedAt: new Date(),
      },
    },
    { upsert: true, new: true },
  );
  console.log(`  QA admin: ${QA_ADMIN_EMAIL}`);

  // Bank details + issuer profile so Enhanced/Auto invoice generation can
  // build valid invoices for the QA organisation.
  const bankDetailsCol = mongoose.connection.collection('bankDetails');
  for (const userEmail of [QA_ADMIN_EMAIL, FLOW_EMPLOYEE_EMAIL]) {
    await bankDetailsCol.updateOne(
      { userEmail, organizationId: orgId },
      {
        $set: {
          userEmail,
          organizationId: orgId,
          bankName: 'QA Bank',
          accountName: 'Onboard Care Co',
          bsb: '062000',
          accountNumber: '12345678',
          updatedAt: new Date(),
        },
      },
      { upsert: true },
    );
  }
  await mongoose.connection.collection('adminInvoiceProfiles').updateOne(
    { organizationId: orgId, isActive: true },
    {
      $set: {
        organizationId: orgId,
        businessName: org.name || 'Onboard Care Co',
        businessAddress: '1 QA Lane, Sydney NSW 2000',
        contactEmail: QA_ADMIN_EMAIL,
        contactPhone: '0400000001',
        taxIdentifiers: { abn: '53004085616' },
        bankDetails: {
          bankName: 'QA Bank',
          accountName: 'Onboard Care Co',
          bsb: '062000',
          accountNumber: '12345678',
        },
        isActive: true,
        updatedAt: new Date(),
      },
      $setOnInsert: { createdAt: new Date() },
    },
    { upsert: true },
  );
  await ensureOrgMailSettings({
    organizationId: orgId,
    userEmail: QA_ADMIN_EMAIL,
    businessName: org.name || 'Onboard Care Co',
    useRealMailbox: process.env.SEED_REAL_MAIL === '1',
  });

  // Fallback base rate so Enhanced/Auto invoice generation can price items
  // that have no client/org-specific custom price.
  const PricingSettings = require('../models/PricingSettings');
  await PricingSettings.findOneAndUpdate(
    { organizationId: orgId },
    {
      $set: {
        organizationId: orgId,
        fallbackBaseRate: 70,
        enablePriceValidation: true,
        isActive: true,
        updatedAt: new Date(),
      },
    },
    { upsert: true },
  );
  console.log('  pricing settings: fallbackBaseRate 70');

  // Drop any cached org details so the app sees the seeded contact details
  // (issuer email/phone are required when saving generated invoices).
  try {
    const organizationService = require('../services/organizationService');
    await organizationService.invalidateOrganizationCache(orgId);
  } catch (cacheErr) {
    console.warn('  org cache invalidation skipped:', cacheErr.message);
  }

  const bandSet = await findModifierBandSet();
  if (!bandSet) throw new Error('Catalogue has no complete modifier-category band set');
  const dayItem = bandSet.items['weekday daytime'];
  console.log(`  band set: ${bandSet.stem} (cat ${bandSet.category})`);

  const plan = {
    startDate: new Date('2026-01-01T00:00:00.000Z'),
    endDate: new Date('2027-06-30T00:00:00.000Z'),
    totalBudget: 60000,
  };

  // ---- non-SIL NDIA-managed client ----
  const ndiaClient = await ensureClient(orgId, {
    email: NDIA_CLIENT_EMAIL,
    first: 'Nia',
    last: 'Ndia',
    fundingType: 'ndia_managed',
    ndisNumber: '430123456',
    plan,
  });
  const ndiaAssignment = await ensureAssignment({
    orgId,
    employeeEmail: WORKER_EMAIL,
    client: ndiaClient,
    item: dayItem,
    slots: [
      { date: '2026-12-14', startTime: '09:00', endTime: '17:00', break: '00:30' },
      { date: '2026-12-15', startTime: '22:00', endTime: '06:00', break: 'No' },
      { date: '2026-12-19', startTime: '09:00', endTime: '13:00', break: 'No' },
      { date: '2026-12-20', startTime: '09:00', endTime: '12:00', break: 'No' },
      { date: '2026-12-24', startTime: '22:00', endTime: '06:00', break: 'No' },
    ],
  });
  await WorkedTime.deleteMany({ organizationId: orgId, clientEmail: NDIA_CLIENT_EMAIL });
  await WorkedTime.insertMany([
    shiftRecord({ orgId, employeeEmail: WORKER_EMAIL, client: ndiaClient, assignment: ndiaAssignment, item: dayItem, dateKey: '2026-12-14', startLocal: '2026-12-14T09:00:00', endLocal: '2026-12-14T17:00:00', breakMinutes: 30 }),
    shiftRecord({ orgId, employeeEmail: WORKER_EMAIL, client: ndiaClient, assignment: ndiaAssignment, item: dayItem, dateKey: '2026-12-15', startLocal: '2026-12-15T22:00:00', endLocal: '2026-12-16T06:00:00' }),
    shiftRecord({ orgId, employeeEmail: WORKER_EMAIL, client: ndiaClient, assignment: ndiaAssignment, item: dayItem, dateKey: '2026-12-18', startLocal: '2026-12-18T20:00:00', endLocal: '2026-12-19T00:00:00' }),
    shiftRecord({ orgId, employeeEmail: WORKER_EMAIL, client: ndiaClient, assignment: ndiaAssignment, item: dayItem, dateKey: '2026-12-19', startLocal: '2026-12-19T09:00:00', endLocal: '2026-12-19T13:00:00' }),
    shiftRecord({ orgId, employeeEmail: WORKER_EMAIL, client: ndiaClient, assignment: ndiaAssignment, item: dayItem, dateKey: '2026-12-20', startLocal: '2026-12-20T09:00:00', endLocal: '2026-12-20T12:00:00' }),
    shiftRecord({ orgId, employeeEmail: WORKER_EMAIL, client: ndiaClient, assignment: ndiaAssignment, item: dayItem, dateKey: '2026-12-24', startLocal: '2026-12-24T22:00:00', endLocal: '2026-12-25T06:00:00' }),
  ]);
  console.log('  non-SIL NDIA client: assignment + 6 worked times (day/evening/night/Sat/Sun/PH/break)');

  // ---- plan-managed client (excluded from claims) ----
  const planClient = await ensureClient(orgId, {
    email: PLAN_CLIENT_EMAIL,
    first: 'Pat',
    last: 'Plan',
    fundingType: 'plan_managed',
    ndisNumber: '430223456',
  });
  const planAssignment = await ensureAssignment({
    orgId,
    employeeEmail: WORKER_EMAIL,
    client: planClient,
    item: dayItem,
    slots: [{ date: '2026-12-14', startTime: '09:00', endTime: '12:00', break: 'No' }],
  });
  await WorkedTime.deleteMany({ organizationId: orgId, clientEmail: PLAN_CLIENT_EMAIL });
  await WorkedTime.insertMany([
    shiftRecord({ orgId, employeeEmail: WORKER_EMAIL, client: planClient, assignment: planAssignment, item: dayItem, dateKey: '2026-12-14', startLocal: '2026-12-14T09:00:00', endLocal: '2026-12-14T12:00:00' }),
  ]);
  console.log('  plan-managed client: assignment + 1 worked time');

  // ---- employee-invoice flow client (assigned to the seeded payroll employee) ----
  const flowClient = await ensureClient(orgId, {
    email: FLOW_CLIENT_EMAIL,
    first: 'Flo',
    last: 'Flow',
    fundingType: 'plan_managed',
    ndisNumber: '430553456',
  });
  const flowAssignment = await ensureAssignment({
    orgId,
    employeeEmail: FLOW_EMPLOYEE_EMAIL,
    client: flowClient,
    item: dayItem,
    slots: [
      { date: '2026-12-14', startTime: '09:00', endTime: '17:00', break: '00:30' },
      { date: '2026-12-19', startTime: '09:00', endTime: '13:00', break: 'No' },
    ],
  });
  await WorkedTime.deleteMany({ organizationId: orgId, clientEmail: FLOW_CLIENT_EMAIL });
  await WorkedTime.insertMany([
    shiftRecord({ orgId, employeeEmail: FLOW_EMPLOYEE_EMAIL, client: flowClient, assignment: flowAssignment, item: dayItem, dateKey: '2026-12-14', startLocal: '2026-12-14T09:00:00', endLocal: '2026-12-14T17:00:00', breakMinutes: 30 }),
    shiftRecord({ orgId, employeeEmail: FLOW_EMPLOYEE_EMAIL, client: flowClient, assignment: flowAssignment, item: dayItem, dateKey: '2026-12-19', startLocal: '2026-12-19T09:00:00', endLocal: '2026-12-19T13:00:00' }),
  ]);
  console.log('  invoice flow client: assignment + 2 worked times for ' + FLOW_EMPLOYEE_EMAIL);

  // ---- SIL client ----
  const silClient = await ensureClient(orgId, {
    email: SIL_CLIENT_EMAIL,
    first: 'Sia',
    last: 'Sil',
    fundingType: 'ndia_managed',
    ndisNumber: '430654321',
    plan,
  });

  let property = await SILProperty.findOne({ organizationId: orgId, name: 'Billing QA SIL House' });
  if (!property) {
    property = await SILProperty.create({
      organizationId: orgId,
      name: 'Billing QA SIL House',
      reference: 'BILL-QA-SIL',
      propertyType: 'house',
      silDesignCategory: 'robust',
      rooms: [
        { roomId: 'room-1', label: 'Room 1', accessibility: ['ensuite'] },
        { roomId: 'room-2', label: 'Room 2' },
      ],
      bedrooms: 2,
      maxOccupancy: 2,
      active: true,
    });
  }

  await SILOccupancy.deleteMany({ organizationId: orgId, propertyId: property._id, clientId: silClient._id });
  await SILOccupancy.create({
    organizationId: orgId,
    propertyId: property._id,
    roomId: 'room-1',
    clientId: silClient._id,
    startDate: new Date('2026-01-01T00:00:00.000Z'),
    status: 'active',
    fundingType: 'ndia_managed',
  });

  for (const def of [
    { name: 'Billing QA Day 1:1', ratio: { staff: 1, participants: 1 }, shiftType: 'day' },
    { name: 'Billing QA Active night 2:1', ratio: { staff: 2, participants: 1 }, shiftType: 'active_night' },
  ]) {
    await SILRatioRule.findOneAndUpdate(
      { organizationId: orgId, name: def.name },
      { $set: { organizationId: orgId, ...def, isActive: true } },
      { upsert: true },
    );
  }

  const silItems = await findSilSupportItems();
  if (silItems.length === 0) throw new Error('Catalogue has no SIL (cat 8) hourly support items');
  const pickSil = (index) => silItems[Math.min(index, silItems.length - 1)];
  const silSupportDefs = [
    { shiftType: 'day', hoursPerWeek: 10, days: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'], startTime: '09:00', endTime: '11:00' },
    { shiftType: 'evening', hoursPerWeek: 6, days: ['Mon', 'Tue', 'Wed'], startTime: '18:00', endTime: '20:00' },
    { shiftType: 'active_night', hoursPerWeek: 14, days: ['Fri', 'Sat'], startTime: '22:00', endTime: '05:00' },
    { shiftType: 'sleepover', hoursPerWeek: 16, days: ['Sun'], startTime: '22:00', endTime: '06:00' },
  ].map((def, index) => {
    const item = pickSil(index);
    const cap = capOf(item);
    const unitPrice = cap ? round2(Math.min(60 + index * 5, cap)) : 60 + index * 5;
    return {
      ...def,
      item,
      supportNumber: item.supportItemNumber,
      supportName: item.supportItemName,
      unitPrice,
      gstCode: 'P2',
    };
  });

  await SILRosterOfCare.deleteMany({ organizationId: orgId, clientId: silClient._id });
  await SILQuote.deleteMany({ organizationId: orgId, clientId: silClient._id });

  const quoteLines = silSupportDefs.map((def) => ({
    supportNumber: def.supportNumber,
    supportName: def.supportName,
    shiftType: def.shiftType,
    hoursPerWeek: def.hoursPerWeek,
    unitPrice: def.unitPrice,
    gstCode: def.gstCode,
    amount: round2(def.hoursPerWeek * def.unitPrice),
    days: def.days,
    startTime: def.startTime,
    endTime: def.endTime,
    priceValidation: { passed: true, capApplied: null, type: 'seeded', errors: [] },
  }));
  const quote = await SILQuote.create({
    organizationId: orgId,
    clientId: silClient._id,
    fundingType: 'ndia_managed',
    status: 'accepted',
    lines: quoteLines,
    totals: {
      weeklyHours: quoteLines.reduce((sum, line) => sum + line.hoursPerWeek, 0),
      weeklyAmount: quoteLines.reduce((sum, line) => sum + line.amount, 0),
      annualAmount: quoteLines.reduce((sum, line) => sum + line.amount, 0) * 52,
    },
    approvedBy: 'seed',
    approvedAt: new Date(),
  });
  const roc = await SILRosterOfCare.create({
    organizationId: orgId,
    clientId: silClient._id,
    propertyId: property._id,
    quoteId: quote._id,
    effectiveFrom: new Date('2026-12-01T00:00:00.000Z'),
    effectiveTo: null,
    supports: quoteLines.map((line) => ({
      supportNumber: line.supportNumber,
      supportName: line.supportName,
      shiftType: line.shiftType,
      hoursPerWeek: line.hoursPerWeek,
      unitPrice: line.unitPrice,
      gstCode: line.gstCode,
      amount: line.amount,
      days: line.days,
      startTime: line.startTime,
      endTime: line.endTime,
    })),
    reviewSchedule: { cadence: 'quarterly', nextReviewDate: new Date('2027-03-31T00:00:00.000Z') },
    status: 'active',
    history: [{ changedAt: new Date(), changedBy: 'seed', change: 'Created by seed_billing_payroll_qa.js' }],
  });
  console.log(`  SIL client: property + occupancy + ratio rules + quote + active RoC (${roc._id})`);

  // SIL shifts + worked times (Sat/Sun/PH/break) for verified-timesheet mode.
  await Shift.deleteMany({ organizationId: orgId, silRosterOfCareId: roc._id });
  await WorkedTime.deleteMany({ organizationId: orgId, clientEmail: SIL_CLIENT_EMAIL });
  const silShiftDefs = [
    { dateKey: '2026-12-19', startLocal: '2026-12-19T09:00:00', endLocal: '2026-12-19T15:00:00', breakMinutes: 30, shiftType: 'day' }, // Sat
    { dateKey: '2026-12-20', startLocal: '2026-12-20T09:00:00', endLocal: '2026-12-20T13:00:00', breakMinutes: 0, shiftType: 'day' }, // Sun
    { dateKey: '2026-12-25', startLocal: '2026-12-25T09:00:00', endLocal: '2026-12-25T13:00:00', breakMinutes: 0, shiftType: 'day' }, // PH
    { dateKey: '2026-12-16', startLocal: '2026-12-16T22:00:00', endLocal: '2026-12-17T05:00:00', breakMinutes: 30, shiftType: 'active_night' },
  ];
  const silDaySupport = silSupportDefs[0];
  for (const def of silShiftDefs) {
    const start = sydney(def.startLocal);
    const end = sydney(def.endLocal);
    const shiftDoc = await Shift.create({
      employeeEmail: SIL_WORKER_EMAIL,
      clientId: silClient._id,
      clientEmail: SIL_CLIENT_EMAIL,
      organizationId: orgId,
      startTime: start,
      endTime: end,
      status: 'completed',
      silRosterOfCareId: roc._id,
      shiftType: def.shiftType,
      breakDuration: def.breakMinutes,
      supportItems: [richItem(silDaySupport.item)],
      isActive: true,
      createdBy: 'seed',
    });
    await WorkedTime.create(
      shiftRecord({
        orgId,
        employeeEmail: SIL_WORKER_EMAIL,
        client: silClient,
        item: silDaySupport.item,
        dateKey: def.dateKey,
        startLocal: def.startLocal,
        endLocal: def.endLocal,
        breakMinutes: def.breakMinutes,
        silShiftId: shiftDoc._id,
        shiftType: def.shiftType,
      }),
    );
  }
  console.log('  SIL shifts + worked times: Sat/Sun/PH/break');
}

async function seedUnregisteredOrg() {
  let org = await Organization.findOne({
    $or: [{ code: UNREGISTERED_ORG_CODE }, { organizationCode: UNREGISTERED_ORG_CODE }],
  });
  if (!org) {
    org = await Organization.create({
      name: 'QA Unregistered Provider Services',
      tradingName: 'QA Provider Services',
      organizationCode: UNREGISTERED_ORG_CODE,
      code: UNREGISTERED_ORG_CODE,
      ndisRegistration: { isRegistered: false, status: 'unregistered' },
      isActive: true,
    });
  }
  const orgId = String(org._id);
  await Organization.updateOne(
    { _id: org._id },
    {
      $set: {
        'ndisRegistration.isRegistered': false,
        'ndisRegistration.status': 'unregistered',
        address: { street: '1 QA Lane', city: 'Sydney', state: 'NSW', postcode: '2000', country: 'Australia' },
        updatedAt: new Date(),
      },
    },
  );
  console.log(`\nUnregistered org ${UNREGISTERED_ORG_CODE} (${orgId})`);
  await ensureOrgMailSettings({
    organizationId: orgId,
    userEmail: 'qa.pm.owner@mailinator.com',
    businessName: 'QA Unregistered Provider Services',
  });

  const modifierSet = await findModifierBandSet();
  const blockedSet = await findBandSet('8');
  const silItems = await findSilSupportItems();
  if (!modifierSet || (!blockedSet && silItems.length === 0)) {
    throw new Error('Catalogue missing a modifier band set or SIL (cat 8) hourly items');
  }
  const modifierItem = modifierSet.items['weekday daytime'];
  const blockedItem = blockedSet
    ? blockedSet.items['weekday daytime']
    : silItems[0];
  const plan = {
    startDate: new Date('2027-01-01T00:00:00.000Z'),
    endDate: new Date('2027-06-30T00:00:00.000Z'),
    totalBudget: 40000,
  };

  const cases = [
    { email: UNREG_MODIFIER_EMAIL, first: 'Uma', last: 'Modifier', ndisNumber: '430333456', item: modifierItem },
    { email: UNREG_BLOCKED_EMAIL, first: 'Bella', last: 'Blocked', ndisNumber: '430443456', item: blockedItem },
  ];
  for (const def of cases) {
    const client = await ensureClient(orgId, {
      email: def.email,
      first: def.first,
      last: def.last,
      fundingType: 'ndia_managed',
      ndisNumber: def.ndisNumber,
      plan,
    });
    const assignment = await ensureAssignment({
      orgId,
      employeeEmail: WORKER_EMAIL,
      client,
      item: def.item,
      slots: [{ date: '2027-01-05', startTime: '09:00', endTime: '13:00', break: 'No' }],
    });
    await WorkedTime.deleteMany({ organizationId: orgId, clientEmail: def.email });
    await WorkedTime.insertMany([
      shiftRecord({
        orgId,
        employeeEmail: WORKER_EMAIL,
        client,
        assignment,
        item: def.item,
        dateKey: '2027-01-05',
        startLocal: '2027-01-05T09:00:00',
        endLocal: '2027-01-05T13:00:00',
      }),
    ]);
    console.log(`  ${def.email}: ${def.item.supportItemNumber} (cat ${def.item.supportCategoryNumberPACE}) on 2027-01-05`);
  }
}

async function main() {
  // Payroll seed first (own connection; idempotent).
  if (process.env.SKIP_PAYROLL_SEED !== '1') {
    console.log('Running payroll QA seed first…');
    execFileSync(process.execPath, [path.join(__dirname, 'seed_payroll_qa.js')], {
      stdio: 'inherit',
    });
  }

  const uri = process.env.MONGODB_URI;
  const dbName = process.env.DB_NAME || 'Invoice';
  if (!uri) throw new Error('MONGODB_URI missing');
  await mongoose.connect(uri, { dbName });

  await seedRegisteredOrg();
  await seedUnregisteredOrg();

  console.log('\nBilling + payroll QA seed complete.');
  console.log(`  period: ${PERIOD_FROM} .. ${PERIOD_TO}`);
  console.log(`  NDIA client: ${NDIA_CLIENT_EMAIL}`);
  console.log(`  plan-managed client: ${PLAN_CLIENT_EMAIL}`);
  console.log(`  SIL client: ${SIL_CLIENT_EMAIL}`);
  console.log(`  unregistered org cases: ${UNREG_MODIFIER_EMAIL}, ${UNREG_BLOCKED_EMAIL} (2027-01-05)`);

  const credPath = path.join(__dirname, '../../screenshots/qa-billing-credentials.txt');
  fs.writeFileSync(
    credPath,
    [
      'QA BILLING + PAYROLL ORG (registered)',
      `org code: ${REGISTERED_ORG_CODE}  ndisRegistration.isRegistered: true`,
      `admin: ${QA_ADMIN_EMAIL}  password: ${QA_ADMIN_PASSWORD}`,
      '',
      'UNREGISTERED ORG: see qa-unregistered-credentials.txt',
      '',
    ].join('\n'),
  );
  console.log('  credentials written to', credPath);
  await mongoose.disconnect();
}

main().catch(async (error) => {
  console.error('Billing/payroll QA seed failed:', error.stack || error.message);
  await mongoose.disconnect().catch(() => {});
  process.exit(1);
});

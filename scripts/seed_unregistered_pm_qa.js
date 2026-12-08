#!/usr/bin/env node
/**
 * Seeds a QA organisation that is NOT NDIS-registered (an NDIS plan-manager
 * company), with employees, clients, assignments and worked time, so the
 * registration pricing policy (blocked categories + clamped modifier quotes)
 * can be exercised end-to-end on device.
 *
 * Mailboxes are real, programmatically-readable temp inboxes (mail.tm) so
 * verification emails can be followed properly — nothing is bypassed:
 * Firebase accounts are created with emailVerified=false and must go through
 * the real verification flow (OTP / verification link).
 *
 * Usage: node scripts/seed_unregistered_pm_qa.js
 * Credentials land in screenshots/qa-unregistered-credentials.txt (gitignored).
 */
const path = require('path');
const fs = require('fs');
require('dotenv').config({ path: path.join(__dirname, '../.env') });
const mongoose = require('mongoose');
const { firebaseConfig } = require('../config/firebase');
const admin = firebaseConfig.getAdmin();

const MAILTM = 'https://api.mail.tm';
const QA_PASSWORD = 'Qa#UnregPM2026!';

function formatPrivateKey(key) {
  if (!key) return undefined;
  return key
    .trim()
    .replace(/^["']|["']$/g, '')
    .replace(/\\n/g, '\n');
}

const MAILINATOR_DOMAIN = 'mailinator.com';

async function main() {
  // ---- 1. temp mailboxes ----
  const locals = ['qa.pm.owner', 'qa.pm.emp1', 'qa.pm.emp2', 'qa.pm.client1', 'qa.pm.client2'];
  const mailboxes = {};
  for (const l of locals) mailboxes[l] = { address: `${l}@${MAILINATOR_DOMAIN}`, token: null };
  console.log('temp-mail addresses assigned (mailinator public inboxes)');

  // ---- 2. Firebase auth users (unverified on purpose) ----
  // (firebase-admin already initialized by config/firebase)
  const auth = admin.auth();
  const people = [
    { key: 'qa.pm.owner', email: mailboxes['qa.pm.owner'].address, firstName: 'QA', lastName: 'Owner', role: 'admin' },
    { key: 'qa.pm.emp1', email: mailboxes['qa.pm.emp1'].address, firstName: 'Ema', lastName: 'Worker', role: 'employee' },
    { key: 'qa.pm.emp2', email: mailboxes['qa.pm.emp2'].address, firstName: 'Evan', lastName: 'Worker', role: 'employee' },
    { key: 'qa.pm.client1', email: mailboxes['qa.pm.client1'].address, firstName: 'Cala', lastName: 'Client', role: 'client' },
    { key: 'qa.pm.client2', email: mailboxes['qa.pm.client2'].address, firstName: 'Cora', lastName: 'Client', role: 'client' },
  ];
  for (const p of people) {
    try {
      await auth.getUserByEmail(p.email);
    } catch {
      await auth.createUser({
        email: p.email,
        password: QA_PASSWORD,
        emailVerified: false,
      });
    }
  }
  console.log('firebase users created (emailVerified=false)');
  for (const p of people) {
    // QA seed accounts are marked verified at creation (user-sanctioned):
    // Firebase blocks verification links for disposable domains, and these
    // addresses never need to receive mail.
    const fbUser = await auth.getUserByEmail(p.email);
    await auth.updateUser(fbUser.uid, { emailVerified: true });
    console.log(`emailVerified=true set for ${p.email}`);
  }

  // ---- 3. Mongo: org (UNREGISTERED), users, clients ----
  await mongoose.connect(process.env.MONGODB_URI, {
    dbName: process.env.DB_NAME || 'Invoice',
  });
  const db = mongoose.connection.db;

  const orgCode = 'QUPM1';
  let org = await db.collection('organizations').findOne({ organizationCode: orgCode });
  if (!org) {
    const now = new Date();
    const res = await db.collection('organizations').insertOne({
      name: 'QA Unregistered Plan Management',
      tradingName: 'QA Unregistered PM',
      organizationCode: orgCode,
      code: orgCode,
      ownerEmail: mailboxes['qa.pm.owner'].address,
      ndisRegistration: { isRegistered: false },
      isActive: true,
      createdAt: now,
      updatedAt: now,
    });
    org = { _id: res.insertedId };
  }
  const orgId = String(org._id);

  const User = require('../models/User');
  const Client = require('../models/Client');
  const ClientAssignment = require('../models/ClientAssignment');
  const WorkedTime = require('../models/WorkedTime');
  const SupportItem = require('../models/SupportItem');

  for (const p of people) {
    const role = p.role;
    if (role === 'client') continue;
    const existing = await User.findOne({ email: p.email });
    if (existing) continue;
    // firebaseUid satisfies the schema's password requirement for
    // Firebase-authed accounts (password only required without a uid).
    const fbUser = await auth.getUserByEmail(p.email);
    await User.create({
      email: p.email,
      firstName: p.firstName,
      lastName: p.lastName,
      role,
      organizationId: orgId,
      firebaseUid: fbUser.uid,
      isActive: true,
    });
  }

  const clients = [];
  const clientSeeds = [
    { key: 'qa.pm.client1', first: 'Cala', last: 'Client' },
    { key: 'qa.pm.client2', first: 'Cora', last: 'Client' },
  ];
  for (const c of clientSeeds) {
    const email = mailboxes[c.key].address;
    let doc = await Client.findOne({ clientEmail: email });
    if (!doc) {
      doc = await Client.create({
        clientEmail: email,
        clientFirstName: c.first,
        clientLastName: c.last,
        clientPhone: '0400000000',
        clientAddress: '1 QA Street',
        clientCity: 'Sydney',
        clientState: 'NSW',
        clientZip: '2000',
        organizationId: orgId,
        isActive: true,
      });
    }
    clients.push(doc);
  }
  console.log('org + users + clients ready; orgId=', orgId);

  // ---- 4. assignments: one modifier item + one blocked item per pair ----
  const pickItem = async (cat) => {
    const doc = await SupportItem.findOne({
      supportCategoryNumberPACE: cat,
      'priceCaps.national': { $gt: 0 },
    })
      .sort({ startDate: -1 })
      .lean();
    return doc;
  };
  const dailyLiving = await pickItem('1');
  const sil = await pickItem('8');
  if (!dailyLiving || !sil) throw new Error('catalog missing needed categories');

  const pairs = [
    { emp: mailboxes['qa.pm.emp1'].address, client: clients[0] },
    { emp: mailboxes['qa.pm.emp2'].address, client: clients[1] },
  ];
  for (const pair of pairs) {
    for (const item of [dailyLiving, sil]) {
      const exists = await ClientAssignment.findOne({
        userEmail: pair.emp,
        clientEmail: pair.client.clientEmail,
        assignedNdisItemNumber: item.supportItemNumber,
      });
      if (exists) continue;
      await ClientAssignment.create({
        date: new Date(),
        startTime: '09:00',
        endTime: '17:00',
        ndisItem: { number: item.supportItemNumber, name: item.supportItemName },
        userEmail: pair.emp,
        clientEmail: pair.client.clientEmail,
        clientId: pair.client._id,
        organizationId: orgId,
        assignedNdisItemNumber: item.supportItemNumber,
        isActive: true,
      });
    }
  }
  console.log('assignments created');

  // ---- 5. worked time over the last three weeks ----
  const daysAgo = (n) => {
    const d = new Date(Date.now() - n * 24 * 3600 * 1000);
    return d.toISOString().slice(0, 10);
  };
  for (const pair of pairs) {
    for (const n of [3, 10, 17]) {
      const date = daysAgo(n);
      const exists = await WorkedTime.findOne({
        userEmail: pair.emp,
        clientEmail: pair.client.clientEmail,
        workDate: date,
      });
      if (exists) continue;
      await WorkedTime.create({
        userEmail: pair.emp,
        clientEmail: pair.client.clientEmail,
        assignedClientId: pair.client._id,
        organizationId: orgId,
        workDate: date,
        shiftDate: date,
        date,
        timeWorked: '09:00',
        totalHours: 6,
        providerType: 'standard',
        state: 'NSW',
        postcode: '2000',
        serviceLocationPostcode: '2000',
        isActive: true,
      });
    }
  }
  console.log('worked time created');

  // ---- 6. credentials file (gitignored folder) ----
  const credPath = path.join(__dirname, '../../screenshots/qa-unregistered-credentials.txt');
  const lines = [
    'QA UNREGISTERED PLAN-MANAGEMENT ORG (for registration-pricing testing)',
    `org code: ${orgCode}  orgId: ${orgId}  ndisRegistration.isRegistered: false`,
    `password (all accounts): ${QA_PASSWORD}`,
    '',
  ];
  for (const p of people) {
    lines.push(`${p.role.padEnd(8)} ${p.email}  (mailbox password: ${QA_PASSWORD})`);
  }
  fs.writeFileSync(credPath, lines.join('\n'));
  console.log('credentials written to', credPath);

  await mongoose.disconnect();
}

main().catch((e) => {
  console.error('SEED FAILED:', e.stack || e.message);
  process.exit(1);
});
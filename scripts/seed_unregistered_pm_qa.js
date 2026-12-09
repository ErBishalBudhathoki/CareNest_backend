#!/usr/bin/env node
/**
 * Seeds a QA organisation that is NOT NDIS-registered (an NDIS plan-manager
 * company), with employees, clients, assignments and worked time, so the
 * registration pricing policy (blocked categories + clamped modifier quotes)
 * can be exercised end-to-end on device.
 *
 * Mailboxes use mailinator.com addresses. Firebase blocks verification
 * links for disposable domains, so (user-sanctioned) the seed marks the
 * QA accounts emailVerified=true at creation — these addresses never
 * receive mail.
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
      name: 'QA Unregistered Provider Services',
      tradingName: 'QA Provider Services',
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
  // Role-correct naming: the org is the provider/tenant; the client's
  // plan-management business is a separate Business under it (see below).
  await db.collection('organizations').updateOne({ _id: org._id }, {
    $set: {
      name: 'QA Unregistered Provider Services',
      tradingName: 'QA Provider Services',
    },
  });
  const orgId = String(org._id);

  const User = require('../models/User');
  const Client = require('../models/Client');
  const ClientAssignment = require('../models/ClientAssignment');
  const WorkedTime = require('../models/WorkedTime');
  const SupportItem = require('../models/SupportItem');
  const Business = require('../models/Business');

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

  // The client's plan-management business is a Business UNDER the org
  // (Admin Dashboard → Get Started → Add Business shape), never the org
  // itself; clients link to it by name.
  const pmBusiness = await Business.findOneAndUpdate(
    { organizationId: orgId, businessName: 'QA Plan Management Co' },
    {
      $set: {
        businessName: 'QA Plan Management Co',
        businessEmail: 'qa.pm.office@mailinator.com',
        businessPhone: '0400000002',
        businessCity: 'Sydney',
        businessState: 'NSW',
        organizationId: orgId,
        createdBy: mailboxes['qa.pm.owner'].address,
        isActive: true,
      },
    },
    { upsert: true, new: true }
  );
  for (const doc of clients) {
    if (doc.businessName !== pmBusiness.businessName) {
      doc.businessName = pmBusiness.businessName;
      await doc.save();
    }
  }
  console.log('plan-management business linked to clients:', pmBusiness.businessName);
  console.log('org + users + clients ready; orgId=', orgId);

  // ---- 4. assignments with a real schedule array (matches app matching) ----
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

  // cleanup: replace the flat-schema assignments/worked time from earlier runs
  await ClientAssignment.deleteMany({ organizationId: orgId });
  await WorkedTime.deleteMany({ organizationId: orgId });

  const daysAgo = (n) => {
    const d = new Date(Date.now() - n * 24 * 3600 * 1000);
    return d.toISOString().slice(0, 10);
  };
  // Shift dates deliberately AFTER the 2027-01-01 policy effective date so
  // the unregistered-provider rules (blocked categories + modifier clamps)
  // apply to this QA org while the policy is still future-dated.
  const SLOTS = [
    { date: '2027-01-05', startTime: '9:00 AM', endTime: '5:00 PM' },
    { date: '2027-01-12', startTime: '9:00 AM', endTime: '5:00 PM' },
    { date: '2027-01-19', startTime: '9:00 AM', endTime: '5:00 PM' },
  ];

  const pairs = [
    // one assignment per pair: the server's extractLineItemsFromAssignment
    // bills every worked time against the single assignment found for the
    // employee-client pair, so clamped and blocked cases need separate pairs
    { emp: mailboxes['qa.pm.emp1'].address, client: clients[0], items: [dailyLiving] },
    { emp: mailboxes['qa.pm.emp2'].address, client: clients[1], items: [sil] },
  ];
  for (const pair of pairs) {
    for (const item of pair.items) {
      await ClientAssignment.create({
        schedule: SLOTS.map((slot) => ({
          date: slot.date,
          startTime: slot.startTime,
          endTime: slot.endTime,
          break: 'No',
          highIntensity: false,
          ndisItem: richItem(item),
        })),
        userEmail: pair.emp,
        clientEmail: pair.client.clientEmail,
        clientId: pair.client._id,
        organizationId: orgId,
        assignedNdisItemNumber: item.supportItemNumber,
        isActive: true,
      });
    }
  }
  console.log('assignments created (schedule-shaped)');

  // ---- 5. worked time matched to schedule entries via shiftKey ----
  for (const pair of pairs) {
    const assignments = await ClientAssignment.find({
      userEmail: pair.emp,
      clientEmail: pair.client.clientEmail,
      organizationId: orgId,
    });
    for (const assignment of assignments) {
      for (let idx = 0; idx < assignment.schedule.length; idx += 1) {
        const slot = assignment.schedule[idx];
        const date = slot.date;
        await WorkedTime.create({
          userEmail: pair.emp,
          clientEmail: pair.client.clientEmail,
          assignedClientId: assignment._id,
          organizationId: orgId,
          workDate: date,
          shiftDate: date,
          date,
          shiftStartTime: slot.startTime,
          shiftEndTime: slot.endTime,
          shiftBreak: 'No',
          shiftIndex: idx,
          shiftKey: `${date}_${slot.startTime}`,
          ndisItem: assignment.schedule[idx].ndisItem,
          timeWorked: '08:00:00',
          totalHours: 8,
          providerType: 'standard',
          state: 'NSW',
          postcode: '2000',
          serviceLocationPostcode: '2000',
          isActive: true,
        });
      }
    }
  }
  console.log('worked time created (shiftKey-matched)');

  // ---- 5b. pricing settings: generation prices items off the org fallback
  // base rate (catalog caps are validation metadata only), so without this
  // every line item comes back promptRequired and is withheld.
  const PricingSettings = require('../models/PricingSettings');
  await PricingSettings.findOneAndUpdate(
    { organizationId: orgId },
    {
      $set: {
        organizationId: orgId,
        // Above the unregistered threshold for the seeded cat-1 item
        // (cap 79.60 x 0.94 = 74.82) so the clamp visibly bites.
        fallbackBaseRate: 80,
        enablePriceValidation: true,
        isActive: true,
        updatedAt: new Date(),
      },
    },
    { upsert: true }
  );
  console.log('pricing settings seeded (fallbackBaseRate 80)');

  // ---- 5c. employee pay rates: employee invoicing refuses to run without
  // a base rate (invoice_data_processor throws when baseRate <= 0).
  for (const email of [
    mailboxes['qa.pm.owner'].address,
    mailboxes['qa.pm.emp1'].address,
    mailboxes['qa.pm.emp2'].address,
  ]) {
    await db.collection('users').updateOne(
      { email },
      {
        $set: {
          payRate: 35,
          rates: {
            baseRate: 35,
            saturdayRate: 49,
            sundayRate: 63,
            publicHolidayRate: 77,
            overtimeRate: 49,
            overtimeRate2: 63,
            nightShiftRate: 39.2,
            eveningShiftRate: 38.5,
          },
          payType: 'Hourly',
          updatedAt: new Date(),
        },
      }
    );
  }
  console.log('pay rates seeded (base 35)');

  // ---- 5d. org issuer profile: invoice save validates issuer
  // businessName/address/contactEmail/contactPhone, built by the app from
  // org name + address + contactDetails.
  await db.collection('organizations').updateOne(
    { _id: new mongoose.Types.ObjectId(orgId) },
    {
      $set: {
        address: {
          street: '1 QA Lane',
          city: 'Sydney',
          state: 'NSW',
          postcode: '2000',
          country: 'Australia',
        },
        contactDetails: {
          phone: '0400000001',
          email: 'qa.pm.owner@mailinator.com',
          website: 'https://qa.example.com',
          emailVerified: true,
        },
        updatedAt: new Date(),
      },
    }
  );
  console.log('org issuer profile seeded');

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
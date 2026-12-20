#!/usr/bin/env node
/* eslint-disable no-console */
/**
 * QA seed for the employee / client / family-member app walkthroughs.
 *
 * Idempotent. Ensures one login per non-admin role in the QA organisation
 * (VPMU72 "Onboard Care Co") so the employee, client and family dashboards can
 * be driven on a device:
 *   - employee  billing.worker@mailinator.com   (already seeded)
 *   - client    billing.ndia.client@mailinator.com  (Nia Ndia)
 *   - family    billing.family@mailinator.com       (Fiona Family, linked to Nia Ndia)
 *
 * Sets Firebase Auth passwords for all three and creates the matching User /
 * FamilyMember records. Prints emails only, never passwords.
 *
 * Usage: node scripts/seed_user_flow_qa.js
 */
const path = require('path');
const mongoose = require('mongoose');
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });
const { firebaseConfig } = require('../config/firebase');
const User = require('../models/User');
const Client = require('../models/Client');
const FamilyMember = require('../models/FamilyMember');
const Organization = require('../models/Organization');
const UserOrganization = require('../models/UserOrganization');

const ORG_CODE = 'VPMU72';
const QA_ADMIN_EMAIL = 'billing.qa.admin@mailinator.com';
const EMPLOYEE_EMAIL = 'billing.worker@mailinator.com';
const CLIENT_EMAIL = 'billing.ndia.client@mailinator.com';
const FAMILY_EMAIL = 'billing.family@mailinator.com';
const EMPLOYEE_PASSWORD = 'Qa#Worker2026!';
const CLIENT_PASSWORD = 'Qa#Client2026!';
const FAMILY_PASSWORD = 'Qa#Family2026!';

async function ensureFirebaseUser(auth, email, displayName, password) {
  let fbUser;
  try {
    fbUser = await auth.getUserByEmail(email);
  } catch (_) {
    fbUser = null;
  }
  if (fbUser) {
    await auth.updateUser(fbUser.uid, {
      password,
      displayName,
      emailVerified: true,
    });
  } else {
    fbUser = await auth.createUser({
      email,
      password,
      displayName,
      emailVerified: true,
    });
  }
  return fbUser;
}

async function main() {
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error('MONGODB_URI missing');
  await mongoose.connect(uri, { dbName: process.env.DB_NAME || 'Invoice' });
  const auth = firebaseConfig.getAdmin().auth();

  const org = await Organization.findOne({
    $or: [{ code: ORG_CODE }, { organizationCode: ORG_CODE }],
  });
  if (!org) throw new Error(`Organisation ${ORG_CODE} not found`);
  const orgId = String(org._id);

  const client = await Client.findOne({
    organizationId: orgId,
    clientEmail: CLIENT_EMAIL,
  });
  if (!client) throw new Error(`Client ${CLIENT_EMAIL} not found`);

  // --- Employee ---
  {
    const email = EMPLOYEE_EMAIL.toLowerCase();
    const fb = await ensureFirebaseUser(auth, email, 'Billing Worker', EMPLOYEE_PASSWORD);
    const existing = await User.findOne({ email });
    if (existing) {
      await User.updateOne(
        { _id: existing._id },
        {
          $set: {
            role: 'employee',
            roles: ['employee'],
            organizationId: orgId,
            isActive: true,
            firebaseUid: fb.uid,
            emailVerified: true,
            updatedAt: new Date(),
          },
        }
      );
    } else {
      await User.create({
        email,
        firstName: 'Billing',
        lastName: 'Worker',
        role: 'employee',
        roles: ['employee'],
        organizationId: orgId,
        isActive: true,
        firebaseUid: fb.uid,
        emailVerified: true,
        firebaseSyncedAt: new Date(),
      });
    }
    console.log(`employee ready: ${email}`);
  }

  // --- Client ---
  {
    const email = CLIENT_EMAIL.toLowerCase();
    const name = `${client.clientFirstName || 'Nia'} ${client.clientLastName || 'Ndia'}`.trim();
    const fb = await ensureFirebaseUser(auth, email, name, CLIENT_PASSWORD);
    const existing = await User.findOne({ email });
    const update = {
      email,
      firstName: client.clientFirstName || 'Nia',
      lastName: client.clientLastName || 'Ndia',
      role: 'client',
      roles: ['client'],
      clientId: client._id,
      organizationId: orgId,
      isActive: true,
      firebaseUid: fb.uid,
      emailVerified: true,
      firebaseSyncedAt: new Date(),
      updatedAt: new Date(),
    };
    if (existing) {
      await User.updateOne({ _id: existing._id }, { $set: update });
    } else {
      await User.create(update);
    }
    console.log(`client ready: ${email} (${name})`);
  }

  // --- Family member (linked to the client above) ---
  {
    const email = FAMILY_EMAIL.toLowerCase();
    const fb = await ensureFirebaseUser(auth, email, 'Fiona Family', FAMILY_PASSWORD);
    let user = await User.findOne({ email });
    const userFields = {
      email,
      firstName: 'Fiona',
      lastName: 'Family',
      role: 'family',
      roles: ['family'],
      clientId: client._id,
      organizationId: orgId,
      isActive: true,
      firebaseUid: fb.uid,
      emailVerified: true,
      firebaseSyncedAt: new Date(),
      updatedAt: new Date(),
    };
    if (user) {
      await User.updateOne({ _id: user._id }, { $set: userFields });
      user = await User.findById(user._id);
    } else {
      user = await User.create(userFields);
    }

    const now = new Date();
    const memberFields = {
      organizationId: orgId,
      userId: user._id,
      email,
      firstName: 'Fiona',
      lastName: 'Family',
      relationship: 'Daughter',
      role: 'family',
      permissions: {
        viewAppointments: true,
        viewDocuments: true,
        viewInvoices: true,
        editProfile: false,
        approveServices: false,
        manageFamily: false,
        viewMessages: true,
        sendMessages: true,
        viewLocation: true,
        viewServiceHistory: true,
        receiveNotifications: true,
      },
      status: 'active',
      activationPending: false,
      invitedAt: now,
      joinedAt: now,
      activatedAt: now,
      invitedBy: {
        userId: null,
        email: QA_ADMIN_EMAIL,
        name: 'Billing Admin',
        roles: ['admin'],
      },
      updatedBy: QA_ADMIN_EMAIL,
      updatedByUserId: null,
    };
    const existing = await FamilyMember.findOne({ clientId: client._id, email });
    if (existing) {
      await FamilyMember.updateOne(
        { _id: existing._id },
        { $set: memberFields }
      );
    } else {
      await FamilyMember.create({ ...memberFields, clientId: client._id });
    }
    console.log(`family ready: ${email} -> client ${client._id}`);
  }

  // Organization membership for the client + family accounts so the app's
  // org-scoped background calls (requests, active timers, ...) pass the
  // organization-context middleware. Role resolution in the app still prefers
  // the family/client role tags on the User document.
  for (const email of [CLIENT_EMAIL, FAMILY_EMAIL]) {
    const user = await User.findOne({ email: email.toLowerCase() });
    if (!user) continue;
    await UserOrganization.updateOne(
      { userId: user._id, organizationId: org._id },
      {
        $set: { role: 'employee', permissions: ['read', 'write'], isActive: true },
        $setOnInsert: { joinedAt: new Date() },
      },
      { upsert: true }
    );
    console.log(`org membership ready: ${email}`);
  }

  await mongoose.disconnect();
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});

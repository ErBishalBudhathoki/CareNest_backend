/* eslint-disable no-console */
/**
 * Firebase side of the clause-library QA seed.
 *
 * The mobile app authenticates with Firebase Auth and then calls
 * /api/firebase-auth/sync, which links the Firebase UID to the existing MongoDB
 * user by email. This script creates/updates the Firebase users for the QA
 * admin and the two QA clients, marks their email verified, and writes the
 * firebaseUid back onto the Mongo profiles.
 *
 * Run after `seed_clause_library_qa.js` (which creates the Mongo org/users).
 */

const path = require('path');
const mongoose = require('mongoose');
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });

const connectMongoose = require('../config/mongoose');
const { admin } = require('../firebase-admin-config');

const ADMIN_PASSWORD = process.env.QA_ADMIN_PASSWORD || '';
const CLIENT_PASSWORD = process.env.QA_CLIENT_PASSWORD || '';

const ADMIN = {
  email: 'qa.clause.admin@mailinator.com',
  password: ADMIN_PASSWORD,
  displayName: 'Quinn Admin',
};

const CLIENTS = [
  {
    email: 'qa.clause.client1@mailinator.com',
    password: CLIENT_PASSWORD,
    displayName: 'Ada Lovelace',
  },
  {
    email: 'qa.clause.client2@mailinator.com',
    password: CLIENT_PASSWORD,
    displayName: 'Grace Hopper',
  },
];

async function ensureFirebaseUser({ email, password, displayName }) {
  let record;
  try {
    record = await admin.auth().getUserByEmail(email);
    await admin.auth().updateUser(record.uid, {
      password,
      emailVerified: true,
      displayName,
      disabled: false,
    });
    console.log('firebase: updated', email, record.uid);
  } catch (error) {
    if (error.code !== 'auth/user-not-found') throw error;
    record = await admin.auth().createUser({
      email,
      password,
      emailVerified: true,
      displayName,
      disabled: false,
    });
    console.log('firebase: created', email, record.uid);
  }
  return record;
}

async function linkMongoUser(email, uid) {
  const users = mongoose.connection.collection('users');
  const result = await users.updateOne(
    { email: email.toLowerCase() },
    {
      $set: {
        firebaseUid: uid,
        emailVerified: true,
        isEmailVerified: true,
        firebaseSyncedAt: new Date(),
        updatedAt: new Date(),
      },
    },
  );
  console.log('mongo link:', email, 'matched', result.matchedCount);
}


if (!ADMIN_PASSWORD || !CLIENT_PASSWORD) {
  console.error('Set QA_ADMIN_PASSWORD and QA_CLIENT_PASSWORD env vars.');
  process.exit(1);
}

async function main() {
  await connectMongoose();
  const adminUser = await ensureFirebaseUser(ADMIN);
  await linkMongoUser(ADMIN.email, adminUser.uid);
  for (const spec of CLIENTS) {
    const record = await ensureFirebaseUser(spec);
    await linkMongoUser(spec.email, record.uid);
  }
  console.log('\nFirebase QA accounts ready.');
  console.log('  admin:', ADMIN.email);
  console.log('  clients:', CLIENTS.map((c) => c.email).join(', '));
  await mongoose.connection.close();
  process.exit(0);
}

main().catch(async (error) => {
  console.error('Firebase QA seed failed:', error.code || '', error.message);
  await mongoose.connection.close().catch(() => {});
  process.exit(1);
});

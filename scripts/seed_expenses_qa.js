#!/usr/bin/env node
/* eslint-disable no-console */
/**
 * QA seed for the redesigned Expense Management dashboard.
 *
 * Idempotent: removes previously seeded QA expenses/templates (notes/description
 * marker "QA expense seed") and re-creates a realistic spread across the last
 * 5 months for organisation VPMU72 (Onboard Care Co):
 *   - categories: Travel, Supplies, Professional Services, Client Support,
 *     Administration, Other
 *   - statuses: approved / pending / rejected
 *   - submitters: QA admin, Billing Worker, Roi Raker
 *   - clients: Nia Ndia, Sia Sil (NDIS allocation)
 *   - receipts on most, missing on a few
 *   - two active recurring templates (monthly rent, weekly coffee supplies)
 *
 * Usage: node scripts/seed_expenses_qa.js
 */
const path = require('path');
const mongoose = require('mongoose');
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });
const Expense = require('../models/Expense');
const RecurringExpense = require('../models/RecurringExpense');
const Organization = require('../models/Organization');
const Client = require('../models/Client');

const ORG_CODE = 'VPMU72';
const MARKER = 'QA expense seed';
const ADMIN = 'billing.qa.admin@mailinator.com';
const WORKER = 'billing.worker@mailinator.com';
const ROI = 'roiraket@guerrillamailblock.com';

function monthsAgo(n, day) {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - n, day, 10, 0, 0));
}

async function main() {
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error('MONGODB_URI missing');
  await mongoose.connect(uri, { dbName: process.env.DB_NAME || 'Invoice' });

  const org = await Organization.findOne({
    $or: [{ code: ORG_CODE }, { organizationCode: ORG_CODE }],
  });
  if (!org) throw new Error(`Organisation ${ORG_CODE} not found`);
  const orgId = String(org._id);

  const ndia = await Client.findOne({ organizationId: orgId, clientEmail: 'billing.ndia.client@mailinator.com' }).lean();
  const sil = await Client.findOne({ organizationId: orgId, clientEmail: 'billing.sil.client@mailinator.com' }).lean();

  // Clean previous seed rows.
  await Expense.deleteMany({ organizationId: orgId, notes: MARKER });
  await RecurringExpense.deleteMany({ organizationId: orgId, updatedBy: MARKER });

  const receipts = ['https://example.invalid/receipts/qa-receipt-1.png'];
  const rows = [
    // month offset, day, description, category, subcategory, amount, status, submitter, client, hasReceipt, recurring
    [0, 2, 'Taxi to participant home visit', 'Travel', 'Transportation', 38.5, 'approved', WORKER, ndia, true, false],
    [0, 5, 'Gloves and sanitiser restock', 'Supplies', 'Medical Supplies', 126.4, 'approved', WORKER, sil, true, false],
    [0, 8, 'Parking at day program', 'Travel', 'Parking', 14.0, 'pending', ROI, ndia, false, false],
    [0, 10, 'Online infection control course', 'Professional Services', 'Training', 89.0, 'approved', ADMIN, null, true, false],
    [0, 12, 'Café meeting with family', 'Travel', 'Meals', 22.8, 'rejected', ROI, null, true, false],
    [0, 14, 'Office internet bill', 'Administration', 'Utilities', 79.0, 'approved', ADMIN, null, true, false],
    [0, 16, 'Mobility aid replacement strap', 'Client Support', 'Equipment', 64.2, 'pending', WORKER, ndia, true, false],
    [1, 3, 'Fuel for community access trips', 'Travel', 'Transportation', 72.3, 'approved', WORKER, ndia, true, false],
    [1, 9, 'Printer paper and toner', 'Supplies', 'Office Supplies', 148.0, 'approved', ADMIN, null, true, false],
    [1, 15, 'Behaviour support plan review', 'Professional Services', 'Consulting', 240.0, 'approved', ADMIN, sil, true, false],
    [1, 21, 'Tolls on M4 shift run', 'Travel', 'Tolls', 19.6, 'pending', ROI, ndia, false, false],
    [2, 4, 'Sensory toys for SIL house', 'Client Support', 'Direct Support', 132.5, 'approved', WORKER, sil, true, false],
    [2, 11, 'Mobile phone plan (work)', 'Administration', 'Communications', 45.0, 'approved', WORKER, null, true, false],
    [2, 18, 'Team lunch — planning day', 'Travel', 'Meals', 96.0, 'rejected', ADMIN, null, true, false],
    [3, 6, 'First aid kit refill', 'Supplies', 'Medical Supplies', 58.9, 'approved', WORKER, sil, true, false],
    [3, 13, 'Accounting software subscription', 'Professional Services', 'IT Services', 55.0, 'approved', ADMIN, null, true, false],
    [4, 7, 'Weekend taxi — respite pickup', 'Travel', 'Transportation', 41.2, 'approved', WORKER, ndia, true, false],
    [4, 19, 'Home office stationery', 'Supplies', 'Office Supplies', 33.75, 'approved', ADMIN, null, false, false],
  ];

  const docs = rows.map(([m, d, description, category, subcategory, amount, status, submitter, client, hasReceipt, recurring]) => {
    const date = monthsAgo(m, d);
    const approved = status === 'approved';
    const rejected = status === 'rejected';
    return {
      organizationId: orgId,
      clientId: client ? String(client._id) : null,
      expenseDate: date,
      amount,
      description,
      category,
      subcategory,
      isReimbursable: true,
      requiresApproval: status !== 'approved' || true,
      approvalStatus: status,
      submittedBy: submitter,
      submittedAt: date,
      approvedBy: approved ? ADMIN : null,
      approvedAt: approved ? new Date(date.getTime() + 2 * 24 * 3600 * 1000) : null,
      rejectedBy: rejected ? ADMIN : null,
      rejectedAt: rejected ? new Date(date.getTime() + 2 * 24 * 3600 * 1000) : null,
      approvalNotes: rejected ? 'Not a business expense — please resubmit with justification' : null,
      createdBy: submitter,
      updatedBy: submitter,
      isActive: true,
      status: approved ? 'approved' : rejected ? 'rejected' : 'submitted',
      version: 1,
      notes: MARKER,
      receiptUrl: hasReceipt ? receipts[0] : null,
      receiptFiles: hasReceipt ? receipts : null,
      receiptPhotos: hasReceipt ? receipts : null,
      isRecurring: false,
      auditTrail: [{ action: 'created', performedBy: submitter, timestamp: date, changes: 'QA seed', reason: MARKER }],
    };
  });
  await Expense.insertMany(docs);

  // Recurring templates (next run in the future so nothing processes by accident).
  const nextMonth = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() + 1, 1, 0, 0, 0));
  const nextWeek = new Date(Date.now() + 7 * 24 * 3600 * 1000);
  await RecurringExpense.insertMany([
    {
      organizationId: orgId,
      description: 'Office rent',
      amount: 1800,
      category: 'Administration',
      subcategory: 'Rent',
      frequency: 'monthly',
      startDate: monthsAgo(6, 1),
      nextRunDate: nextMonth,
      lastRunDate: monthsAgo(0, 1),
      isReimbursable: false,
      requiresApproval: true,
      status: 'active',
      submittedBy: ADMIN,
      createdBy: ADMIN,
      updatedBy: MARKER,
      history: [{ action: 'created', date: monthsAgo(6, 1), details: MARKER }],
    },
    {
      organizationId: orgId,
      description: 'Coffee and milk supplies',
      amount: 35,
      category: 'Supplies',
      subcategory: 'Office Supplies',
      frequency: 'weekly',
      startDate: monthsAgo(2, 1),
      nextRunDate: nextWeek,
      isReimbursable: true,
      requiresApproval: false,
      status: 'active',
      submittedBy: WORKER,
      createdBy: WORKER,
      updatedBy: MARKER,
      history: [{ action: 'created', date: monthsAgo(2, 1), details: MARKER }],
    },
  ]);

  console.log(`Seeded ${docs.length} expenses and 2 recurring templates for ${ORG_CODE}`);
  await mongoose.disconnect();
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});

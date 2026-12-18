/* eslint-disable no-console */
/**
 * QA seed for the professional payroll export.
 *
 * Idempotently seeds, on the configured dev database, into the QA
 * organisation "Onboard Care Co" (org code VPMU72):
 *   - three employees with pay rates / employment types (permanent PT,
 *     casual, permanent FT) and onboarding tax/super profiles
 *   - worked_times for the fortnight 2026-12-14 .. 2026-12-27 covering
 *     ordinary, afternoon, night, Saturday, Sunday, public-holiday,
 *     daily-overtime and weekly-overtime shifts
 *   - approved leave and leave balances
 *   - organisation public holidays (Christmas Day, Boxing Day) so holiday
 *     penalties are deterministic
 *
 * Usage (dev only):  node scripts/seed_payroll_qa.js
 */

const mongoose = require('mongoose');
require('dotenv').config({ path: require('path').resolve(__dirname, '../.env') });

const connectMongoose = require('../config/mongoose');
const Organization = require('../models/Organization');
const OnboardingRecord = require('../models/OnboardingRecord');
const LeaveBalance = require('../models/LeaveBalance');
const LeaveRequest = require('../models/LeaveRequest');

const ORG_CODE = 'VPMU72';
const PERIOD_START = '2026-12-14';
const PERIOD_END = '2026-12-27';
const CLIENT_EMAIL = 'payroll.client@mailinator.com';

const EMPLOYEES = [
  {
    email: 'roiraket@guerrillamailblock.com',
    firstName: 'Roi',
    lastName: 'Raker',
    employmentType: 'permanent_pt',
    payRate: 35,
    taxScale: 'tax-free-threshold',
    superFund: 'AustralianSuper',
    memberNumber: '12345678',
  },
  {
    email: 'payroll.casual@mailinator.com',
    firstName: 'Casey',
    lastName: 'Casual',
    employmentType: 'casual',
    payRate: 32,
    taxScale: 'no-tax-free-threshold',
    superFund: 'AustralianSuper',
    memberNumber: 'CAS12345',
  },
  {
    email: 'payroll.perm@mailinator.com',
    firstName: 'Pat',
    lastName: 'Perm',
    employmentType: 'permanent_ft',
    payRate: 38,
    taxScale: 'tax-free-threshold',
    superFund: 'Rest Super',
    memberNumber: 'PERM9988',
  },
];

// Sydney-local shift times (December is AEDT, UTC+11).
const SHIFTS = {
  'roiraket@guerrillamailblock.com': [
    { date: '2026-12-14', start: '09:00', end: '17:30', break: 30 }, // ordinary 8h
    { date: '2026-12-15', start: '12:00', end: '20:30', break: 30 }, // afternoon 8h
    { date: '2026-12-16', start: '22:00', end: '2026-12-17 06:00', break: 0 }, // night 8h
    { date: '2026-12-19', start: '09:00', end: '17:30', break: 30 }, // Saturday 8h
    { date: '2026-12-20', start: '09:00', end: '17:30', break: 30 }, // Sunday 8h
    { date: '2026-12-25', start: '09:00', end: '17:30', break: 30 }, // public holiday 8h
  ],
  'payroll.casual@mailinator.com': [
    { date: '2026-12-14', start: '09:00', end: '17:30', break: 30 }, // casual ordinary 8h
    { date: '2026-12-16', start: '07:00', end: '21:00', break: 30 }, // 13.5h -> daily overtime
    { date: '2026-12-19', start: '09:00', end: '17:30', break: 30 }, // casual Saturday 8h
  ],
  'payroll.perm@mailinator.com': [
    { date: '2026-12-14', start: '09:00', end: '17:30', break: 30 },
    { date: '2026-12-15', start: '09:00', end: '17:30', break: 30 },
    { date: '2026-12-16', start: '09:00', end: '17:30', break: 30 },
    { date: '2026-12-17', start: '09:00', end: '19:30', break: 30 }, // 10h -> 2h daily OT
    { date: '2026-12-18', start: '09:00', end: '17:30', break: 30 }, // week total -> weekly OT
  ],
};

function sydneyDate(dateStr, timeStr) {
  const time = timeStr.includes(' ') ? timeStr.split(' ')[1] : timeStr;
  return new Date(`${dateStr}T${time}:00+11:00`);
}

function shiftDoc(email, orgId, spec) {
  const endDateStr = spec.end.includes(' ')
    ? spec.end.split(' ')[0]
    : spec.date;
  const endTimeStr = spec.end.includes(' ')
    ? spec.end.split(' ')[1]
    : spec.end;
  const startTime = sydneyDate(spec.date, spec.start);
  const endTime = sydneyDate(endDateStr, endTimeStr);
  const workedMinutes = Math.max(
    0,
    Math.round((endTime - startTime) / 60000) - (spec.break || 0),
  );
  const hours = workedMinutes / 60;
  const timeWorked = `${String(Math.floor(hours)).padStart(2, '0')}:${String(
    Math.round((hours % 1) * 60),
  ).padStart(2, '0')}:00`;
  return {
    userEmail: email,
    clientEmail: CLIENT_EMAIL,
    organizationId: orgId,
    workDate: startTime,
    shiftDate: spec.date,
    date: startTime,
    startTime,
    endTime,
    shiftStartTime: spec.start,
    shiftEndTime: endTimeStr,
    shiftBreak: spec.break || 0,
    timeWorked,
    totalHours: parseFloat(hours.toFixed(2)),
    totalSeconds: workedMinutes * 60,
    shiftType: 'standard',
    isActive: true,
  };
}

async function main() {
  await connectMongoose();
  const org = await Organization.findOne({ code: ORG_CODE }).lean();
  if (!org) {
    throw new Error(`Organisation with code ${ORG_CODE} not found`);
  }
  const orgId = String(org._id);
  console.log('org:', org.name || org.organizationName, orgId);

  const emails = EMPLOYEES.map((e) => e.email.toLowerCase());
  const userIds = {};

  const users = mongoose.connection.collection('users');
  for (const spec of EMPLOYEES) {
    const email = spec.email.toLowerCase();
    const profile = {
      email,
      firstName: spec.firstName,
      lastName: spec.lastName,
      role: 'employee',
      roles: ['employee'],
      organizationId: orgId,
      employmentType: spec.employmentType,
      payRate: spec.payRate,
      classificationLevel: null,
      payPoint: null,
      stream: null,
      isActive: true,
      isDeleted: false,
      updatedAt: new Date(),
    };
    const existing = await users.findOne({ email });
    if (existing) {
      await users.updateOne({ _id: existing._id }, { $set: profile });
      userIds[email] = existing._id;
    } else {
      const result = await users.insertOne({
        ...profile,
        createdAt: new Date(),
      });
      userIds[email] = result.insertedId;
    }

    await OnboardingRecord.findOneAndUpdate(
      { userId: userIds[email] },
      {
        $set: {
          organizationId: orgId,
          status: 'completed',
          'steps.personalDetails.status': 'completed',
          'steps.bankDetails.status': 'completed',
          'steps.taxDetails.status': 'completed',
          'steps.taxDetails.taxScale': spec.taxScale,
          'steps.superannuation.status': 'completed',
          'steps.superannuation.fundName': spec.superFund,
          'steps.superannuation.memberNumber': spec.memberNumber,
        },
      },
      { upsert: true, new: true, setDefaultsOnInsert: true },
    );
    console.log('employee:', email, 'userId', userIds[email].toString());
  }

  // Worked times for the period (replace prior seeded rows).
  const workedTimes = mongoose.connection.collection('worked_times');
  await workedTimes.deleteMany({
    userEmail: { $in: emails },
    shiftDate: { $gte: PERIOD_START, $lte: PERIOD_END },
  });
  let shiftCount = 0;
  for (const email of emails) {
    for (const spec of SHIFTS[email] || []) {
      await workedTimes.insertOne(shiftDoc(email, orgId, spec));
      shiftCount += 1;
    }
  }
  console.log('worked_times seeded:', shiftCount);

  // Leave balances + one approved annual leave request in the period.
  const balances = mongoose.connection.collection('leave_balances');
  const leaveRequests = mongoose.connection.collection('leave_requests');
  for (const spec of EMPLOYEES) {
    const email = spec.email.toLowerCase();
    const userId = userIds[email];
    for (const [leaveType, currentBalance] of [
      ['annual', spec.employmentType === 'casual' ? 0 : 76],
      ['sick', spec.employmentType === 'casual' ? 0 : 38],
    ]) {
      await balances.updateOne(
        { userId, leaveType },
        {
          $set: {
            userId,
            userEmail: email,
            leaveType,
            currentBalance,
            accruedHours: currentBalance,
            usedHours: 0,
            isActive: true,
            updatedAt: new Date(),
          },
          $setOnInsert: { createdAt: new Date() },
        },
        { upsert: true },
      );
    }
  }
  const permFt = EMPLOYEES.find((e) => e.employmentType === 'permanent_ft');
  await leaveRequests.deleteMany({
    userId: userIds[permFt.email.toLowerCase()],
    reason: 'QA payroll seed leave',
  });
  await leaveRequests.insertOne({
    userId: userIds[permFt.email.toLowerCase()],
    createdBy: permFt.email.toLowerCase(),
    leaveType: 'annual',
    startDate: new Date('2026-12-22T00:00:00+11:00'),
    endDate: new Date('2026-12-22T23:59:59+11:00'),
    totalHours: 8,
    reason: 'QA payroll seed leave',
    status: 'Approved',
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  console.log('leave seeded');

  // Organisation public holidays (deterministic holiday penalties).
  const holidays = mongoose.connection.collection('holidaysList');
  for (const [date, name, day] of [
    ['25-12-2026', 'Christmas Day', 'Friday'],
    ['26-12-2026', 'Boxing Day', 'Saturday'],
  ]) {
    await holidays.updateOne(
      { Date: date, organizationId: orgId },
      {
        $set: {
          Holiday: name,
          Date: date,
          Day: day,
          organizationId: orgId,
          isCustom: true,
        },
      },
      { upsert: true },
    );
  }
  console.log('holidays seeded');

  console.log('\nPayroll QA seed complete.');
  console.log('  orgId:', orgId);
  console.log('  employees:', emails.join(', '));
  console.log(`  period: ${PERIOD_START} .. ${PERIOD_END}`);
  await mongoose.connection.close();
}

main().catch(async (error) => {
  console.error('Payroll QA seed failed:', error.message);
  await mongoose.connection.close().catch(() => {});
  process.exit(1);
});

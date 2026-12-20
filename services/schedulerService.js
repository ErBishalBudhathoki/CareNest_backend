/**
 * Scheduler Service
 * Core scheduling logic for shift matching, conflict detection, and roster deployment
 * 
 * @file backend/services/schedulerService.js
 */

const logger = require('../config/logger');
const EventBus = require('../core/EventBus');
const Shift = require('../models/Shift');
const RosterTemplate = require('../models/RosterTemplate');
const User = require('../models/User');
const Client = require('../models/Client');
const ActiveTimer = require('../models/ActiveTimer');
const ClientAssignment = require('../models/ClientAssignment');
const aiSchedulerService = require('./aiSchedulerService');
const dateHelpers = require('../utils/dateHelpers');
const { getOrgTimeZone, DEFAULT_TIME_ZONE } = require('../utils/orgTimeZone');

/**
 * Scoring weights for employee matching algorithm
 */
const SCORING_WEIGHTS = {
    skills: 0.4,        // 40% weight for skill match
    availability: 0.3,  // 30% weight for availability
    distance: 0.3       // 30% weight for proximity
};

/**
 * Maximum distance in kilometers for geospatial queries
 */
const MAX_DISTANCE_KM = 100;

class SchedulerService {
    /**
     * Find the best employee matches for a shift
     * Returns a ranked list of employees with composite scores
     * 
     * @param {Object} shiftDetails - Details of the shift to fill
     * @param {string} shiftDetails.organizationId - Organization ID
     * @param {Date} shiftDetails.startTime - Shift start time
     * @param {Date} shiftDetails.endTime - Shift end time
     * @param {string} shiftDetails.clientEmail - Client email
     * @param {Array} shiftDetails.requiredSkills - Skills needed (optional)
     * @param {Object} shiftDetails.location - GeoJSON Point (optional)
     * @returns {Promise<Array>} Ranked list of employee recommendations
     */
    static async findBestMatch(shiftDetails) {
        try {
            const { organizationId, startTime, endTime, clientEmail } = shiftDetails;
            const matcher = require('./autoScheduleMatcher');
            const TZ = await getOrgTimeZone(organizationId);
            const pad = (n) => String(n).padStart(2, '0');

            const startDate = new Date(startTime);
            const endDate = new Date(endTime);
            const startParts = dateHelpers.getZonedDateParts(startDate, TZ);
            const endParts = dateHelpers.getZonedDateParts(endDate, TZ);
            const dateKey = `${startParts.year}-${pad(startParts.month)}-${pad(startParts.day)}`;
            const startHHMM = `${pad(startParts.hour)}:${pad(startParts.minute)}`;
            const endHHMM = `${pad(endParts.hour)}:${pad(endParts.minute)}`;

            const client = clientEmail
                ? await Client.findOne({
                    clientEmail: String(clientEmail).trim().toLowerCase(),
                    organizationId: String(organizationId),
                }).select('_id clientEmail').lean()
                : null;

            const slot = {
                kind: 'assignment',
                clientId: client?._id ? String(client._id) : '',
                clientEmail: client?.clientEmail || clientEmail || '',
                date: dateKey,
                startTime: startHHMM,
                endTime: endHHMM,
                startAt: startDate,
                endAt: endDate,
                breakMinutes: 0,
                preferredEmployeeEmails: [],
                requiredCertificationIds: [],
            };

            const ctx = await matcher.buildContext({ organizationId, options: {} });
            const { candidates, totalEligible, rejectionSummary } = matcher.rankCandidates(slot, ctx, { limit: 10 });

            const recommendations = candidates.map((candidate) => {
                const [firstName = '', ...rest] = candidate.employeeName.split(' ');
                const proximity = candidate.factors.find((f) => f.name === 'Proximity');
                const positiveFactors = candidate.factors.filter((f) => f.score >= 60).map((f) => f.name);
                const reasoning = candidate.factors
                    .map((f) => `${f.name}: ${f.detail}`)
                    .join(' · ');
                return {
                    employeeId: candidate.employeeId,
                    employeeEmail: candidate.employeeEmail,
                    employeeName: candidate.employeeName,
                    firstName,
                    lastName: rest.join(' '),
                    matchScore: Math.round(candidate.score),
                    skillScore: candidate.factors
                        .filter((f) => ['Preferred worker', 'Client continuity'].includes(f.name))
                        .reduce((max, f) => Math.max(max, f.score), 0),
                    availabilityScore: 100,
                    distanceScore: proximity ? Math.round(proximity.score) : 50,
                    distanceKm: null,
                    reasoning,
                    skills: positiveFactors,
                    factors: candidate.factors,
                    warnings: candidate.warnings,
                };
            });

            return {
                success: true,
                recommendations,
                totalCandidates: ctx.employees.length,
                availableCandidates: totalEligible,
                rejectionSummary: rejectionSummary || '',
            };
        } catch (error) {
            logger.error('Error in findBestMatch', {
                error: error.message,
                stack: error.stack,
                shiftDetails
            });
            throw error;
        }
    }

    /**
     * Check if an employee is available during the given time range
     * Checks both active timers and existing shifts
     * 
     * @param {string} employeeId - Employee ObjectId as string
     * @param {string} employeeEmail - Employee email
     * @param {Date} startTime - Shift start
     * @param {Date} endTime - Shift end
     * @returns {Promise<Object>} { isAvailable: boolean, conflicts: [] }
     */
    static async checkEmployeeAvailability(employeeId, employeeEmail, startTime, endTime, organizationId = null) {
        try {
            const conflicts = [];

            const { toSafeString } = require('../utils/security');
            const safeEmpId = toSafeString(employeeId);
            const safeEmpEmail = toSafeString(employeeEmail);

            // Check for overlapping shifts in the shifts collection
            const overlappingShifts = await Shift.find({
                $and: [
                    {
                        $or: [
                            { employeeId: safeEmpId },
                            { employeeEmail: safeEmpEmail }
                        ]
                    },
                    {
                        $or: [
                            // New shift starts during existing shift
                            { startTime: { $lte: startTime }, endTime: { $gt: startTime } },
                            // New shift ends during existing shift
                            { startTime: { $lt: endTime }, endTime: { $gte: endTime } },
                            // New shift completely contains existing shift
                            { startTime: { $gte: startTime }, endTime: { $lte: endTime } }
                        ]
                    }
                ],
                status: { $nin: ['cancelled'] },
                isActive: { $ne: false }
            });

            if (overlappingShifts.length > 0) {
                conflicts.push(...overlappingShifts.map(s => ({
                    type: 'shift',
                    shiftId: s._id.toString(),
                    startTime: s.startTime,
                    endTime: s.endTime
                })));
            }

            // Check for active timers
            const activeTimer = await ActiveTimer.findOne({
                userEmail: safeEmpEmail,
                startTime: { $lte: endTime }
            });

            if (activeTimer) {
                conflicts.push({
                    type: 'activeTimer',
                    timerId: activeTimer._id.toString(),
                    startTime: activeTimer.startTime,
                    clientEmail: activeTimer.clientEmail
                });
            }

            // Check existing clientAssignments
            const assignmentConflict = await this.checkAssignmentConflicts(
                employeeEmail,
                startTime,
                endTime,
                organizationId
            );

            if (assignmentConflict.hasConflict) {
                conflicts.push(...assignmentConflict.conflicts);
            }

            return {
                isAvailable: conflicts.length === 0,
                conflicts: conflicts
            };

        } catch (error) {
            logger.error('Error checking employee availability', {
                error: error.message,
                employeeId,
                employeeEmail
            });
            // Default to unavailable on error to be safe
            return { isAvailable: false, conflicts: [{ type: 'error', message: error.message }] };
        }
    }

    /**
     * Check for conflicts in clientAssignments (existing schedule)
     * 
     * @param {string} employeeEmail - Employee email
     * @param {Date} startTime - Proposed start time
     * @param {Date} endTime - Proposed end time
     * @returns {Promise<Object>} { hasConflict: boolean, conflicts: [] }
     */
    static async checkAssignmentConflicts(employeeEmail, startTime, endTime, organizationId = null) {
        try {
            const conflicts = [];

            const { toSafeString } = require('../utils/security');
            const safeEmail = toSafeString(employeeEmail);

            // Get all active assignments for this employee (tenant-scoped when
            // the caller's organisation is known).
            const assignmentQuery = {
                userEmail: safeEmail,
                isActive: true
            };
            if (organizationId) assignmentQuery.organizationId = String(organizationId);

            const assignments = await ClientAssignment.find(assignmentQuery);

            // Compare absolute instants so overnight shifts (22:00 -> 02:00)
            // and DST boundaries are handled correctly. The previous version
            // compared minute-of-day values, which made an overnight proposal
            // look like it ended before it started.
            const TZ = organizationId
                ? await getOrgTimeZone(organizationId)
                : DEFAULT_TIME_ZONE;
            let proposedStart = new Date(startTime);
            let proposedEnd = new Date(endTime);
            if (proposedEnd <= proposedStart) {
                proposedEnd = new Date(proposedEnd.getTime() + 24 * 60 * 60 * 1000);
            }

            const slotDateKey = (slot) => {
                // Normalise DD-MM-YYYY / DD/MM/YYYY / ISO to YYYY-MM-DD.
                return dateHelpers.normalizeToIsoDate(slot.date);
            };

            const parseSlotTime = (value) => {
                const match = String(value || '').match(/^(\d{1,2}):(\d{2})/);
                if (!match) return null;
                return { hours: Number(match[1]), minutes: Number(match[2]) };
            };

            for (const assignment of assignments) {
                const schedule = assignment.schedule || [];

                for (const slot of schedule) {
                    const slotDate = slotDateKey(slot);
                    if (!slotDate) continue;

                    const startParts = parseSlotTime(slot.startTime);
                    const endParts = parseSlotTime(slot.endTime);
                    if (!startParts || !endParts) continue;

                    const [year, month, day] = slotDate.split('-').map(Number);
                    const slotStart = dateHelpers.zonedWallClockToUtc(
                        year,
                        month,
                        day,
                        startParts.hours,
                        startParts.minutes,
                        TZ
                    );
                    let slotEnd = dateHelpers.zonedWallClockToUtc(
                        year,
                        month,
                        day,
                        endParts.hours,
                        endParts.minutes,
                        TZ
                    );
                    if (slotEnd <= slotStart) {
                        slotEnd = new Date(slotEnd.getTime() + 24 * 60 * 60 * 1000);
                    }

                    const hasOverlap =
                        proposedStart < slotEnd && proposedEnd > slotStart;

                    if (hasOverlap) {
                        conflicts.push({
                            type: 'assignment',
                            assignmentId: assignment._id.toString(),
                            clientEmail: assignment.clientEmail,
                            date: slotDate,
                            startTime: slot.startTime,
                            endTime: slot.endTime
                        });
                    }
                }
            }

            return {
                hasConflict: conflicts.length > 0,
                conflicts: conflicts
            };

        } catch (error) {
            logger.error('Error checking assignment conflicts', {
                error: error.message,
                employeeEmail
            });
            return { hasConflict: false, conflicts: [] };
        }
    }

    /**
     * Detect conflicts for a proposed shift
     * Used as middleware before creating shifts
     * 
     * @param {string} employeeId - Employee ID
     * @param {string} employeeEmail - Employee email
     * @param {Date} startTime - Proposed start
     * @param {Date} endTime - Proposed end
     * @param {string} excludeShiftId - Shift ID to exclude (for updates)
     * @returns {Promise<Object>} { hasConflict: boolean, conflicts: [], message: string }
     */
    static async detectConflicts(employeeId, employeeEmail, startTime, endTime, excludeShiftId = null, organizationId = null) {
        try {
            const conflicts = [];

            // Build query for overlapping shifts
            const shiftQuery = {
                status: { $nin: ['cancelled'] },
                isActive: { $ne: false },
                $and: [
                    {
                        $or: [
                            { startTime: { $lt: endTime }, endTime: { $gt: startTime } }
                        ]
                    }
                ]
            };

            // A worker can belong to more than one organisation; only shifts
            // in the caller's tenant count as conflicts (and only those may be
            // echoed back in the error payload).
            if (organizationId) {
                shiftQuery.organizationId = String(organizationId);
            }

            // Filter by employee
            if (employeeId) {
                shiftQuery.$or = [
                    { employeeId: employeeId },
                    { employeeEmail: employeeEmail }
                ];
            } else if (employeeEmail) {
                shiftQuery.employeeEmail = employeeEmail;
            }

            // Exclude current shift if updating
            if (excludeShiftId) {
                shiftQuery._id = { $ne: excludeShiftId };
            }

            const overlappingShifts = await Shift.find(shiftQuery);

            for (const shift of overlappingShifts) {
                conflicts.push({
                    type: 'shift',
                    shiftId: shift._id.toString(),
                    clientEmail: shift.clientEmail,
                    startTime: shift.startTime,
                    endTime: shift.endTime,
                    status: shift.status
                });
            }

            // Also check clientAssignments
            if (employeeEmail) {
                const assignmentConflicts = await this.checkAssignmentConflicts(
                    employeeEmail,
                    new Date(startTime),
                    new Date(endTime),
                    organizationId
                );
                if (assignmentConflicts.hasConflict) {
                    conflicts.push(...assignmentConflicts.conflicts);
                }
            }

            const hasConflict = conflicts.length > 0;
            let message = hasConflict
                ? `Employee has ${conflicts.length} conflicting assignment(s) during this time`
                : 'No conflicts detected';

            return {
                hasConflict,
                conflicts,
                message
            };

        } catch (error) {
            logger.error('Error detecting conflicts', {
                error: error.message,
                employeeId,
                employeeEmail
            });
            throw error;
        }
    }

    /**
     * Calculate skill match score
     * 
     * @param {Array} employeeSkills - Employee's skills
     * @param {Array} requiredSkills - Skills needed for the shift
     * @returns {number} Score 0-100
     */
    static calculateSkillScore(employeeSkills, requiredSkills) {
        if (!requiredSkills || requiredSkills.length === 0) {
            return 100; // Full score if no skills required
        }

        if (!employeeSkills || employeeSkills.length === 0) {
            return 0; // No score if employee has no skills listed
        }

        const normalizedEmployeeSkills = employeeSkills.map(s => s.toLowerCase().trim());
        const normalizedRequired = requiredSkills.map(s => s.toLowerCase().trim());

        let matchCount = 0;
        for (const required of normalizedRequired) {
            if (normalizedEmployeeSkills.some(skill =>
                skill.includes(required) || required.includes(skill)
            )) {
                matchCount++;
            }
        }

        return Math.round((matchCount / normalizedRequired.length) * 100);
    }

    /**
     * Calculate distance score based on GeoJSON coordinates
     * 
     * @param {Object} employeeLocation - Employee's location { type: 'Point', coordinates: [lng, lat] }
     * @param {Object} clientLocation - Client's location
     * @returns {Object} { distanceKm: number, score: number }
     */
    static calculateDistance(employeeLocation, clientLocation) {
        try {
            if (!employeeLocation?.coordinates || !clientLocation?.coordinates) {
                return { distanceKm: null, score: 100 };
            }

            const [lng1, lat1] = employeeLocation.coordinates;
            const [lng2, lat2] = clientLocation.coordinates;

            // Haversine formula
            const R = 6371; // Earth radius in km
            const dLat = this.toRadians(lat2 - lat1);
            const dLon = this.toRadians(lng2 - lng1);

            const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
                Math.cos(this.toRadians(lat1)) * Math.cos(this.toRadians(lat2)) *
                Math.sin(dLon / 2) * Math.sin(dLon / 2);

            const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
            const distanceKm = R * c;

            // Score: 100 for 0km, linearly decreasing to 0 at MAX_DISTANCE_KM
            const score = Math.max(0, 100 - (distanceKm / MAX_DISTANCE_KM) * 100);

            return {
                distanceKm: Math.round(distanceKm * 10) / 10,
                score: Math.round(score)
            };

        } catch (error) {
            logger.error('Error calculating distance', { error: error.message });
            return { distanceKm: null, score: 50 };
        }
    }

    /**
     * Convert degrees to radians
     */
    static toRadians(degrees) {
        return degrees * (Math.PI / 180);
    }

    /**
     * Create a new shift with conflict detection
     * 
     * @param {Object} shiftData - Shift data
     * @returns {Promise<Object>} Created shift or error
     */
    static async createShift(shiftData, organizationId = null) {
        try {
            const orgId = String(
                organizationId || shiftData.organizationId || ''
            );
            if (!orgId) {
                return {
                    success: false,
                    error: 'organizationId is required',
                    code: 400
                };
            }

            // Only fields a shift create legitimately sets; tenancy and roster
            // linkage always come from the server context.
            const ALLOWED_CREATE_FIELDS = [
                'employeeEmail',
                'clientId',
                'clientEmail',
                'startTime',
                'endTime',
                'supportItems',
                'location',
                'status',
                'shiftType',
                'notes',
                'breakDuration',
                'isRecurring',
                'recurringTemplateId',
                // Milestone 4.3: Irregular SIL & crisis claiming fields
                'isIrregularSil',
                'irregularSilReason',
                'crisisJustificationNotes',
                'incidentReportReference'
            ];
            const safeData = {};
            for (const field of ALLOWED_CREATE_FIELDS) {
                if (shiftData[field] !== undefined) {
                    safeData[field] = shiftData[field];
                }
            }

            // The assignee must be a member of this organisation.
            if (safeData.employeeEmail) {
                const email = String(safeData.employeeEmail).trim().toLowerCase();
                const employee = await User.findOne({ email }).select('_id').lean();
                if (!employee) {
                    return { success: false, error: 'Employee not found', code: 404 };
                }
                const UserOrganization = require('../models/UserOrganization');
                const membership = await UserOrganization.findOne({
                    userId: employee._id,
                    organizationId: orgId,
                    isActive: true
                }).lean();
                const belongsToOrg =
                    !!membership || String(employee.organizationId || '') === orgId;
                if (!belongsToOrg) {
                    return {
                        success: false,
                        error: 'Employee does not belong to this organization',
                        code: 403
                    };
                }
                safeData.employeeEmail = email;
                safeData.employeeId = employee._id;
            }

            // The client must belong to this organisation.
            if (safeData.clientId) {
                const Client = require('../models/Client');
                const client = await Client.findOne({
                    _id: safeData.clientId,
                    organizationId: orgId
                })
                    .select('_id clientEmail')
                    .lean();
                if (!client) {
                    return {
                        success: false,
                        error: 'Client not found in this organization',
                        code: 403
                    };
                }
                if (!safeData.clientEmail && client.clientEmail) {
                    safeData.clientEmail = client.clientEmail;
                }
            } else if (safeData.clientEmail) {
                // The schedule screen sends the participant email only.
                const Client = require('../models/Client');
                const email = String(safeData.clientEmail).trim().toLowerCase();
                const client = await Client.findOne({
                    clientEmail: email,
                    organizationId: orgId
                })
                    .select('_id clientEmail')
                    .lean();
                if (!client) {
                    return {
                        success: false,
                        error: 'Client not found in this organization',
                        code: 403
                    };
                }
                safeData.clientId = client._id;
                safeData.clientEmail = client.clientEmail || email;
            }

            safeData.organizationId = orgId;

            // Check for conflicts if employee is assigned
            if (safeData.employeeEmail) {
                const conflictCheck = await this.detectConflicts(
                    safeData.employeeId,
                    safeData.employeeEmail,
                    new Date(safeData.startTime),
                    new Date(safeData.endTime),
                    null,
                    orgId
                );

                if (conflictCheck.hasConflict) {
                    return {
                        success: false,
                        error: conflictCheck.message,
                        conflicts: conflictCheck.conflicts,
                        code: 409
                    };
                }
            }

            const newShift = new Shift(safeData);
            const savedShift = await newShift.save();

            return {
                success: true,
                data: {
                    id: savedShift._id.toString(),
                    ...savedShift.toObject()
                },
                message: 'Shift created successfully'
            };

        } catch (error) {
            logger.error('Error creating shift', {
                error: error.message,
                stack: error.stack
            });
            throw error;
        }
    }

    /**
     * Bulk create shifts with transactional support
     * 
     * @param {Array} shiftsData - Array of shift data objects
     * @returns {Promise<Object>} Result with created shifts and any failures
     */
    static async bulkCreateShifts(shiftsData, organizationId = null) {
        try {
            const results = {
                created: [],
                failed: [],
                totalRequested: shiftsData.length
            };

            for (const shiftData of shiftsData) {
                try {
                    const result = await this.createShift(shiftData, organizationId);
                    if (result.success) {
                        results.created.push(result.data);
                    } else {
                        results.failed.push({
                            data: shiftData,
                            error: result.error,
                            code: result.code
                        });
                    }
                } catch (error) {
                    results.failed.push({
                        data: shiftData,
                        error: error.message,
                        code: 500
                    });
                }
            }

            return {
                success: results.failed.length === 0,
                data: results,
                message: `Created ${results.created.length} of ${results.totalRequested} shifts`
            };

        } catch (error) {
            logger.error('Error in bulk create shifts', {
                error: error.message,
                stack: error.stack
            });
            throw error;
        }
    }

    /**
     * Deploy a roster template to create shifts for a date range
     * 
     * @param {string} templateId - Roster template ID
     * @param {Date} startDate - Range start
     * @param {Date} endDate - Range end
     * @param {string} createdBy - User creating the shifts
     * @returns {Promise<Object>} Result with created shifts
     */
    static async deployRosterTemplate(templateId, startDate, endDate, createdBy) {
        try {
            // Get template
            const template = await RosterTemplate.findOne({
                _id: templateId,
                isActive: true
            });

            if (!template) {
                return {
                    success: false,
                    error: 'Roster template not found',
                    code: 404
                };
            }

            // Generate shift dates (Method should be available on model if static, or helper)
            // RosterTemplateSchema here likely refers to the Mongoose model if it has static methods
            // If generateShiftDates is a static method on the schema/model:
            const shiftDates = RosterTemplate.generateShiftDates(
                template,
                new Date(startDate),
                new Date(endDate)
            );

            // Create shifts for each generated date
            const shiftsData = shiftDates.map(sd => ({
                employeeId: template.defaultEmployeeId,
                employeeEmail: template.defaultEmployeeEmail,
                clientId: template.defaultClientId,
                clientEmail: template.defaultClientEmail,
                organizationId: template.organizationId,
                startTime: sd.startTime,
                endTime: sd.endTime,
                breakDuration: sd.breakDuration,
                supportItems: template.supportItems,
                isRecurring: true,
                recurringTemplateId: template._id,
                status: 'pending',
                createdBy: createdBy
            }));

            // Bulk create
            const result = await this.bulkCreateShifts(shiftsData);

            return {
                success: true,
                data: {
                    templateName: template.name,
                    ...result.data
                },
                message: `Deployed template "${template.name}" - ${result.message}`
            };

        } catch (error) {
            logger.error('Error deploying roster template', {
                error: error.message,
                templateId
            });
            throw error;
        }
    }

    /**
     * Get shifts for an organization with filters
     * 
     * @param {string} organizationId - Organization ID
     * @param {Object} filters - Query filters
     * @returns {Promise<Object>} Shifts array
     */
    static async getShifts(organizationId, filters = {}) {
        try {
            const { toSafeString } = require('../utils/security');
            const safeOrgId = toSafeString(organizationId);

            const query = {
                organizationId: safeOrgId,
                isActive: { $ne: false }
            };

            // Apply filters
            if (filters.startDate) {
                query.startTime = { $gte: new Date(filters.startDate) };
            }
            if (filters.endDate) {
                query.startTime = { ...query.startTime, $lte: new Date(filters.endDate) };
            }
            if (filters.status) {
                query.status = toSafeString(filters.status);
            }
            if (filters.employeeEmail) {
                query.employeeEmail = toSafeString(filters.employeeEmail);
            }
            if (filters.clientEmail) {
                query.clientEmail = toSafeString(filters.clientEmail);
            }

            const shifts = await Shift.find(query).sort({ startTime: 1 });
            const assignmentShifts = await this.getAssignmentBackedShifts(
                organizationId,
                filters
            );
            const mergedShifts = [...shifts, ...assignmentShifts].sort(
                (left, right) => new Date(left.startTime) - new Date(right.startTime)
            );

            return {
                success: true,
                data: mergedShifts,
                count: mergedShifts.length
            };

        } catch (error) {
            logger.error('Error getting shifts', {
                error: error.message,
                organizationId
            });
            throw error;
        }
    }

    static async getAssignmentBackedShifts(organizationId, filters = {}) {
        const { toSafeString } = require('../utils/security');
        const safeOrgId = toSafeString(organizationId);

        const assignmentQuery = {
            organizationId: safeOrgId,
            isActive: true
        };

        if (filters.employeeEmail) {
            assignmentQuery.userEmail = toSafeString(filters.employeeEmail);
        }
        if (filters.clientEmail) {
            assignmentQuery.clientEmail = toSafeString(filters.clientEmail);
        }

        const assignments = await ClientAssignment.find(assignmentQuery).lean();
        if (!assignments.length) {
            return [];
        }

        const employeeEmails = Array.from(
            new Set(
                assignments
                    .map((assignment) => assignment.userEmail)
                    .filter(Boolean)
            )
        );
        const clientEmails = Array.from(
            new Set(
                assignments
                    .map((assignment) => assignment.clientEmail)
                    .filter(Boolean)
            )
        );

        const [employees, clients] = await Promise.all([
            employeeEmails.length
                ? User.find({ email: { $in: employeeEmails } })
                    .select('firstName lastName email')
                    .lean()
                : [],
            clientEmails.length
                ? Client.find({ clientEmail: { $in: clientEmails } })
                    .select('clientFirstName clientLastName clientEmail')
                    .lean()
                : []
        ]);

        const employeeNameByEmail = new Map(
            employees.map((employee) => [
                employee.email,
                `${employee.firstName || ''} ${employee.lastName || ''}`.trim()
            ])
        );
        const clientByEmail = new Map(
            clients.map((client) => [
                client.clientEmail,
                {
                    id: client._id?.toString?.() || null,
                    name: `${client.clientFirstName || ''} ${client.clientLastName || ''}`.trim()
                }
            ])
        );

        const startDate = this._toDateOnly(filters.startDate);
        const endDate = this._toDateOnly(filters.endDate);
        const timeZone = await getOrgTimeZone(organizationId);

        return assignments.flatMap((assignment) => {
            const clientInfo = clientByEmail.get(assignment.clientEmail) || {};
            const employeeName =
                employeeNameByEmail.get(assignment.userEmail) || assignment.userEmail;

            return (assignment.schedule || [])
                .filter((entry) =>
                    this._matchesAssignmentScheduleFilters(entry, {
                        startDate,
                        endDate,
                        status: filters.status
                    })
                )
                .map((entry, index) =>
                    this._mapAssignmentScheduleToShift({
                        assignment,
                        scheduleEntry: entry,
                        scheduleIndex: index,
                        employeeName,
                        clientInfo,
                        timeZone
                    })
                );
        });
    }

    static _matchesAssignmentScheduleFilters(
        scheduleEntry,
        { startDate = null, endDate = null, status = null } = {}
    ) {
        const entryDate = String(scheduleEntry?.date || '').trim();
        if (!entryDate) {
            return false;
        }

        if (startDate && entryDate < startDate) {
            return false;
        }
        if (endDate && entryDate > endDate) {
            return false;
        }
        if (status && status !== 'approved') {
            return false;
        }

        return true;
    }

    static _mapAssignmentScheduleToShift({
        assignment,
        scheduleEntry,
        scheduleIndex,
        employeeName,
        clientInfo = {},
        timeZone = DEFAULT_TIME_ZONE
    }) {
        const startTime = this._combineDateAndTime(
            scheduleEntry.date,
            scheduleEntry.startTime,
            timeZone
        );
        const endTime = this._combineDateAndTime(
            scheduleEntry.date,
            scheduleEntry.endTime,
            timeZone
        );

        return {
            _id: `${assignment._id.toString()}::${scheduleIndex}`,
            id: `${assignment._id.toString()}::${scheduleIndex}`,
            employeeId: null,
            employeeEmail: assignment.userEmail || null,
            employeeName: employeeName || null,
            clientId: clientInfo.id || assignment.clientId?.toString?.() || null,
            clientEmail: assignment.clientEmail || null,
            clientName: clientInfo.name || assignment.clientEmail || null,
            organizationId: assignment.organizationId,
            startTime,
            endTime,
            supportItems: scheduleEntry.ndisItem ? [scheduleEntry.ndisItem] : [],
            location: null,
            status: 'approved',
            isRecurring: false,
            recurringTemplateId: null,
            notes: 'Assignment-backed shift',
            breakDuration: this._parseBreakDuration(scheduleEntry.break),
            createdAt: assignment.createdAt || null,
            updatedAt: assignment.updatedAt || null,
            sourceCollection: 'clientAssignments',
            assignmentId: assignment._id.toString(),
            highIntensity: scheduleEntry.highIntensity === true
        };
    }

    static _parseBreakDuration(rawValue) {
        const value = String(rawValue || '').trim().toLowerCase();
        if (!value || value === 'no') {
            return 0;
        }

        const numericValue = Number.parseInt(value, 10);
        return Number.isFinite(numericValue) ? numericValue : 0;
    }

    static _combineDateAndTime(dateValue, timeValue, timeZone = DEFAULT_TIME_ZONE) {
        const safeDate = String(dateValue || '').trim();
        const safeTime = String(timeValue || '').trim();
        // Interpret the schedule wall-clock date/time in the organisation's
        // state time zone and return the UTC instant.
        const isoDate = dateHelpers.normalizeToIsoDate(safeDate);
        const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate || '');
        const timeMatch = /^(\d{1,2}):(\d{2})/.exec(safeTime);
        if (dateMatch && timeMatch) {
            const startAt = dateHelpers.zonedWallClockToUtc(
                Number(dateMatch[1]),
                Number(dateMatch[2]),
                Number(dateMatch[3]),
                Number(timeMatch[1]),
                Number(timeMatch[2]),
                timeZone
            );
            return startAt;
        }
        return new Date(`${safeDate}T${safeTime}:00.000Z`);
    }

    static _toDateOnly(rawValue) {
        if (!rawValue) {
            return null;
        }

        const isoString = new Date(rawValue).toISOString();
        return isoString.split('T')[0];
    }

    /**
     * Update a shift
     * 
     * @param {string} shiftId - Shift ID
     * @param {Object} updateData - Fields to update
     * @returns {Promise<Object>} Updated shift
     */
    static async updateShift(shiftId, updateData, organizationId = null) {
        try {
            const orgId = organizationId ? String(organizationId) : null;
            const shiftScope = orgId
                ? { _id: shiftId, organizationId: orgId }
                : { _id: shiftId };

            // Only fields a roster edit legitimately changes. Without this a
            // caller could move a shift to another tenant or rewrite its
            // roster linkage.
            const ALLOWED_UPDATE_FIELDS = [
                'employeeEmail',
                'status',
                'startTime',
                'endTime',
                'shiftType',
                'notes',
                'breakDuration',
                'supportItems',
                'location',
                'clientId',
                'clientEmail',
                'isActive',
                // Milestone 4.3: Irregular SIL & crisis claiming fields
                'isIrregularSil',
                'irregularSilReason',
                'crisisJustificationNotes',
                'incidentReportReference'
            ];
            const safeUpdate = {};
            for (const field of ALLOWED_UPDATE_FIELDS) {
                if (updateData[field] !== undefined) safeUpdate[field] = updateData[field];
            }

            // Resolve the employee inside the caller's organization. Assigning
            // a worker who is not a member would leak the roster (and its
            // notifications) to another tenant.
            if (safeUpdate.employeeEmail) {
                const email = String(safeUpdate.employeeEmail).trim().toLowerCase();
                if (!email) {
                    return { success: false, error: 'Invalid employee email', code: 400 };
                }
                const employee = await User.findOne({ email }).select('_id email').lean();
                if (!employee) {
                    return { success: false, error: 'Employee not found', code: 404 };
                }
                if (orgId) {
                    const UserOrganization = require('../models/UserOrganization');
                    const membership = await UserOrganization.findOne({
                        userId: employee._id,
                        organizationId: orgId,
                        isActive: true
                    }).lean();
                    const belongsToOrg =
                        !!membership || String(employee.organizationId || '') === orgId;
                    if (!belongsToOrg) {
                        return {
                            success: false,
                            error: 'Employee does not belong to this organization',
                            code: 403
                        };
                    }
                }
                safeUpdate.employeeEmail = email;
                safeUpdate.employeeId = employee._id;
            }

            // A reassigned participant must belong to this organisation.
            if (safeUpdate.clientId || safeUpdate.clientEmail) {
                const Client = require('../models/Client');
                const clientQuery = safeUpdate.clientId
                    ? { _id: safeUpdate.clientId, organizationId: orgId }
                    : {
                        clientEmail: String(safeUpdate.clientEmail).trim().toLowerCase(),
                        organizationId: orgId
                    };
                const client = await Client.findOne(clientQuery)
                    .select('_id clientEmail')
                    .lean();
                if (!client) {
                    return {
                        success: false,
                        error: 'Client not found in this organization',
                        code: 403
                    };
                }
                safeUpdate.clientId = client._id;
                if (client.clientEmail) safeUpdate.clientEmail = client.clientEmail;
            }

            // Check conflicts if changing employee or time
            if (safeUpdate.employeeEmail || safeUpdate.startTime || safeUpdate.endTime) {
                const existingShift = await Shift.findOne(shiftScope);

                if (existingShift) {
                    const employeeEmail = safeUpdate.employeeEmail || existingShift.employeeEmail;
                    const employeeId = safeUpdate.employeeId || existingShift.employeeId;
                    const startTime = safeUpdate.startTime || existingShift.startTime;
                    const endTime = safeUpdate.endTime || existingShift.endTime;

                    if (employeeEmail) {
                        const conflictCheck = await this.detectConflicts(
                            employeeId,
                            employeeEmail,
                            new Date(startTime),
                            new Date(endTime),
                            shiftId,
                            orgId
                        );

                        if (conflictCheck.hasConflict) {
                            return {
                                success: false,
                                error: conflictCheck.message,
                                conflicts: conflictCheck.conflicts,
                                code: 409
                            };
                        }
                    }
                }
            }

            // Apply update
            safeUpdate.updatedAt = new Date();

            const result = await Shift.findOneAndUpdate(
                shiftScope,
                { $set: safeUpdate },
                { new: true }
            );

            if (!result) {
                return {
                    success: false,
                    error: 'Shift not found',
                    code: 404
                };
            }

            return {
                success: true,
                data: result,
                message: 'Shift updated successfully'
            };

        } catch (error) {
            logger.error('Error updating shift', {
                error: error.message,
                shiftId
            });
            throw error;
        }
    }

    /**
     * Cancel/delete a shift
     * 
     * @param {string} shiftId - Shift ID
     * @returns {Promise<Object>} Result
     */
    static async deleteShift(shiftId, organizationId = null) {
        try {
            const orgId = organizationId ? String(organizationId) : null;
            const shiftScope = orgId
                ? { _id: shiftId, organizationId: orgId }
                : { _id: shiftId };

            const result = await Shift.findOneAndUpdate(
                shiftScope,
                {
                    $set: {
                        status: 'cancelled',
                        isActive: false,
                        updatedAt: new Date()
                    }
                },
                { new: true }
            );

            if (!result) {
                return {
                    success: false,
                    error: 'Shift not found',
                    code: 404
                };
            }

            // Event: Shift Cancelled
            EventBus.publish('shift.cancelled', { shiftId, shift: result });

            return {
                success: true,
                message: 'Shift cancelled successfully'
            };

        } catch (error) {
            logger.error('Error deleting shift', {
                error: error.message,
                shiftId
            });
            throw error;
        }
    }
}

module.exports = SchedulerService;

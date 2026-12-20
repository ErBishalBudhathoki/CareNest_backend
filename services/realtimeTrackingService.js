/**
 * Real-Time Tracking Service
 * Handles live worker tracking, geofencing, and ETA calculations.
 * Uses MongoDB-backed sessions so tracking works across Cloud Run instances.
 */

const mongoose = require('mongoose');
const axios = require('axios');
const RealtimeTrackingSession = require('../models/RealtimeTrackingSession');
const ClientAssignment = require('../models/ClientAssignment');
const GeofenceLocation = require('../models/GeofenceLocation');
const Client = require('../models/Client');
const NotificationPreference = require('../models/NotificationPreference');
const { zonedWallClockToUtc } = require('../utils/dateHelpers');
const { getOrgTimeZone } = require('../utils/orgTimeZone');

const TRACKING_TIMEZONE = 'Australia/Sydney';
const DEFAULT_SHIFT_TOLERANCE_MINUTES = 30;

const geofenceStates = new Map();
const addressGeocodeCache = new Map();

const toNumberOrNull = (value) => {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const parsed = Number.parseFloat(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
};

const normalizeCoordinatePoint = (point) => {
  if (!point || typeof point !== 'object') return null;

  const lat = toNumberOrNull(point.lat ?? point.latitude);
  const lng = toNumberOrNull(point.lng ?? point.longitude);

  if (lat == null || lng == null) return null;

  return { lat, lng };
};

const hasValidClientLocation = (session) =>
  Boolean(
    session &&
      session.clientLocation &&
      Number.isFinite(session.clientLocation.lat) &&
      Number.isFinite(session.clientLocation.lng)
  );

const normalizeWorkerEmail = (value) => {
  const raw = (value || '').toString().trim().toLowerCase();
  return raw.includes('@') ? raw : null;
};

const parseCoordinatesFromAddressText = (addressText) => {
  const raw = (addressText || '').toString();
  if (!raw) return null;

  // POINT(lng lat)
  const pointMatch = raw.match(
    /point\s*\(\s*(-?\d{1,3}(?:\.\d+)?)\s+(-?\d{1,2}(?:\.\d+)?)\s*\)/i
  );
  if (pointMatch) {
    const lng = Number.parseFloat(pointMatch[1]);
    const lat = Number.parseFloat(pointMatch[2]);
    if (
      Number.isFinite(lat) &&
      Number.isFinite(lng) &&
      lat >= -90 &&
      lat <= 90 &&
      lng >= -180 &&
      lng <= 180
    ) {
      return { lat, lng };
    }
  }

  // lat,lng
  const pairMatch = raw.match(/(-?\d{1,2}(?:\.\d+)?)\s*,\s*(-?\d{1,3}(?:\.\d+)?)/);
  if (pairMatch) {
    const lat = Number.parseFloat(pairMatch[1]);
    const lng = Number.parseFloat(pairMatch[2]);
    if (
      Number.isFinite(lat) &&
      Number.isFinite(lng) &&
      lat >= -90 &&
      lat <= 90 &&
      lng >= -180 &&
      lng <= 180
    ) {
      return { lat, lng };
    }
  }

  return null;
};

const extractCoordinatesFromClientDocument = (clientDoc) => {
  if (!clientDoc || typeof clientDoc !== 'object') return null;

  const candidates = [
    { lat: clientDoc.clientLatitude, lng: clientDoc.clientLongitude },
    { lat: clientDoc.latitude, lng: clientDoc.longitude },
    { lat: clientDoc.lat, lng: clientDoc.lng },
    {
      lat: clientDoc.location?.lat ?? clientDoc.location?.latitude,
      lng: clientDoc.location?.lng ?? clientDoc.location?.longitude,
    },
    {
      lat: clientDoc.coordinates?.lat ?? clientDoc.coordinates?.latitude,
      lng: clientDoc.coordinates?.lng ?? clientDoc.coordinates?.longitude,
    },
  ];

  for (const candidate of candidates) {
    const normalized = normalizeCoordinatePoint(candidate);
    if (normalized) return normalized;
  }

  const addressParts = [
    clientDoc.clientAddress,
    clientDoc.clientCity,
    clientDoc.clientState,
    clientDoc.clientZip,
  ]
    .filter(Boolean)
    .map((item) => item.toString().trim())
    .filter(Boolean);

  return parseCoordinatesFromAddressText(addressParts.join(', '));
};

const geocodeAddressToCoordinates = async (address) => {
  const normalizedAddress = (address || '').toString().trim();
  if (!normalizedAddress) return null;

  const cacheKey = normalizedAddress.toLowerCase();
  if (addressGeocodeCache.has(cacheKey)) {
    return addressGeocodeCache.get(cacheKey);
  }

  const geocodingKey =
    process.env.GOOGLE_MAPS_API_KEY ||
    process.env.GOOGLE_GEOCODING_API_KEY ||
    process.env.MAPS_API_KEY;

  if (geocodingKey) {
    try {
      const response = await axios.get(
        'https://maps.googleapis.com/maps/api/geocode/json',
        {
          params: {
            address: normalizedAddress,
            key: geocodingKey,
          },
          timeout: 4000,
        }
      );

      const firstResult = response?.data?.results?.[0];
      const location = firstResult?.geometry?.location;
      const normalized = normalizeCoordinatePoint(location);
      if (normalized) {
        addressGeocodeCache.set(cacheKey, normalized);
        return normalized;
      }
    } catch (_) {}
  }

  // Fallback geocoding without API key.
  try {
    const response = await axios.get('https://nominatim.openstreetmap.org/search', {
      params: {
        q: normalizedAddress,
        format: 'json',
        limit: 1,
      },
      headers: {
        'User-Agent': 'carenest-backend/1.0',
      },
      timeout: 4000,
    });

    const firstResult = Array.isArray(response?.data) ? response.data[0] : null;
    const normalized = normalizeCoordinatePoint({
      lat: firstResult?.lat,
      lng: firstResult?.lon,
    });
    if (!normalized) return null;

    addressGeocodeCache.set(cacheKey, normalized);
    return normalized;
  } catch (_) {
    return null;
  }
};

const findAssignmentByScheduleId = async ({ appointmentId, workerEmail }) => {
  if (!mongoose.Types.ObjectId.isValid(appointmentId)) {
    return null;
  }

  const scheduleId = new mongoose.Types.ObjectId(appointmentId);
  const query = {
    isActive: true,
    'schedule._id': scheduleId,
  };
  if (workerEmail) {
    query.userEmail = workerEmail;
  }

  let assignment = await ClientAssignment.findOne(query).lean();
  if (!assignment && workerEmail) {
    assignment = await ClientAssignment.findOne({
      isActive: true,
      'schedule._id': scheduleId,
    }).lean();
  }

  return assignment;
};

const findAssignmentByLegacyAppointmentId = async ({ appointmentId, workerEmail }) => {
  const match = appointmentId.match(/^([a-f0-9]{24})_(\d+)$/i);
  if (!match) return null;

  const assignmentId = match[1];
  const query = {
    _id: assignmentId,
    isActive: true,
  };
  if (workerEmail) {
    query.userEmail = workerEmail;
  }

  let assignment = await ClientAssignment.findOne(query).lean();
  if (!assignment && workerEmail) {
    assignment = await ClientAssignment.findOne({
      _id: assignmentId,
      isActive: true,
    }).lean();
  }

  return assignment;
};

const resolveClientDestinationForAppointment = async ({ appointmentId, workerId }) => {
  const normalizedAppointmentId = (appointmentId || '').toString().trim();
  if (!normalizedAppointmentId) return null;

  const workerEmail = normalizeWorkerEmail(workerId);

  let assignment =
    (await findAssignmentByScheduleId({
      appointmentId: normalizedAppointmentId,
      workerEmail,
    })) ||
    (await findAssignmentByLegacyAppointmentId({
      appointmentId: normalizedAppointmentId,
      workerEmail,
    }));

  if (!assignment && mongoose.Types.ObjectId.isValid(normalizedAppointmentId)) {
    assignment = await ClientAssignment.findOne({
      _id: normalizedAppointmentId,
      isActive: true,
    }).lean();
  }

  if (!assignment) {
    return null;
  }

  const clientId = assignment.clientId?.toString?.() || assignment.clientId?.toString();
  const geofence = clientId
    ? await GeofenceLocation.findOne({
        clientId,
        isActive: true,
      })
        .sort({ updatedAt: -1 })
        .lean()
    : null;

  const geofencePoint = normalizeCoordinatePoint({
    lat: geofence?.coordinates?.latitude,
    lng: geofence?.coordinates?.longitude,
  });
  const geofenceRadius = toNumberOrNull(geofence?.radius);

  if (geofencePoint) {
    return {
      clientLocation: geofencePoint,
      geofenceRadius,
    };
  }

  let clientDoc = null;
  if (clientId && mongoose.Types.ObjectId.isValid(clientId)) {
    clientDoc = await Client.findById(clientId).lean();
  }
  if (!clientDoc && assignment.clientEmail) {
    clientDoc = await Client.findOne({
      clientEmail: assignment.clientEmail,
    }).lean();
  }

  const extractedFromClient = extractCoordinatesFromClientDocument(clientDoc);
  if (extractedFromClient) {
    return {
      clientLocation: extractedFromClient,
      geofenceRadius,
    };
  }

  const address = [
    clientDoc?.clientAddress,
    clientDoc?.clientCity,
    clientDoc?.clientState,
    clientDoc?.clientZip,
  ]
    .filter(Boolean)
    .map((part) => part.toString().trim())
    .filter(Boolean)
    .join(', ');
  const geocoded = await geocodeAddressToCoordinates(address);
  if (geocoded) {
    return {
      clientLocation: geocoded,
      geofenceRadius,
    };
  }

  return null;
};

const getShiftToleranceMinutes = () => {
  const raw = Number(process.env.TRACKING_SHIFT_TOLERANCE_MINUTES);
  return Number.isFinite(raw) && raw >= 0 ? raw : DEFAULT_SHIFT_TOLERANCE_MINUTES;
};

const parseScheduleDateParts = (dateValue) => {
  if (!dateValue) return null;
  if (dateValue instanceof Date && !Number.isNaN(dateValue.getTime())) {
    return {
      year: dateValue.getUTCFullYear(),
      month: dateValue.getUTCMonth() + 1,
      day: dateValue.getUTCDate(),
    };
  }
  const match = String(dateValue).trim().match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (!match) return null;
  return { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) };
};

const parseTimeMinutes = (value) => {
  const match = String(value || '').trim().match(/^(\d{1,2}):(\d{2})/);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) return null;
  return hours * 60 + minutes;
};

/**
 * Resolve the scheduled shift window (Australia/Sydney wall clock) for an
 * appointment id (schedule item `_id` or legacy `<assignmentId>_<index>`).
 */
const resolveShiftWindowForAppointment = async ({ appointmentId, workerId }) => {
  const normalizedAppointmentId = (appointmentId || '').toString().trim();
  if (!normalizedAppointmentId) return null;
  const workerEmail = normalizeWorkerEmail(workerId);

  const assignment =
    (await findAssignmentByScheduleId({ appointmentId: normalizedAppointmentId, workerEmail })) ||
    (await findAssignmentByLegacyAppointmentId({ appointmentId: normalizedAppointmentId, workerEmail }));
  if (!assignment) return null;

  const schedules = Array.isArray(assignment.schedule) ? assignment.schedule : [];
  let item = null;
  if (mongoose.Types.ObjectId.isValid(normalizedAppointmentId)) {
    item = schedules.find((entry) => entry?._id?.toString() === normalizedAppointmentId) || null;
  }
  if (!item) {
    const legacy = normalizedAppointmentId.match(/^([a-f0-9]{24})_(\d+)$/i);
    if (legacy) item = schedules[Number(legacy[2])] || null;
  }
  if (!item) return null;

  const parts = parseScheduleDateParts(item.date);
  const startMinutes = parseTimeMinutes(item.startTime);
  const endMinutes = parseTimeMinutes(item.endTime);
  if (!parts || startMinutes == null || endMinutes == null) return null;

  const timeZone = assignment.organizationId
    ? await getOrgTimeZone(assignment.organizationId)
    : TRACKING_TIMEZONE;
  const startAt = zonedWallClockToUtc(
    parts.year,
    parts.month,
    parts.day,
    Math.floor(startMinutes / 60),
    startMinutes % 60,
    timeZone
  );
  let endAt = zonedWallClockToUtc(
    parts.year,
    parts.month,
    parts.day,
    Math.floor(endMinutes / 60),
    endMinutes % 60,
    timeZone
  );
  if (endAt.getTime() <= startAt.getTime()) {
    endAt = new Date(endAt.getTime() + 24 * 60 * 60 * 1000);
  }
  return { startAt, endAt };
};

const isWithinShiftTolerance = (window, now = new Date(), toleranceMinutes = getShiftToleranceMinutes()) => {
  if (!window || !window.startAt || !window.endAt) return true;
  const toleranceMs = Math.max(0, Number(toleranceMinutes) || 0) * 60 * 1000;
  const nowMs = new Date(now).getTime();
  return nowMs >= window.startAt.getTime() - toleranceMs && nowMs <= window.endAt.getTime() + toleranceMs;
};

/** Workers can opt out of sharing location from notification/location settings. */
const isWorkerLocationSharingEnabled = async (workerId) => {
  const normalized = (workerId || '').toString().trim();
  if (!normalized) return true;
  const pref = await NotificationPreference.findOne({
    $or: [{ userId: normalized }, { userEmail: normalized.toLowerCase() }],
  })
    .select({ locationSharingEnabled: 1 })
    .lean();
  if (!pref) return true;
  return pref.locationSharingEnabled !== false;
};

const buildLiveTrackingFromSession = (session, appointmentIdOverride = null) => {
  if (!session) return null;

  const normalizedAppointmentId = (
    appointmentIdOverride || session.appointmentId || ''
  )
    .toString()
    .trim();

  const locations = Array.isArray(session.locations) ? session.locations : [];
  const lastLocation = locations[locations.length - 1];
  if (!lastLocation) {
    return {
      appointmentId: normalizedAppointmentId,
      status: session.status,
      tracking: false,
    };
  }

  let distance = NaN;
  if (
    session.clientLocation &&
    Number.isFinite(session.clientLocation.lat) &&
    Number.isFinite(session.clientLocation.lng)
  ) {
    distance = calculateDistance(
      { lat: lastLocation.latitude, lng: lastLocation.longitude },
      session.clientLocation
    );
  }

  const eta = Number.isFinite(distance) ? calculateETA(distance, locations) : null;

  const roundedDistance = Number.isFinite(distance) ? Math.round(distance) : null;
  return {
    appointmentId: normalizedAppointmentId,
    workerId: session.workerId,
    status: session.status,
    progress: session.progress || 0,
    tracking: true,
    // Flat fields keep the realtime-portal LiveLocation contract; the nested
    // currentLocation/tracking shape is still used by the client portal.
    latitude: lastLocation.latitude,
    longitude: lastLocation.longitude,
    accuracy: lastLocation.accuracy,
    timestamp: lastLocation.timestamp,
    currentLocation: {
      latitude: lastLocation.latitude,
      longitude: lastLocation.longitude,
      accuracy: lastLocation.accuracy,
      timestamp: lastLocation.timestamp,
    },
    clientLocation: session.clientLocation,
    distance: roundedDistance,
    eta,
    insideGeofence: session.insideGeofence,
    lastUpdate: session.lastUpdate,
  };
};

/**
 * Start tracking session
 * @param {Object} params - Tracking parameters
 * @returns {Object} Tracking session
 */
exports.startTrackingSession = async (params) => {
  const { appointmentId, workerId, clientLocation } = params;
  if (!(await isWorkerLocationSharingEnabled(workerId))) {
    const error = new Error('Location sharing is disabled for this worker');
    error.statusCode = 403;
    throw error;
  }
  const normalizedAppointmentId = appointmentId.toString().trim();
  const normalizedClientLocation = normalizeCoordinatePoint(clientLocation);
  const fallbackDestination =
    normalizedClientLocation || !normalizedAppointmentId
      ? null
      : await resolveClientDestinationForAppointment({
          appointmentId: normalizedAppointmentId,
          workerId,
        });
  const resolvedClientLocation =
    normalizedClientLocation || fallbackDestination?.clientLocation || null;
  const resolvedGeofenceRadius = toNumberOrNull(fallbackDestination?.geofenceRadius);

  const now = new Date();
  await RealtimeTrackingSession.findOneAndUpdate(
    { appointmentId: normalizedAppointmentId },
    {
      $set: {
        appointmentId: normalizedAppointmentId,
        workerId: workerId.toString().trim(),
        clientLocation: resolvedClientLocation,
        startTime: now,
        endTime: null,
        status: 'active',
        locations: [],
        geofenceRadius:
          Number.isFinite(resolvedGeofenceRadius) && resolvedGeofenceRadius > 0
            ? resolvedGeofenceRadius
            : 100,
        insideGeofence: false,
        arrivalTime: null,
        departureTime: null,
        lastUpdate: null,
        progress: 0,
        notes: '',
        statusHistory: [],
      },
    },
    {
      upsert: true,
      returnDocument: 'after',
      setDefaultsOnInsert: true,
    }
  );

  return {
    sessionId: normalizedAppointmentId,
    appointmentId: normalizedAppointmentId,
    workerId: workerId.toString().trim(),
    status: 'started',
    startTime: now,
  };
};

/**
 * Update worker location
 * @param {Object} params - Location parameters
 * @returns {Object} Location data with ETA
 */
exports.updateWorkerLocation = async (params) => {
  const { appointmentId, workerId, latitude, longitude, accuracy, timestamp } = params;
  const parsedLatitude = toNumberOrNull(latitude);
  const parsedLongitude = toNumberOrNull(longitude);
  const parsedAccuracy = toNumberOrNull(accuracy) ?? 10;

  if (parsedLatitude == null || parsedLongitude == null) {
    throw new Error('Invalid latitude/longitude values');
  }

  const normalizedAppointmentId = appointmentId.toString().trim();
  const updateTime = timestamp ? new Date(timestamp) : new Date();
  const sharingWorkerId = (workerId || '').toString().trim();
  if (!(await isWorkerLocationSharingEnabled(sharingWorkerId))) {
    const error = new Error('Location sharing is disabled for this worker');
    error.statusCode = 403;
    throw error;
  }
  const shiftWindow = await resolveShiftWindowForAppointment({
    appointmentId: normalizedAppointmentId,
    workerId: sharingWorkerId,
  });
  if (!isWithinShiftTolerance(shiftWindow, updateTime)) {
    const error = new Error('Outside the active shift window');
    error.statusCode = 403;
    throw error;
  }

  let session = await RealtimeTrackingSession.findOne({
    appointmentId: normalizedAppointmentId,
    status: 'active',
  });

  if (!session) {
    // A completed/stale session may already exist for this appointment
    // (appointmentId is unique); restart it in place instead of inserting.
    session = await RealtimeTrackingSession.findOneAndUpdate(
      { appointmentId: normalizedAppointmentId },
      {
        $set: {
          appointmentId: normalizedAppointmentId,
          workerId: (workerId || '').toString().trim() || 'unknown-worker',
          clientLocation: null,
          startTime: updateTime,
          endTime: null,
          status: 'active',
          locations: [],
          geofenceRadius: 100,
          insideGeofence: false,
          arrivalTime: null,
          departureTime: null,
          lastUpdate: null,
          progress: 0,
          notes: '',
          statusHistory: [],
        },
      },
      { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true }
    );
  }

  if (!hasValidClientLocation(session)) {
    const fallbackDestination = await resolveClientDestinationForAppointment({
      appointmentId: normalizedAppointmentId,
      workerId: session.workerId || workerId,
    });
    if (fallbackDestination?.clientLocation) {
      session.clientLocation = fallbackDestination.clientLocation;
    }
    const resolvedGeofenceRadius = toNumberOrNull(fallbackDestination?.geofenceRadius);
    if (
      Number.isFinite(resolvedGeofenceRadius) &&
      resolvedGeofenceRadius > 0
    ) {
      session.geofenceRadius = resolvedGeofenceRadius;
    }
  }

  const locationUpdate = {
    latitude: parsedLatitude,
    longitude: parsedLongitude,
    accuracy: parsedAccuracy,
    timestamp: updateTime,
  };

  session.locations = [...(session.locations || []), locationUpdate];
  session.lastUpdate = updateTime;

  let distance = NaN;
  if (
    session.clientLocation &&
    Number.isFinite(session.clientLocation.lat) &&
    Number.isFinite(session.clientLocation.lng)
  ) {
    distance = calculateDistance(
      { lat: parsedLatitude, lng: parsedLongitude },
      session.clientLocation
    );
  }

  const eta = Number.isFinite(distance)
    ? calculateETA(distance, session.locations || [])
    : null;

  await session.save();

  return {
    appointmentId: normalizedAppointmentId,
    workerId: session.workerId,
    latitude: parsedLatitude,
    longitude: parsedLongitude,
    accuracy: parsedAccuracy,
    timestamp: updateTime,
    distance: Number.isFinite(distance) ? Math.round(distance) : null,
    eta,
    status: session.status,
  };
};

/**
 * Check geofence status
 * @param {Object} params - Geofence parameters
 * @returns {Object} Geofence event
 */
exports.checkGeofence = async (params) => {
  const { appointmentId, latitude, longitude } = params;

  const normalizedAppointmentId = appointmentId.toString().trim();
  const session = await RealtimeTrackingSession.findOne({
    appointmentId: normalizedAppointmentId,
    status: 'active',
  });

  if (!session) {
    return { triggered: false };
  }

  if (
    !session.clientLocation ||
    !Number.isFinite(session.clientLocation.lat) ||
    !Number.isFinite(session.clientLocation.lng)
  ) {
    return {
      triggered: false,
      distance: null,
      insideGeofence: Boolean(session.insideGeofence),
      approaching: false,
    };
  }

  const distance = calculateDistance(
    { lat: latitude, lng: longitude },
    session.clientLocation
  );
  const previousState = geofenceStates.get(normalizedAppointmentId) || {
    insideGeofence: false,
    approaching: false,
  };

  if (!Number.isFinite(distance)) {
    return {
      triggered: false,
      distance: null,
      insideGeofence: previousState.insideGeofence,
      approaching: previousState.approaching,
    };
  }

  let event = null;
  let triggered = false;

  // Approaching (within 500m but outside 100m)
  if (distance <= 500 && distance > session.geofenceRadius && !previousState.approaching) {
    event = 'approaching';
    triggered = true;
    previousState.approaching = true;
  }

  // Arrived (entered geofence)
  if (distance <= session.geofenceRadius && !previousState.insideGeofence) {
    event = 'arrived';
    triggered = true;
    previousState.insideGeofence = true;
    session.insideGeofence = true;
    session.arrivalTime = new Date();
  }

  // Departed (left geofence)
  if (distance > session.geofenceRadius && previousState.insideGeofence) {
    event = 'departed';
    triggered = true;
    previousState.insideGeofence = false;
    previousState.approaching = false;
    session.insideGeofence = false;
    session.departureTime = new Date();
  }

  geofenceStates.set(normalizedAppointmentId, previousState);
  await session.save();

  return {
    triggered,
    event,
    distance: Math.round(distance),
    insideGeofence: previousState.insideGeofence,
    approaching: previousState.approaching,
  };
};

/**
 * Update appointment status
 * @param {Object} params - Status parameters
 * @returns {Object} Status data
 */
exports.updateAppointmentStatus = async (params) => {
  const { appointmentId, workerId, status, progress, notes, timestamp } = params;

  const normalizedAppointmentId = appointmentId.toString().trim();
  const session = await RealtimeTrackingSession.findOne({
    appointmentId: normalizedAppointmentId,
    status: 'active',
  });

  if (!session) {
    throw new Error('No active tracking session found');
  }

  session.status = status;
  session.progress = progress || 0;
  session.notes = notes || '';
  session.lastStatusUpdate = timestamp ? new Date(timestamp) : new Date();

  // Track status history
  if (!session.statusHistory) {
    session.statusHistory = [];
  }
  session.statusHistory.push({
    status,
    progress,
    notes,
    timestamp: timestamp ? new Date(timestamp) : new Date(),
  });

  await session.save();

  return {
    appointmentId: normalizedAppointmentId,
    status,
    progress,
    notes,
    timestamp,
  };
};

/**
 * Stop tracking session
 * @param {Object} params - Stop parameters
 * @returns {Object} Session summary
 */
exports.stopTrackingSession = async (params) => {
  const { appointmentId } = params;

  const normalizedAppointmentId = appointmentId.toString().trim();
  const session = await RealtimeTrackingSession.findOne({
    appointmentId: normalizedAppointmentId,
    status: 'active',
  });

  if (!session) {
    throw new Error('No active tracking session found');
  }

  session.endTime = new Date();
  session.status = 'completed';

  // Calculate session statistics
  const duration = session.endTime - session.startTime;
  const totalDistance = calculateTotalDistance(session.locations);

  const summary = {
    sessionId: normalizedAppointmentId,
    appointmentId: normalizedAppointmentId,
    status: 'completed',
    workerId: session.workerId,
    startTime: session.startTime,
    endTime: session.endTime,
    duration: Math.round(duration / 1000 / 60), // minutes
    totalDistance: Math.round(totalDistance),
    locationUpdates: session.locations.length,
    statusHistory: session.statusHistory || [],
    arrivalTime: session.arrivalTime,
    departureTime: session.departureTime,
  };

  await session.save();
  geofenceStates.delete(normalizedAppointmentId);

  return summary;
};

/**
 * Get live tracking data
 * @param {String} appointmentId - Appointment ID
 * @returns {Object} Live tracking data
 */
exports.getLiveTrackingData = async (appointmentId) => {
  const normalizedAppointmentId = appointmentId.toString().trim();
  const session = await RealtimeTrackingSession.findOne({
    appointmentId: normalizedAppointmentId,
    status: 'active',
  });

  if (!session) {
    return null;
  }
  // Only expose location while the worker has sharing enabled and is within
  // their scheduled shift (with a tolerance either side).
  if (!(await isWorkerLocationSharingEnabled(session.workerId))) {
    return null;
  }
  const liveShiftWindow = await resolveShiftWindowForAppointment({
    appointmentId: normalizedAppointmentId,
    workerId: session.workerId,
  });
  if (!isWithinShiftTolerance(liveShiftWindow, new Date())) {
    return null;
  }
  if (!hasValidClientLocation(session)) {
    const fallbackDestination = await resolveClientDestinationForAppointment({
      appointmentId: normalizedAppointmentId,
      workerId: session.workerId,
    });
    let shouldPersist = false;
    if (fallbackDestination?.clientLocation) {
      session.clientLocation = fallbackDestination.clientLocation;
      shouldPersist = true;
    }
    const resolvedGeofenceRadius = toNumberOrNull(fallbackDestination?.geofenceRadius);
    if (
      Number.isFinite(resolvedGeofenceRadius) &&
      resolvedGeofenceRadius > 0 &&
      session.geofenceRadius !== resolvedGeofenceRadius
    ) {
      session.geofenceRadius = resolvedGeofenceRadius;
      shouldPersist = true;
    }
    if (shouldPersist) {
      await session.save();
    }
  }
  return buildLiveTrackingFromSession(session, normalizedAppointmentId);
};

/**
 * Get the freshest active live tracking for any appointment in the provided list.
 * @param {String[]} appointmentIds - Candidate appointment IDs.
 * @returns {Object|null} Live tracking payload or null when unavailable.
 */
exports.getLatestLiveTrackingDataForAppointments = async (appointmentIds = []) => {
  const normalizedIds = [...new Set(
    (Array.isArray(appointmentIds) ? appointmentIds : [])
      .map((value) => (value || '').toString().trim())
      .filter(Boolean)
  )];

  if (!normalizedIds.length) {
    return null;
  }

  const sessions = await RealtimeTrackingSession.find({
    appointmentId: { $in: normalizedIds },
    status: 'active',
  })
    .sort({ lastUpdate: -1, updatedAt: -1, createdAt: -1 })
    .lean();

  for (const session of sessions) {
    const livePayload = buildLiveTrackingFromSession(session, session.appointmentId);
    if (livePayload?.tracking === true && livePayload.currentLocation) {
      return livePayload;
    }
  }

  // Return the freshest active session even if the first GPS point is not yet available.
  const firstSession = sessions[0];
  return firstSession
    ? buildLiveTrackingFromSession(firstSession, firstSession.appointmentId)
    : null;
};

/**
 * Create emergency alert
 * @param {Object} params - Alert parameters
 * @returns {Object} Alert data
 */
/**
 * Close tracking sessions whose worker device stopped reporting.
 * A session still marked active but with no location update (or no update at
 * all since start) for `olderThanMinutes` is closed as `stale` so clients and
 * admins never see a frozen "live" marker. Returns the affected sessions.
 */
exports._internal = {
  resolveShiftWindowForAppointment,
  isWithinShiftTolerance,
  isWorkerLocationSharingEnabled,
  getShiftToleranceMinutes,
};

exports.expireStaleTrackingSessions = async ({ olderThanMinutes = 30, now = new Date() } = {}) => {
  const minutes = Number.isFinite(Number(olderThanMinutes))
    ? Math.max(1, Number(olderThanMinutes))
    : 30;
  const cutoff = new Date(new Date(now).getTime() - minutes * 60 * 1000);
  const stale = await RealtimeTrackingSession.find({
    status: 'active',
    $or: [
      { lastUpdate: { $lt: cutoff } },
      { lastUpdate: null, startTime: { $lt: cutoff } },
    ],
  });

  let expired = 0;
  for (const session of stale) {
    session.status = 'stale';
    session.endTime = session.lastUpdate || session.startTime || new Date(now);
    await session.save();
    geofenceStates.delete(String(session.appointmentId || '').trim());
    expired += 1;
  }
  return { expired, olderThanMinutes: minutes, cutoff };
};

exports.createEmergencyAlert = async (params) => {
  const { appointmentId, userId, userType, location, message, timestamp } = params;

  const alert = {
    _id: `alert-${Date.now()}`,
    appointmentId,
    userId,
    userType,
    location,
    message,
    timestamp,
    status: 'active',
    priority: 'critical',
  };

  // In production, save to database and trigger notifications
  console.log('EMERGENCY ALERT:', alert);

  return alert;
};

// ============================================================================
// Helper Functions
// ============================================================================

/**
 * Calculate distance between two points (Haversine formula)
 * @param {Object} point1 - {lat, lng}
 * @param {Object} point2 - {lat, lng}
 * @returns {Number} Distance in meters
 */
function calculateDistance(point1, point2) {
  if (
    !point1 ||
    !point2 ||
    !Number.isFinite(point1.lat) ||
    !Number.isFinite(point1.lng) ||
    !Number.isFinite(point2.lat) ||
    !Number.isFinite(point2.lng)
  ) {
    return NaN;
  }

  const R = 6371e3; // Earth's radius in meters
  const φ1 = (point1.lat * Math.PI) / 180;
  const φ2 = (point2.lat * Math.PI) / 180;
  const Δφ = ((point2.lat - point1.lat) * Math.PI) / 180;
  const Δλ = ((point2.lng - point1.lng) * Math.PI) / 180;

  const a =
    Math.sin(Δφ / 2) * Math.sin(Δφ / 2) +
    Math.cos(φ1) * Math.cos(φ2) * Math.sin(Δλ / 2) * Math.sin(Δλ / 2);

  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));

  return R * c;
}

/**
 * Calculate ETA based on distance and speed
 * @param {Number} distance - Distance in meters
 * @param {Array} locations - Location history
 * @returns {Number} ETA in minutes
 */
function calculateETA(distance, locations) {
  if (distance === 0) return 0;

  // Calculate average speed from recent locations
  let avgSpeed = 40; // Default 40 km/h

  if (locations.length >= 2) {
    const recentLocations = locations.slice(-5); // Last 5 locations
    let totalSpeed = 0;
    let speedCount = 0;

    for (let i = 1; i < recentLocations.length; i++) {
      const prev = recentLocations[i - 1];
      const curr = recentLocations[i];

      const dist = calculateDistance(
        { lat: prev.latitude, lng: prev.longitude },
        { lat: curr.latitude, lng: curr.longitude }
      );

      const timeDiff = (new Date(curr.timestamp) - new Date(prev.timestamp)) / 1000; // seconds

      if (timeDiff > 0) {
        const speed = (dist / timeDiff) * 3.6; // Convert m/s to km/h
        if (speed > 0 && speed < 120) {
          // Reasonable speed range
          totalSpeed += speed;
          speedCount++;
        }
      }
    }

    if (speedCount > 0) {
      avgSpeed = totalSpeed / speedCount;
    }
  }

  // Calculate ETA
  const distanceKm = distance / 1000;
  const etaHours = distanceKm / avgSpeed;
  const etaMinutes = Math.round(etaHours * 60);

  return Math.max(1, etaMinutes); // At least 1 minute
}

/**
 * Calculate total distance traveled
 * @param {Array} locations - Location history
 * @returns {Number} Total distance in meters
 */
function calculateTotalDistance(locations) {
  if (locations.length < 2) return 0;

  let totalDistance = 0;

  for (let i = 1; i < locations.length; i++) {
    const prev = locations[i - 1];
    const curr = locations[i];

    const dist = calculateDistance(
      { lat: prev.latitude, lng: prev.longitude },
      { lat: curr.latitude, lng: curr.longitude }
    );

    totalDistance += dist;
  }

  return totalDistance;
}

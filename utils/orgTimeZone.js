const Organization = require('../models/Organization');

/**
 * Australian state/territory → IANA time zone. All scheduling times are
 * interpreted and displayed in the organisation's state time zone, so a NSW
 * business follows NSW DST and an ACT business follows ACT, etc.
 */
const STATE_TIME_ZONES = {
  NSW: 'Australia/Sydney',
  'NEW SOUTH WALES': 'Australia/Sydney',
  SYDNEY: 'Australia/Sydney',
  VIC: 'Australia/Melbourne',
  VICTORIA: 'Australia/Melbourne',
  MELBOURNE: 'Australia/Melbourne',
  QLD: 'Australia/Brisbane',
  QUEENSLAND: 'Australia/Brisbane',
  BRISBANE: 'Australia/Brisbane',
  SA: 'Australia/Adelaide',
  'SOUTH AUSTRALIA': 'Australia/Adelaide',
  ADELAIDE: 'Australia/Adelaide',
  WA: 'Australia/Perth',
  'WESTERN AUSTRALIA': 'Australia/Perth',
  PERTH: 'Australia/Perth',
  TAS: 'Australia/Hobart',
  TASMANIA: 'Australia/Hobart',
  HOBART: 'Australia/Hobart',
  NT: 'Australia/Darwin',
  'NORTHERN TERRITORY': 'Australia/Darwin',
  DARWIN: 'Australia/Darwin',
  ACT: 'Australia/Canberra',
  'AUSTRALIAN CAPITAL TERRITORY': 'Australia/Canberra',
  CANBERRA: 'Australia/Canberra',
};

const DEFAULT_TIME_ZONE = 'Australia/Sydney';

const normalizeStateKey = (state) =>
  String(state || '')
    .trim()
    .toUpperCase()
    .replace(/[.\-_]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** Map a state/territory label (e.g. "NSW", "A.C.T.", "Victoria") to an IANA zone. */
function timeZoneForState(state) {
  const key = normalizeStateKey(state);
  if (!key) return DEFAULT_TIME_ZONE;
  if (STATE_TIME_ZONES[key]) return STATE_TIME_ZONES[key];
  // "A.C.T." / "N.S.W." collapse to ACT / NSW.
  const compact = key.replace(/ /g, '');
  if (STATE_TIME_ZONES[compact]) return STATE_TIME_ZONES[compact];
  // Allow values like "NSW - New South Wales" or "Sydney, NSW" by token match.
  const tokens = key.split(' ');
  for (const token of tokens) {
    if (STATE_TIME_ZONES[token]) return STATE_TIME_ZONES[token];
  }
  return DEFAULT_TIME_ZONE;
}

const cache = new Map(); // organizationId -> { timeZone, expiresAt }
const CACHE_TTL_MS = 5 * 60 * 1000;

async function getOrgTimeZone(organizationId) {
  const orgId = String(organizationId || '').trim();
  if (!orgId) return DEFAULT_TIME_ZONE;
  const cached = cache.get(orgId);
  if (cached && cached.expiresAt > Date.now()) return cached.timeZone;

  let timeZone = DEFAULT_TIME_ZONE;
  try {
    const org = await Organization.findById(orgId).select('address.state').lean();
    timeZone = timeZoneForState(org?.address?.state);
  } catch (_) {
    timeZone = DEFAULT_TIME_ZONE;
  }
  cache.set(orgId, { timeZone, expiresAt: Date.now() + CACHE_TTL_MS });
  return timeZone;
}

function clearOrgTimeZoneCache() {
  cache.clear();
}

module.exports = {
  DEFAULT_TIME_ZONE,
  timeZoneForState,
  getOrgTimeZone,
  clearOrgTimeZoneCache,
};

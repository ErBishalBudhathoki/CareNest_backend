/**
 * NDIS time-band splitting for client billing.
 *
 * NDIS price limits differ by time band: Weekday Daytime (06:00–20:00),
 * Weekday Evening (20:00–24:00), Weekday Night (00:00–06:00), Saturday,
 * Sunday and Public Holiday (whole calendar day). A Public Holiday overrides
 * every other band for that calendar day. Bands are evaluated in the award
 * timezone (Australia/Sydney) using wall-clock day boundaries, so shifts that
 * cross midnight, cross a day/band boundary, span a DST change, or include a
 * break are split into correctly priced segments.
 */

const schadsService = require('./schadsService');

const { getZonedParts, zonedWallClockToUtc } = schadsService._internal;
const TIME_ZONE = 'Australia/Sydney';
const MS_PER_MIN = 60 * 1000;
const MAX_DAYS = 62;

const BANDS = {
  WEEKDAY_DAYTIME: 'weekdayDaytime',
  WEEKDAY_EVENING: 'weekdayEvening',
  WEEKDAY_NIGHT: 'weekdayNight',
  SATURDAY: 'saturday',
  SUNDAY: 'sunday',
  PUBLIC_HOLIDAY: 'publicHoliday',
};

const BAND_LABELS = {
  [BANDS.WEEKDAY_DAYTIME]: 'Weekday Daytime',
  [BANDS.WEEKDAY_EVENING]: 'Weekday Evening',
  [BANDS.WEEKDAY_NIGHT]: 'Weekday Night',
  [BANDS.SATURDAY]: 'Saturday',
  [BANDS.SUNDAY]: 'Sunday',
  [BANDS.PUBLIC_HOLIDAY]: 'Public Holiday',
};

const LABEL_TO_BAND = Object.fromEntries(
  Object.entries(BAND_LABELS).map(([band, label]) => [label.toLowerCase(), band]),
);

function round2(value) {
  return Math.round((Number(value) || 0) * 100) / 100;
}

function nextZonedDay(parts, timeZone) {
  const next = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + 1));
  return zonedWallClockToUtc(
    next.getUTCFullYear(),
    next.getUTCMonth() + 1,
    next.getUTCDate(),
    0,
    0,
    timeZone,
  );
}

function dayStartOf(parts, timeZone) {
  return zonedWallClockToUtc(parts.year, parts.month, parts.day, 0, 0, timeZone);
}

/** Wall-clock instant on the day at [minutes] past midnight (1440 → next day). */
function zonedMinuteInstant(parts, minutes, timeZone) {
  if (minutes >= 1440) return nextZonedDay(parts, timeZone);
  return zonedWallClockToUtc(
    parts.year,
    parts.month,
    parts.day,
    Math.floor(minutes / 60),
    minutes % 60,
    timeZone,
  );
}

/** Band of a calendar day for the whole day (holiday > weekend > weekday). */
function dayBand(parts, holidaySet) {
  if (holidaySet && holidaySet.has(parts.dateKey)) return BANDS.PUBLIC_HOLIDAY;
  if (parts.weekday === 6) return BANDS.SATURDAY;
  if (parts.weekday === 0) return BANDS.SUNDAY;
  return null;
}

const WEEKDAY_WINDOWS = [
  [0, 360, BANDS.WEEKDAY_NIGHT],
  [360, 1200, BANDS.WEEKDAY_DAYTIME],
  [1200, 1440, BANDS.WEEKDAY_EVENING],
];

/**
 * Split one shift into NDIS time-band segments.
 *
 * @param {Object} params
 * @param {Date|string} params.startTime
 * @param {Date|string} [params.endTime] - falls back to startTime + totalHours
 * @param {number} [params.totalHours] - used when endTime is missing
 * @param {number} [params.breakMinutes] - unpaid break deducted from paid time
 * @param {Date|string} [params.breakStart] - when known, the break is deducted
 *   from the segment containing this instant; otherwise from the first segment
 * @param {Set<string>|string[]} [params.holidaySet] - YYYY-MM-DD keys
 * @param {string} [params.timeZone]
 * @returns {Array<{band, bandLabel, date, start: Date, end: Date, hours: number}>}
 */
function splitShiftIntoBands({
  startTime,
  endTime,
  totalHours,
  breakMinutes = 0,
  breakStart,
  holidaySet,
  timeZone = TIME_ZONE,
} = {}) {
  const start = startTime instanceof Date ? startTime : new Date(startTime);
  if (Number.isNaN(start.getTime())) return [];

  const breakMins = Math.max(0, Number(breakMinutes) || 0);
  let end = endTime ? (endTime instanceof Date ? endTime : new Date(endTime)) : null;

  if (end == null || Number.isNaN(end.getTime()) || end.getTime() <= start.getTime()) {
    const hours = Number(totalHours);
    if (Number.isFinite(hours) && hours > 0) {
      end = new Date(start.getTime() + (hours * 60 + breakMins) * MS_PER_MIN);
    } else {
      return [];
    }
  }
  if (end.getTime() <= start.getTime()) return [];

  const holidays = holidaySet instanceof Set ? holidaySet : new Set(holidaySet || []);

  let segments = [];
  let dayStart = dayStartOf(getZonedParts(start, timeZone), timeZone);
  let guard = 0;

  while (dayStart.getTime() < end.getTime() && guard++ < MAX_DAYS) {
    const parts = getZonedParts(dayStart, timeZone);
    const dayEnd = nextZonedDay(parts, timeZone);
    const from = Math.max(start.getTime(), dayStart.getTime());
    const to = Math.min(end.getTime(), dayEnd.getTime());

    if (to > from) {
      const wholeDayBand = dayBand(parts, holidays);
      if (wholeDayBand) {
        segments.push({
          band: wholeDayBand,
          date: parts.dateKey,
          start: new Date(from),
          end: new Date(to),
        });
      } else {
        for (const [fromMin, toMin, band] of WEEKDAY_WINDOWS) {
          const windowStart = zonedMinuteInstant(parts, fromMin, timeZone).getTime();
          const windowEnd = zonedMinuteInstant(parts, toMin, timeZone).getTime();
          const s = Math.max(from, windowStart);
          const e = Math.min(to, windowEnd);
          if (e > s) {
            segments.push({
              band,
              date: parts.dateKey,
              start: new Date(s),
              end: new Date(e),
            });
          }
        }
      }
    }
    dayStart = dayEnd;
  }

  if (breakMins > 0) {
    segments = deductBreak(segments, breakMins, breakStart ? new Date(breakStart) : null);
  }

  const merged = mergeSegments(segments);
  return merged
    .map((segment) => ({
      band: segment.band,
      bandLabel: BAND_LABELS[segment.band],
      date: segment.date,
      start: segment.start,
      end: segment.end,
      hours: round2((segment.end.getTime() - segment.start.getTime()) / (60 * MS_PER_MIN)),
    }))
    .filter((segment) => segment.hours > 0);
}

/**
 * Deduct unpaid break minutes from paid segments. Starts at the segment
 * containing [breakStart] when known, otherwise at the first segment.
 */
function deductBreak(segments, breakMins, breakStart) {
  let remaining = breakMins;
  const result = [];
  let startIndex = 0;
  if (breakStart && !Number.isNaN(breakStart.getTime())) {
    const idx = segments.findIndex(
      (s) => breakStart.getTime() >= s.start.getTime() && breakStart.getTime() < s.end.getTime(),
    );
    if (idx >= 0) startIndex = idx;
  }
  for (let i = 0; i < segments.length; i++) {
    const segment = segments[i];
    const minutes = (segment.end.getTime() - segment.start.getTime()) / MS_PER_MIN;
    if (i < startIndex || remaining <= 0) {
      result.push({ ...segment });
      continue;
    }
    const deduct = Math.min(minutes, remaining);
    remaining -= deduct;
    if (deduct >= minutes) continue;
    // Break reduces the segment from its end (the later part of the window).
    result.push({
      ...segment,
      end: new Date(segment.end.getTime() - deduct * MS_PER_MIN),
    });
  }
  return result;
}

/** Merge consecutive segments of the same band on the same date. */
function mergeSegments(segments) {
  const sorted = [...segments].sort((a, b) => a.start - b.start);
  const merged = [];
  for (const segment of sorted) {
    const last = merged[merged.length - 1];
    if (
      last &&
      last.band === segment.band &&
      last.date === segment.date &&
      last.end.getTime() === segment.start.getTime()
    ) {
      last.end = segment.end;
    } else {
      merged.push({ ...segment });
    }
  }
  return merged;
}

/**
 * Support item name without its trailing band suffix, e.g.
 * "Assistance With Self-Care Activities - Standard - Saturday"
 *   → "Assistance With Self-Care Activities - Standard".
 */
function stripBandSuffix(itemName) {
  const name = String(itemName || '').trim();
  const match = name.match(/\s-\s(Weekday Daytime|Weekday Evening|Weekday Night|Saturday|Sunday|Public Holiday)$/i);
  if (!match) return null;
  return name.slice(0, name.length - match[0].length);
}

/** True when [itemName] is the band variant of [stem]. */
function isBandVariantOf(itemName, stem, band) {
  const label = BAND_LABELS[band];
  if (!label || !stem) return false;
  return String(itemName || '').trim().toLowerCase() === `${stem} - ${label}`.toLowerCase();
}

module.exports = {
  TIME_ZONE,
  BANDS,
  BAND_LABELS,
  LABEL_TO_BAND,
  splitShiftIntoBands,
  stripBandSuffix,
  isBandVariantOf,
  _internal: { deductBreak, mergeSegments, dayBand, WEEKDAY_WINDOWS },
};

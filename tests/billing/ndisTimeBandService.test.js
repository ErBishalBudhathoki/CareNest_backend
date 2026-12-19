const {
  splitShiftIntoBands,
  stripBandSuffix,
  isBandVariantOf,
  BANDS,
} = require('../../services/ndisTimeBandService');

// All instants are written in Sydney local time. December is AEDT (UTC+11).
const sydney = (dateTime) => new Date(`${dateTime}+11:00`);
const sydneyAest = (dateTime) => new Date(`${dateTime}+10:00`);

const bandsOf = (segments) => segments.map((s) => `${s.band}:${s.hours}`);

describe('ndisTimeBandService.splitShiftIntoBands', () => {
  test('weekday daytime shift is one segment', () => {
    // Monday 14 Dec 2026, 09:00–17:00
    const segments = splitShiftIntoBands({
      startTime: sydney('2026-12-14T09:00:00'),
      endTime: sydney('2026-12-14T17:00:00'),
    });
    expect(bandsOf(segments)).toEqual(['weekdayDaytime:8']);
    expect(segments[0].date).toBe('2026-12-14');
  });

  test('a 30 minute break reduces paid hours', () => {
    const segments = splitShiftIntoBands({
      startTime: sydney('2026-12-14T09:00:00'),
      endTime: sydney('2026-12-14T17:30:00'),
      breakMinutes: 30,
    });
    expect(bandsOf(segments)).toEqual(['weekdayDaytime:8']);
  });

  test('weekday shift crossing 20:00 splits into daytime and evening', () => {
    const segments = splitShiftIntoBands({
      startTime: sydney('2026-12-15T16:00:00'),
      endTime: sydney('2026-12-15T23:00:00'),
    });
    expect(bandsOf(segments)).toEqual(['weekdayDaytime:4', 'weekdayEvening:3']);
  });

  test('overnight shift splits into evening and night on the next day', () => {
    const segments = splitShiftIntoBands({
      startTime: sydney('2026-12-15T22:00:00'),
      endTime: sydney('2026-12-16T06:00:00'),
    });
    expect(bandsOf(segments)).toEqual(['weekdayEvening:2', 'weekdayNight:6']);
    expect(segments[1].date).toBe('2026-12-16');
  });

  test('break is deducted from the segment containing the break start', () => {
    const segments = splitShiftIntoBands({
      startTime: sydney('2026-12-15T22:00:00'),
      endTime: sydney('2026-12-16T06:30:00'),
      breakMinutes: 30,
      breakStart: sydney('2026-12-16T02:00:00'),
    });
    // 22:00–24:00 evening, 00:00–06:00 night (minus the 02:00 break), 06:00–06:30 daytime.
    expect(bandsOf(segments)).toEqual([
      'weekdayEvening:2',
      'weekdayNight:5.5',
      'weekdayDaytime:0.5',
    ]);
  });

  test('break without a start is deducted from the first segment', () => {
    const segments = splitShiftIntoBands({
      startTime: sydney('2026-12-15T16:00:00'),
      endTime: sydney('2026-12-15T23:30:00'),
      breakMinutes: 30,
    });
    // 4h daytime + 3.5h evening − 0.5h from the first segment
    expect(bandsOf(segments)).toEqual(['weekdayDaytime:3.5', 'weekdayEvening:3.5']);
  });

  test('Saturday and Sunday use their own bands', () => {
    const sat = splitShiftIntoBands({
      startTime: sydney('2026-12-19T09:00:00'),
      endTime: sydney('2026-12-19T17:00:00'),
    });
    expect(bandsOf(sat)).toEqual(['saturday:8']);
    const sun = splitShiftIntoBands({
      startTime: sydney('2026-12-20T09:00:00'),
      endTime: sydney('2026-12-20T17:00:00'),
    });
    expect(bandsOf(sun)).toEqual(['sunday:8']);
  });

  test('public holiday uses the publicHoliday band', () => {
    const segments = splitShiftIntoBands({
      startTime: sydney('2026-12-25T09:00:00'),
      endTime: sydney('2026-12-25T17:00:00'),
      holidaySet: new Set(['2026-12-25']),
    });
    expect(bandsOf(segments)).toEqual(['publicHoliday:8']);
  });

  test('public holiday overrides Saturday and Sunday', () => {
    // Boxing Day 2026 falls on a Saturday.
    const segments = splitShiftIntoBands({
      startTime: sydney('2026-12-26T09:00:00'),
      endTime: sydney('2026-12-26T17:00:00'),
      holidaySet: new Set(['2026-12-26']),
    });
    expect(bandsOf(segments)).toEqual(['publicHoliday:8']);
  });

  test('a night shift crossing into a public holiday bills holiday hours after midnight', () => {
    // Thu 24 Dec 22:00 → Fri 25 Dec 06:00, 25 Dec is a public holiday.
    const segments = splitShiftIntoBands({
      startTime: sydney('2026-12-24T22:00:00'),
      endTime: sydney('2026-12-25T06:00:00'),
      holidaySet: new Set(['2026-12-25']),
    });
    expect(bandsOf(segments)).toEqual(['weekdayEvening:2', 'publicHoliday:6']);
  });

  test('band boundaries are half-open: 06:00 is daytime, 20:00 is evening, 00:00 is night', () => {
    const early = splitShiftIntoBands({
      startTime: sydney('2026-12-14T06:00:00'),
      endTime: sydney('2026-12-14T07:00:00'),
    });
    expect(bandsOf(early)).toEqual(['weekdayDaytime:1']);
    const late = splitShiftIntoBands({
      startTime: sydney('2026-12-14T20:00:00'),
      endTime: sydney('2026-12-14T22:00:00'),
    });
    expect(bandsOf(late)).toEqual(['weekdayEvening:2']);
    const midnight = splitShiftIntoBands({
      startTime: sydney('2026-12-15T00:00:00'),
      endTime: sydney('2026-12-15T02:00:00'),
    });
    expect(bandsOf(midnight)).toEqual(['weekdayNight:2']);
  });

  test('missing endTime is derived from totalHours', () => {
    const segments = splitShiftIntoBands({
      startTime: sydney('2026-12-14T09:00:00'),
      totalHours: 8,
    });
    expect(bandsOf(segments)).toEqual(['weekdayDaytime:8']);
  });

  test('invalid or inverted shifts return no segments', () => {
    expect(
      splitShiftIntoBands({
        startTime: sydney('2026-12-14T17:00:00'),
        endTime: sydney('2026-12-14T09:00:00'),
      }),
    ).toEqual([]);
    expect(splitShiftIntoBands({ startTime: 'not-a-date' })).toEqual([]);
  });

  test('a break at least as long as the shift leaves nothing billable', () => {
    const segments = splitShiftIntoBands({
      startTime: sydney('2026-12-14T09:00:00'),
      endTime: sydney('2026-12-14T17:00:00'),
      breakMinutes: 480,
    });
    expect(segments).toEqual([]);
  });

  test('DST change: a Saturday night shift into the DST start day bills real elapsed hours', () => {
    // DST starts Sun 4 Oct 2026 02:00 → 03:00. Sat 22:00 AEST → Sun 06:00 AEDT
    // is 7 real hours (2h Saturday + 5h Sunday).
    const segments = splitShiftIntoBands({
      startTime: sydneyAest('2026-10-03T22:00:00'),
      endTime: sydney('2026-10-04T06:00:00'),
    });
    expect(bandsOf(segments)).toEqual(['saturday:2', 'sunday:5']);
  });

  test('standard-time (AEST) weekday shift still resolves bands correctly', () => {
    const segments = splitShiftIntoBands({
      startTime: sydneyAest('2026-07-14T09:00:00'),
      endTime: sydneyAest('2026-07-14T17:00:00'),
    });
    expect(bandsOf(segments)).toEqual(['weekdayDaytime:8']);
  });
});

describe('ndisTimeBandService support item band helpers', () => {
  test('strips the band suffix from a support item name', () => {
    expect(
      stripBandSuffix('Assistance With Self-Care Activities - Standard - Saturday'),
    ).toBe('Assistance With Self-Care Activities - Standard');
    expect(
      stripBandSuffix('Assistance With Self-Care Activities - Standard - Public Holiday'),
    ).toBe('Assistance With Self-Care Activities - Standard');
    expect(stripBandSuffix('Some non-banded support')).toBeNull();
  });

  test('matches the band variant of a stem', () => {
    const stem = 'Assistance With Self-Care Activities - Standard';
    expect(
      isBandVariantOf(`${stem} - Weekday Evening`, stem, BANDS.WEEKDAY_EVENING),
    ).toBe(true);
    expect(isBandVariantOf(`${stem} - Sunday`, stem, BANDS.SUNDAY)).toBe(true);
    expect(isBandVariantOf(`${stem} - Sunday`, stem, BANDS.SATURDAY)).toBe(false);
    expect(
      isBandVariantOf('Short Term Accommodation - High Intensity - Sunday', stem, BANDS.SUNDAY),
    ).toBe(false);
  });
});

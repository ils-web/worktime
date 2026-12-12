import { describe, it, expect } from 'vitest';
import { calculateHaversineDistance, checkGeofence, evaluateWorkerGeofence, estimateNormativeTransitMinutes } from './geo';
import {
  calculateSessionHours,
  calculateDailyHours,
  calculateDailySessionsBreakdown,
  isMinuteInNightWindow,
  jerusalemDateTimeToDate,
  formatIsoToDisplayDate,
  parseDisplayToIsoDate,
  addDays,
  getDayOfWeek,
  getScheduledShiftEndTime,
  evaluateGlobalMonthlyStatus,
  localizeSystemNote,
  isSystemGpsNote,
  enumerateDateRange,
  isLeaveEntryType,
} from './time';
import { calculateClientBilling } from './billing';

describe('Geo Rules', () => {
  it('calculates distance between known points correctly', () => {
    // Distance between Tel Aviv (32.0853, 34.7818) and Jerusalem (31.7683, 35.2137) ~ 54km
    const dist = calculateHaversineDistance(32.0853, 34.7818, 31.7683, 35.2137);
    expect(dist).toBeGreaterThan(50000);
    expect(dist).toBeLessThan(60000);
  });

  it('estimates realistic normative travel time between sites in Israel', () => {
    // Tel Aviv (32.0853, 34.7818) to Bat Yam (32.0238, 34.7508) ~ 7.5km
    const timeMin = estimateNormativeTransitMinutes(32.0853, 34.7818, 32.0238, 34.7508);
    expect(timeMin).toBeGreaterThanOrEqual(15);
    expect(timeMin).toBeLessThanOrEqual(25);
  });

  it('determines inside and outside geofence', () => {
    const fence = { lat: 32.0853, lng: 34.7818, radius: 100 };
    // Exact same point
    const inside = checkGeofence(32.0853, 34.7818, fence.lat, fence.lng, fence.radius);
    expect(inside.isInside).toBe(true);
    expect(inside.distanceMeters).toBe(0);

    // Far point
    const outside = checkGeofence(32.0953, 34.7818, fence.lat, fence.lng, fence.radius);
    expect(outside.isInside).toBe(false);
    expect(outside.distanceMeters).toBeGreaterThan(100);
  });

  it('evaluates worker geofence correctly against assigned work sites', () => {
    const profile = {
      isMobile: false,
      geofence: { lat: 32.0853, lng: 34.7818, radius: 100 }, // Tel Aviv default ~5983m away
      sites: [
        {
          name: 'נאות התיכון',
          lat: 32.03975,
          lng: 34.74787,
          radius: 150,
        },
      ],
    };

    // 1. Worker is at Bat Yam / Jaffa near site (approx 6 meters away)
    const insideRes = evaluateWorkerGeofence(32.0398, 34.7479, profile);
    expect(insideRes).not.toBeNull();
    expect(insideRes?.isInside).toBe(true);
    expect(insideRes?.targetName).toBe('נאות התיכון');
    expect(insideRes?.allowedRadius).toBe(150);
    expect(insideRes?.distanceMeters).toBeLessThan(15);

    // 2. Worker is far away from the site (at central Tel Aviv)
    const outsideRes = evaluateWorkerGeofence(32.0853, 34.7818, profile);
    expect(outsideRes).not.toBeNull();
    expect(outsideRes?.isInside).toBe(false);
    expect(outsideRes?.targetName).toBe('נאות התיכון');
    expect(outsideRes?.distanceMeters).toBeGreaterThan(5000);

    // 3. Mobile worker has no geofence restrictions
    const mobileRes = evaluateWorkerGeofence(32.0853, 34.7818, { isMobile: true });
    expect(mobileRes).toBeNull();

    // 4. Fallback to individual geofence when no sites are assigned
    const fallbackRes = evaluateWorkerGeofence(32.0853, 34.7818, {
      isMobile: false,
      geofence: { lat: 32.0853, lng: 34.7818, radius: 100, address: 'Personal Site' },
      sites: [],
    });
    expect(fallbackRes?.isInside).toBe(true);
    expect(fallbackRes?.targetName).toBe('Personal Site');
  });
});

describe('Time and Night Hours Rules', () => {
  it('detects night minutes in overnight window (22:00 - 06:00)', () => {
    const nightStart = 22 * 60; // 1320
    const nightEnd = 6 * 60;    // 360

    expect(isMinuteInNightWindow(23 * 60, nightStart, nightEnd)).toBe(true);
    expect(isMinuteInNightWindow(1 * 60, nightStart, nightEnd)).toBe(true);
    expect(isMinuteInNightWindow(12 * 60, nightStart, nightEnd)).toBe(false);
    expect(isMinuteInNightWindow(6 * 60, nightStart, nightEnd)).toBe(false); // [start, end)
  });

  it('calculates session hours and night hours across midnight', () => {
    // 2026-10-04 is Sunday. Let's create an overnight shift: 2026-10-04 20:00 to 2026-10-05 04:00 (Jerusalem time)
    // In UTC, Jerusalem (summer time UTC+3):
    // 20:00 local = 17:00 UTC
    // 04:00 local = 01:00 UTC next day
    const clockIn = new Date('2026-10-04T17:00:00Z');
    const clockOut = new Date('2026-10-05T01:00:00Z');

    const result = calculateSessionHours({ clockIn, clockOut }, '22:00', '06:00');
    // Total hours: 8
    expect(result.totalHours).toBe(8);
    // Night window 22:00 to 04:00 = 6 hours
    expect(result.nightHours).toBe(6);
  });

  it('calculates daily overtime (> 9h) and splits into 125% (first 2h) and 150% (rest)', () => {
    // 12 hour day shift (08:00 to 20:00 local) -> 9h regular + 2h @ 125% + 1h @ 150%
    const clockIn = new Date('2026-10-04T05:00:00Z'); // 08:00 local
    const clockOut = new Date('2026-10-04T17:00:00Z'); // 20:00 local (12h)

    const daily = calculateDailyHours([{ clockIn, clockOut }], false);
    expect(daily.grossHours).toBe(12);
    expect(daily.netHours).toBe(12);
    expect(daily.overtimeHours).toBe(3);
    expect(daily.overtime125Hours).toBe(2);
    expect(daily.overtime150Hours).toBe(1);
    expect(daily.regularHours).toBe(9);
  });

  it('calculates Friday Shabbat entrance hours (כניסת שבת) from configured Friday time', () => {
    // 2026-10-02 is Friday. Shift from 13:00 to 19:00 local (6h total).
    // With Shabbat entrance at 16:00, hours from 16:00 to 19:00 (3h) count as saturdayHours.
    const friIn = jerusalemDateTimeToDate('2026-10-02', '13:00');
    const friOut = jerusalemDateTimeToDate('2026-10-02', '19:00');

    const friDaily = calculateDailyHours([{ clockIn: friIn, clockOut: friOut }], false, '22:00', '06:00', '16:00', 8.6);
    expect(friDaily.grossHours).toBe(6);
    expect(friDaily.netHours).toBe(6);
    expect(friDaily.saturdayHours).toBe(3);
  });

  it('applies auto lunch deduction when gross >= 6 and no 30m break', () => {
    const clockIn = new Date('2026-10-04T05:00:00Z'); // 08:00 local
    const clockOut = new Date('2026-10-04T12:00:00Z'); // 15:00 local (7h)

    const daily = calculateDailyHours([{ clockIn, clockOut }], true);
    expect(daily.grossHours).toBe(7);
    expect(daily.lunchDeductedHours).toBe(0.5);
    expect(daily.netHours).toBe(6.5);
  });

  it('caps saturdayHours and nightHours to netHours when lunch is auto-deducted', () => {
    // 2026-10-03 is Saturday (Shabbat). 7h shift from 08:00 to 15:00 local
    const satIn = jerusalemDateTimeToDate('2026-10-03', '08:00');
    const satOut = jerusalemDateTimeToDate('2026-10-03', '15:00');

    const satDaily = calculateDailyHours([{ clockIn: satIn, clockOut: satOut }], true);
    expect(satDaily.grossHours).toBe(7);
    expect(satDaily.lunchDeductedHours).toBe(0.5);
    expect(satDaily.netHours).toBe(6.5);
    expect(satDaily.saturdayHours).toBe(6.5);
  });

  it('does NOT deduct lunch if there is a break >= 30 mins', () => {
    // Session 1: 08:00 to 12:00 (4h)
    const session1 = {
      clockIn: new Date('2026-10-04T05:00:00Z'),
      clockOut: new Date('2026-10-04T09:00:00Z'),
    };
    // Break from 12:00 to 13:00 (60 mins gap >= 30)
    // Session 2: 13:00 to 16:00 (3h)
    const session2 = {
      clockIn: new Date('2026-10-04T10:00:00Z'),
      clockOut: new Date('2026-10-04T13:00:00Z'),
    };

    const daily = calculateDailyHours([session1, session2], true);
    expect(daily.grossHours).toBe(7);
    expect(daily.lunchDeductedHours).toBe(0);
    expect(daily.netHours).toBe(7);
  });
});

describe('Billing Rules', () => {
  it('calculates per_user billing accurately', () => {
    const period = {
      startDate: new Date('2026-09-01T00:00:00Z'),
      endDate: new Date('2026-09-30T23:59:59Z'),
    };
    const employees = [
      { empId: 'e1', createdAt: new Date('2026-08-01T00:00:00Z') }, // Active full 30 days
      { empId: 'e2', createdAt: new Date('2026-09-15T00:00:00Z') }, // Active 16 days
    ];

    const billing = calculateClientBilling({
      tariffMode: 'PER_USER',
      employees,
      period,
      pricePerUser: 10,
      totalHours: 0,
      pricePerHour: 0,
    });

    expect(billing.totalWorkerDays).toBe(30 + 16);
    expect(billing.totalAmount).toBe(46 * 10);
  });

  it('calculates per_hour billing accurately', () => {
    const period = {
      startDate: new Date('2026-09-01T00:00:00Z'),
      endDate: new Date('2026-09-30T23:59:59Z'),
    };

    const billing = calculateClientBilling({
      tariffMode: 'PER_HOUR',
      employees: [],
      period,
      pricePerUser: 0,
      totalHours: 154.5,
      pricePerHour: 2.5,
    });

    expect(billing.totalHours).toBe(154.5);
    expect(billing.totalAmount).toBe(154.5 * 2.5);
  });

  it('converts Jerusalem date and time accurately without timezone drift', () => {
    // 2026-10-01 08:00 IDT (summer time is UTC+3)
    const d1 = jerusalemDateTimeToDate('2026-10-01', '08:00');
    expect(d1.toISOString()).toBe('2026-10-01T05:00:00.000Z');

    // 2026-10-01 22:00 IDT (night shift start)
    const d2 = jerusalemDateTimeToDate('2026-10-01', '22:00');
    expect(d2.toISOString()).toBe('2026-10-01T19:00:00.000Z');

    // Next day morning 06:00
    const d3 = jerusalemDateTimeToDate('2026-10-02', '06:00');
    expect(d3.toISOString()).toBe('2026-10-02T03:00:00.000Z');

    // Winter time test: 2026-01-15 08:00 IST (UTC+2)
    const dWinter = jerusalemDateTimeToDate('2026-01-15', '08:00');
    expect(dWinter.toISOString()).toBe('2026-01-15T06:00:00.000Z');
  });

  it('formats dates in DD/MM/YYYY and parses them back', () => {
    expect(formatIsoToDisplayDate('2026-10-01')).toBe('01/10/2026');
    expect(formatIsoToDisplayDate('2026-05-19')).toBe('19/05/2026');
    expect(parseDisplayToIsoDate('01/10/2026')).toBe('2026-10-01');
    expect(parseDisplayToIsoDate('19.05.2026')).toBe('2026-05-19');
    expect(addDays('2026-10-01', 1)).toBe('2026-10-02');
  });

  it('computes localized day of week correctly', () => {
    // 2026-10-01 is Thursday
    expect(getDayOfWeek('2026-10-01', 'he')).toBe("יום ה'");
    expect(getDayOfWeek('2026-10-01', 'ru')).toBe('Чт');
    expect(getDayOfWeek('2026-10-01', 'en')).toBe('Thu');

    // 2026-10-02 is Friday
    expect(getDayOfWeek('2026-10-02', 'he')).toBe("יום ו'");
    expect(getDayOfWeek('2026-10-02', 'ru')).toBe('Пт');

    // 2026-10-03 is Saturday (Shabbat)
    expect(getDayOfWeek('2026-10-03', 'he')).toBe('שבת');
    expect(getDayOfWeek('2026-10-03', 'ru')).toBe('Сб');

    // 2026-10-04 is Sunday
    expect(getDayOfWeek('2026-10-04', 'he')).toBe("יום א'");
    expect(getDayOfWeek('2026-10-04', 'ru')).toBe('Вс');

    // 2026-10-05 is Monday
    expect(getDayOfWeek('2026-10-05', 'he')).toBe("יום ב'");
    expect(getDayOfWeek('2026-10-05', 'ru')).toBe('Пн');

    // 2026-10-06 is Tuesday
    expect(getDayOfWeek('2026-10-06', 'he')).toBe("יום ג'");

    // 2026-10-07 is Wednesday
    expect(getDayOfWeek('2026-10-07', 'he')).toBe("יום ד'");
  });

  it('accurately calculates scheduled shift end time including overnight shifts', () => {
    // 1. Regular day shift: clocked in at 08:00 IDT, shift ends at 17:00
    const inDate = jerusalemDateTimeToDate('2026-10-07', '08:00');
    const endDate = getScheduledShiftEndTime(inDate, '17:00');
    expect(endDate.toISOString()).toBe(jerusalemDateTimeToDate('2026-10-07', '17:00').toISOString());

    // 2. Overnight night shift: clocked in at 22:30 IDT, shift ends at 06:00 next day
    const nightIn = jerusalemDateTimeToDate('2026-10-07', '22:30');
    const nightEnd = getScheduledShiftEndTime(nightIn, '06:00');
    expect(nightEnd.toISOString()).toBe(jerusalemDateTimeToDate('2026-10-08', '06:00').toISOString());
  });

  it('evaluates Global Employee monthly status and 3-working-days alert window', () => {
    // In October 2026 (31 days):
    // Oct 31 = Sat, Oct 30 = Fri
    // Last 3 working days (Sun-Thu) are: Tue Oct 27, Wed Oct 28, Thu Oct 29.
    // On Mon Oct 26 (4 working days left): not in alert window yet
    const midMonth = evaluateGlobalMonthlyStatus({
      workedHours: 140,
      contractMonthlyHours: 182,
      now: jerusalemDateTimeToDate('2026-10-26', '10:00'),
    });
    expect(midMonth.remainingWorkingDays).toBe(4);
    expect(midMonth.isAlertWindow).toBe(false);
    expect(midMonth.status).toBe('in_progress');
    expect(midMonth.shouldAlert).toBe(false);
    expect(midMonth.remainingHours).toBe(42);

    // On Tue Oct 27 (3 working days left: Tue 27, Wed 28, Thu 29): in alert window, underworked
    const underworkedAlert = evaluateGlobalMonthlyStatus({
      workedHours: 155.5,
      contractMonthlyHours: 182,
      now: jerusalemDateTimeToDate('2026-10-27', '10:00'),
    });
    expect(underworkedAlert.remainingWorkingDays).toBe(3);
    expect(underworkedAlert.isAlertWindow).toBe(true);
    expect(underworkedAlert.status).toBe('underworked');
    expect(underworkedAlert.shouldAlert).toBe(true);
    expect(underworkedAlert.diffHours).toBe(-26.5);
    expect(underworkedAlert.remainingHours).toBe(26.5);

    // Overworked employee triggers alert both in and before the 3-day window
    const overworkedAlert = evaluateGlobalMonthlyStatus({
      workedHours: 195.25,
      contractMonthlyHours: 182,
      now: jerusalemDateTimeToDate('2026-10-28', '14:00'),
    });
    expect(overworkedAlert.remainingWorkingDays).toBe(2);
    expect(overworkedAlert.isAlertWindow).toBe(true);
    expect(overworkedAlert.status).toBe('overworked');
    expect(overworkedAlert.shouldAlert).toBe(true);
    expect(overworkedAlert.overtimeMonthlyHours).toBe(13.25);

    // Exact norm completed in 3-day window -> no alert
    const completed = evaluateGlobalMonthlyStatus({
      workedHours: 182,
      contractMonthlyHours: 182,
      now: jerusalemDateTimeToDate('2026-10-29', '18:00'),
    });
    expect(completed.status).toBe('completed');
    expect(completed.shouldAlert).toBe(false);

    // Partial DB schedules (e.g., only Sun='morning', Fri='off', Sat='off' saved in DB, Mon-Thu untouched)
    // On Oct 19, 2026 (Monday): should count all Sun-Thu (9 working days left), NOT just Sundays (1 day left)
    const oct19PartialSchedule = evaluateGlobalMonthlyStatus({
      workedHours: 72.1,
      contractMonthlyHours: 182,
      now: jerusalemDateTimeToDate('2026-10-19', '07:12'),
      schedules: [
        { dayOfWeek: 6, shiftType: 'off' },
        { dayOfWeek: 5, shiftType: 'off' },
        { dayOfWeek: 0, shiftType: 'morning' },
      ],
    });
    expect(oct19PartialSchedule.remainingWorkingDays).toBe(9);
    expect(oct19PartialSchedule.isAlertWindow).toBe(false);
    expect(oct19PartialSchedule.status).toBe('in_progress');
    expect(oct19PartialSchedule.shouldAlert).toBe(false);
  });

  it('localizes system GPS notes across Russian, Hebrew, English and Arabic', () => {
    // 1. Arabic strict exit note from user screenshot:
    const arNote = 'غادر الموقع "NaotHaTichon" (GPS صارم، 4638 م)';
    expect(isSystemGpsNote(arNote)).toBe(true);
    expect(localizeSystemNote(arNote, 'ru')).toBe('Покинул объект "NaotHaTichon" (строгий GPS, 4638м)');
    expect(localizeSystemNote(arNote, 'he')).toBe('עזב את האתר "NaotHaTichon" (GPS קפדני, 4638 מ\')');
    expect(localizeSystemNote(arNote, 'en')).toBe('Left work site "NaotHaTichon" (strict GPS, 4638m)');
    expect(localizeSystemNote(arNote, 'ar')).toBe('غادر الموقع "NaotHaTichon" (GPS صارم، 4638 م)');

    // 2. Russian strict exit note without quotes:
    const ruNote = 'Покинул объект (строгий GPS, 1500м)';
    expect(isSystemGpsNote(ruNote)).toBe(true);
    expect(localizeSystemNote(ruNote, 'he')).toBe('עזב את האתר (GPS קפדני, 1500 מ\')');
    expect(localizeSystemNote(ruNote, 'en')).toBe('Left work site (strict GPS, 1500m)');

    // 3. Out-of-zone manual exit notes:
    const outNote = 'Выход вне объекта "Склад" (250м)';
    expect(isSystemGpsNote(outNote)).toBe(true);
    expect(localizeSystemNote(outNote, 'he')).toBe('יציאה מחוץ לאתר "Склад" (250 מ\')');
    expect(localizeSystemNote(outNote, 'en')).toBe('Clock-out outside site "Склад" (250m)');

    // 4. Clock-out without GPS:
    const noGpsNote = 'Выход без GPS (геолокация отключена)';
    expect(isSystemGpsNote(noGpsNote)).toBe(true);
    expect(localizeSystemNote(noGpsNote, 'he')).toBe('יציאה ללא GPS (מיקום כבוי)');
    expect(localizeSystemNote(noGpsNote, 'en')).toBe('Clock-out without GPS (location disabled)');
    expect(localizeSystemNote(noGpsNote, 'ar')).toBe('خروج بدون GPS (الموقع متوقف)');

    // 5. Preserves custom user notes and joins multi-note segments
    const multiNote = `${arNote} • Купил цемент 5 мешков`;
    expect(localizeSystemNote(multiNote, 'ru')).toBe('Покинул объект "NaotHaTichon" (строгий GPS, 4638м) • Купил цемент 5 мешков');

    // 6. Repeat call-out system note localization:
    const calloutNote = 'Повторный вызов (Смена #2)';
    expect(isSystemGpsNote(calloutNote)).toBe(true);
    expect(localizeSystemNote(calloutNote, 'he')).toBe('קריאה חוזרת (משמרת #2)');
    expect(localizeSystemNote(calloutNote, 'en')).toBe('Repeat Call-out (Shift #2)');
    expect(localizeSystemNote(calloutNote, 'ru')).toBe('Повторный вызов (Смена #2)');
  });

  it('records repeat call-out shifts on the same day in separate rows and flags them as call-outs without forcing overtime', () => {
    // Shift #1: 08:00 to 15:00 (7h) -> 7h regular, 0h overtime
    // Shift #2 (Urgent repeat call-out): 19:00 to 22:00 (3h) -> recorded separately as 3h with isCallout = true
    const s1 = {
      clockIn: jerusalemDateTimeToDate('2026-10-05', '08:00'),
      clockOut: jerusalemDateTimeToDate('2026-10-05', '15:00'),
    };
    const s2 = {
      clockIn: jerusalemDateTimeToDate('2026-10-05', '19:00'),
      clockOut: jerusalemDateTimeToDate('2026-10-05', '22:00'),
    };

    const breakdown = calculateDailySessionsBreakdown([s1, s2], false, '22:00', '06:00', '16:00', 9);
    expect(breakdown).toHaveLength(2);

    // Shift #1
    expect(breakdown[0]!.sessionIndex).toBe(1);
    expect(breakdown[0]!.isCallout).toBe(false);
    expect(breakdown[0]!.netHours).toBe(7);
    expect(breakdown[0]!.regularHours).toBe(7);
    expect(breakdown[0]!.overtimeHours).toBe(0);

    // Shift #2 (Call-out)
    expect(breakdown[1]!.sessionIndex).toBe(2);
    expect(breakdown[1]!.isCallout).toBe(true);
    expect(breakdown[1]!.netHours).toBe(3);
    expect(breakdown[1]!.regularHours).toBe(3);
    expect(breakdown[1]!.overtimeHours).toBe(0);
    expect(breakdown[1]!.overtime125Hours).toBe(0);
    expect(breakdown[1]!.overtime150Hours).toBe(0);
  });

  it('enumerates date ranges and localizes leave / training notes', () => {
    expect(enumerateDateRange('2026-11-22', '2026-11-26')).toEqual([
      '2026-11-22',
      '2026-11-23',
      '2026-11-24',
      '2026-11-25',
      '2026-11-26',
    ]);
    expect(enumerateDateRange('2026-11-26', '2026-11-22')).toEqual([]);

    expect(isLeaveEntryType('vacation')).toBe(true);
    expect(isLeaveEntryType('sick')).toBe(true);
    expect(isLeaveEntryType('training')).toBe(true);
    expect(isLeaveEntryType('morning')).toBe(false);

    expect(localizeSystemNote('Отпуск • Ежегодный', 'he')).toBe('חופשה • Ежегодный');
    expect(localizeSystemNote('Больничный', 'en')).toBe('Sick Leave');
    expect(localizeSystemNote('День обучения • Safety', 'he')).toBe('השתלמות • Safety');
    expect(
      localizeSystemNote('Вход в офлайн-зоне (подземный паркинг / слабый сигнал GPS)', 'he')
    ).toBe('כניסה באזור ללא קליטה (חניון תת-קרקעי / אות GPS חלש)');
    expect(localizeSystemNote('Вход в офлайн-зоне (слабый сигнал)', 'he')).toBe(
      'כניסה באזור ללא קליטה (אות חלש)'
    );
    expect(localizeSystemNote('Вход в офлайн-зоне (слабый сигнал)', 'en')).toBe(
      'Offline zone clock-in (weak signal)'
    );
    expect(isSystemGpsNote('Вход в офлайн-зоне (подземный паркинг / слабый сигнал GPS)')).toBe(true);
    expect(isSystemGpsNote('Отпуск')).toBe(true);
    expect(isSystemGpsNote('Просто комментарий')).toBe(false);
  });
});

/**
 * Test suite for stayPricing.js
 * Uses node:assert (zero external dependencies).
 */
import assert from 'node:assert';
import {
    calculateStayPricing,
    generateStayNights,
    parseISODateToUTC,
    normalizeBookingDate
} from './src/utils/stayPricing.js';
import {
    resolveEffectiveRate
} from './src/utils/pricingResolver.js';
import specialPeriodsHandler, {
    validateDailyRates,
    normalizeDailyRates,
    validateSpecialPeriodValues
} from './api/pricing-special-periods.js';

console.log('--- STARTING STAY PRICING TEST SUITE ---');

// ==========================================
// FIXTURES
// ==========================================

// Fixture A: Pure season without any special periods or overrides (November 2028)
// Weekday: 180 €, Weekend: 220 €, Weekly: 900 €, Monthly: 2800 €, min_stay: 2
const fixtureA_season = {
    id: 'season-pure-2028',
    house_id: 'gredos',
    name: 'Temporada Pura Nov-Dic 2028',
    start_date: '2028-11-01',
    end_date: '2028-12-31',
    price_weekday: 180,
    price_weekend: 220,
    price_weekly: 900,
    price_monthly: 2800,
    min_stay: 2
};

// Fixture B: October 2028 Season WITH Special Period 12-15 Oct @ 280 € / night
const fixtureB_season = {
    id: 'season-oct-2028',
    house_id: 'gredos',
    name: 'Temporada Octubre 2028',
    start_date: '2028-10-01',
    end_date: '2028-10-31',
    price_weekday: 180,
    price_weekend: 220,
    price_weekly: 900,
    price_monthly: 2800,
    min_stay: 2
};

const fixtureB_specialPeriod = {
    id: 'sp-pilar-2028',
    house_id: 'gredos',
    name: 'Puente del Pilar',
    start_date: '2028-10-12',
    end_date: '2028-10-15',
    price_per_night: 280,
    min_stay: 3
};

// Fixture C: Override 320 € on 2028-10-13
const fixtureC_calendarSettings = [
    {
        house_id: 'gredos',
        date: '2028-10-13',
        price_override: 320,
        min_stay: null,
        is_blocked: false
    }
];

let testsPassed = 0;
function test(name, fn) {
    try {
        fn();
        testsPassed++;
        console.log(`  ✓ ${name}`);
    } catch (err) {
        console.error(`  ✗ FAIL: ${name}`);
        console.error(err);
        process.exit(1);
    }
}

// ==========================================
// 1. DATE GENERATION & DST TESTS
// ==========================================
test('Date helper: parseISODateToUTC validates valid dates', () => {
    const valid = parseISODateToUTC('2028-10-15');
    assert.strictEqual(valid.getUTCFullYear(), 2028);
    assert.strictEqual(valid.getUTCMonth(), 9); // October = 9
    assert.strictEqual(valid.getUTCDate(), 15);

    assert.strictEqual(parseISODateToUTC('2028-02-31'), null);
    assert.strictEqual(parseISODateToUTC('invalid'), null);
    assert.strictEqual(parseISODateToUTC(null), null);
});

test('Date helper: generateStayNights generates exact [checkIn, checkOut) excluding checkOut', () => {
    const nights = generateStayNights('2028-11-01', '2028-11-04');
    assert.deepStrictEqual(nights, ['2028-11-01', '2028-11-02', '2028-11-03']);
    assert.strictEqual(nights.length, 3);
});

test('Date helper: Daylight Saving Time (DST) crossing does not alter night count', () => {
    // Oct 29 2028 is the European daylight saving change (25h day)
    const nights = generateStayNights('2028-10-27', '2028-10-30');
    assert.strictEqual(nights.length, 3);
    assert.deepStrictEqual(nights, ['2028-10-27', '2028-10-28', '2028-10-29']);
});

test('Date helper: checkIn >= checkOut returns null', () => {
    assert.strictEqual(generateStayNights('2028-11-05', '2028-11-05'), null);
    assert.strictEqual(generateStayNights('2028-11-06', '2028-11-05'), null);
});

// ==========================================
// 2. DEFENSIVE GUARDS & INVALID DATA
// ==========================================
test('Guards: missing houseId or empty input rejects cleanly', () => {
    const res1 = calculateStayPricing({});
    assert.strictEqual(res1.isEligible, false);
    assert.deepStrictEqual(res1.reasons, ['MISSING_HOUSE_ID']);
    assert.strictEqual(res1.totalPrice, null);
    assert.strictEqual(res1.breakdown.dailySum, null);

    const res2 = calculateStayPricing({ houseId: 'gredos', checkIn: '2028-11-05', checkOut: '2028-11-01' });
    assert.strictEqual(res2.isEligible, false);
    assert.deepStrictEqual(res2.reasons, ['INVALID_DATE_RANGE']);
    assert.strictEqual(res2.breakdown.dailySum, null);
});

// ==========================================
// 3. DURATION MATRIX TESTS (FIXTURE A: PURE SEASON)
// ==========================================

// 1 Night: 2028-11-01 (Wednesday) -> Below min_stay (2)
test('Duration 1 night: min_stay not met (1 night, required 2)', () => {
    const res = calculateStayPricing({
        houseId: 'gredos',
        checkIn: '2028-11-01',
        checkOut: '2028-11-02',
        pricingSeasons: [fixtureA_season]
    });
    assert.strictEqual(res.isEligible, false);
    assert.deepStrictEqual(res.reasons, ['MIN_STAY_NOT_MET']);
    assert.strictEqual(res.nightsCount, 1);
    assert.strictEqual(res.totalPrice, null);
    assert.strictEqual(res.minStayRequired, 2);
});

// 2 Nights: 2028-11-01 to 2028-11-03 (Wed, Thu) -> Daily sum 180 + 180 = 360 €
test('Duration 2 nights: eligible, daily sum (2 weekdays = 360 €)', () => {
    const res = calculateStayPricing({
        houseId: 'gredos',
        checkIn: '2028-11-01',
        checkOut: '2028-11-03',
        pricingSeasons: [fixtureA_season]
    });
    assert.strictEqual(res.isEligible, true);
    assert.strictEqual(res.nightsCount, 2);
    assert.strictEqual(res.totalPrice, 360);
    assert.strictEqual(res.pricingMethod, 'daily');
});

// 5 Nights: 2028-11-01 to 2028-11-06 (Wed, Thu, Fri, Sat, Sun) -> 3 weekdays (180) + 2 weekends (220) = 540 + 440 = 980 €
test('Duration 5 nights: eligible, daily sum (3 weekdays + 2 weekends = 980 €)', () => {
    const res = calculateStayPricing({
        houseId: 'gredos',
        checkIn: '2028-11-01',
        checkOut: '2028-11-06',
        pricingSeasons: [fixtureA_season]
    });
    assert.strictEqual(res.isEligible, true);
    assert.strictEqual(res.nightsCount, 5);
    assert.strictEqual(res.totalPrice, 980);
    assert.strictEqual(res.pricingMethod, 'daily');
});

// 6 Nights: 2028-11-01 to 2028-11-07 (Wed to Tue: 4 weekdays 180 + 2 weekends 220 = 1160 € daily)
// Reglas P7-E2C.7: weekly_package = 900 €
test('Duration 6 nights: eligible, weekly_package (900 €)', () => {
    const res = calculateStayPricing({
        houseId: 'gredos',
        checkIn: '2028-11-01',
        checkOut: '2028-11-07',
        pricingSeasons: [fixtureA_season]
    });
    assert.strictEqual(res.isEligible, true);
    assert.strictEqual(res.nightsCount, 6);
    assert.strictEqual(res.totalPrice, 900);
    assert.strictEqual(res.pricingMethod, 'weekly_package');
    assert.strictEqual(res.breakdown.packageBreakdown.packageType, 'weekly');
    assert.strictEqual(res.breakdown.packageBreakdown.weeklyPrice, 900);
    assert.strictEqual(res.breakdown.dailySum, 1160);
});

// 7 Nights: 2028-11-01 to 2028-11-08 (7 nights)
// Reglas P7-E2C.7: (900 / 6) * 7 = 150 * 7 = 1050 €
test('Duration 7 nights: eligible, weekly_prorated ((900/6)*7 = 1050 €)', () => {
    const res = calculateStayPricing({
        houseId: 'gredos',
        checkIn: '2028-11-01',
        checkOut: '2028-11-08',
        pricingSeasons: [fixtureA_season]
    });
    assert.strictEqual(res.isEligible, true);
    assert.strictEqual(res.nightsCount, 7);
    assert.strictEqual(res.totalPrice, 1050);
    assert.strictEqual(res.pricingMethod, 'weekly_prorated');
    assert.strictEqual(res.breakdown.packageBreakdown.weeklyPrice, 900);
});

// 11 Nights: 2028-11-01 to 2028-11-12 (11 nights)
// Reglas P7-E2C.7: (900 / 6) * 11 = 150 * 11 = 1650 €
test('Duration 11 nights: eligible, weekly_prorated ((900/6)*11 = 1650 €)', () => {
    const res = calculateStayPricing({
        houseId: 'gredos',
        checkIn: '2028-11-01',
        checkOut: '2028-11-12',
        pricingSeasons: [fixtureA_season]
    });
    assert.strictEqual(res.isEligible, true);
    assert.strictEqual(res.nightsCount, 11);
    assert.strictEqual(res.totalPrice, 1650);
    assert.strictEqual(res.pricingMethod, 'weekly_prorated');
});

// 12 Nights: 2028-11-01 to 2028-11-13 (12 nights)
// Reglas P7-E2C.7: (900 / 6) * 12 = 150 * 12 = 1800 €
test('Duration 12 nights: eligible, weekly_prorated ((900/6)*12 = 1800 €)', () => {
    const res = calculateStayPricing({
        houseId: 'gredos',
        checkIn: '2028-11-01',
        checkOut: '2028-11-13',
        pricingSeasons: [fixtureA_season]
    });
    assert.strictEqual(res.isEligible, true);
    assert.strictEqual(res.nightsCount, 12);
    assert.strictEqual(res.totalPrice, 1800);
    assert.strictEqual(res.pricingMethod, 'weekly_prorated');
});

// 13 Nights: 2028-11-01 to 2028-11-14 (13 nights)
// Reglas P7-E2C.7: (900 / 6) * 13 = 150 * 13 = 1950 €
test('Duration 13 nights: eligible, weekly_prorated ((900/6)*13 = 1950 €)', () => {
    const res = calculateStayPricing({
        houseId: 'gredos',
        checkIn: '2028-11-01',
        checkOut: '2028-11-14',
        pricingSeasons: [fixtureA_season]
    });
    assert.strictEqual(res.isEligible, true);
    assert.strictEqual(res.nightsCount, 13);
    assert.strictEqual(res.totalPrice, 1950);
    assert.strictEqual(res.pricingMethod, 'weekly_prorated');
});

// 27 Nights: 2028-11-01 to 2028-11-28 (27 nights)
// Reglas P7-E2C.7: (900 / 6) * 27 = 150 * 27 = 4050 €
test('Duration 27 nights: eligible, weekly_prorated ((900/6)*27 = 4050 €)', () => {
    const res = calculateStayPricing({
        houseId: 'gredos',
        checkIn: '2028-11-01',
        checkOut: '2028-11-28',
        pricingSeasons: [fixtureA_season]
    });
    assert.strictEqual(res.isEligible, true);
    assert.strictEqual(res.nightsCount, 27);
    assert.strictEqual(res.totalPrice, 4050);
    assert.strictEqual(res.pricingMethod, 'weekly_prorated');
});

// 28 Nights: 2028-11-01 to 2028-11-29 (28 nights)
// Reglas P7-E2C.7: monthly_package = 2800 €
test('Duration 28 nights: eligible, monthly_package (1 monthly pack = 2800 €)', () => {
    const res = calculateStayPricing({
        houseId: 'gredos',
        checkIn: '2028-11-01',
        checkOut: '2028-11-29',
        pricingSeasons: [fixtureA_season]
    });
    assert.strictEqual(res.isEligible, true);
    assert.strictEqual(res.nightsCount, 28);
    assert.strictEqual(res.totalPrice, 2800);
    assert.strictEqual(res.pricingMethod, 'monthly_package');
    assert.strictEqual(res.breakdown.packageBreakdown.packageType, 'monthly');
    assert.strictEqual(res.breakdown.packageBreakdown.monthlyPrice, 2800);
});

// 29 Nights: 2028-11-01 to 2028-11-30 (29 nights)
// Reglas P7-E2C.7: 2800 + (2800 / 28) * 1 = 2900 €
test('Duration 29 nights: eligible, monthly_prorated (2800 + 100 = 2900 €)', () => {
    const res = calculateStayPricing({
        houseId: 'gredos',
        checkIn: '2028-11-01',
        checkOut: '2028-11-30',
        pricingSeasons: [fixtureA_season]
    });
    assert.strictEqual(res.isEligible, true);
    assert.strictEqual(res.nightsCount, 29);
    assert.strictEqual(res.totalPrice, 2900);
    assert.strictEqual(res.pricingMethod, 'monthly_prorated');
});

// 30 Nights: 2028-11-01 to 2028-12-01 (30 nights)
// Reglas P7-E2C.7: 2800 + (2800 / 28) * 2 = 3000 €
test('Duration 30 nights: eligible, monthly_prorated (2800 + 200 = 3000 €)', () => {
    const res = calculateStayPricing({
        houseId: 'gredos',
        checkIn: '2028-11-01',
        checkOut: '2028-12-01',
        pricingSeasons: [fixtureA_season]
    });
    assert.strictEqual(res.isEligible, true);
    assert.strictEqual(res.nightsCount, 30);
    assert.strictEqual(res.totalPrice, 3000);
    assert.strictEqual(res.pricingMethod, 'monthly_prorated');
});

// ==========================================
// 4. SPECIAL PERIODS & MANUAL OVERRIDES (FIXTURE B & C)
// ==========================================
test('Special Period: Puente del Pilar 12-15 Oct @ 280 € forces daily sum, no packages', () => {
    const res = calculateStayPricing({
        houseId: 'gredos',
        checkIn: '2028-10-12',
        checkOut: '2028-10-16', // 4 nights: 12, 13, 14, 15
        pricingSeasons: [fixtureB_season],
        pricingSpecialPeriods: [fixtureB_specialPeriod]
    });
    assert.strictEqual(res.isEligible, true);
    assert.strictEqual(res.nightsCount, 4);
    assert.strictEqual(res.hasSpecialPeriod, true);
    assert.strictEqual(res.pricingMethod, 'daily');
    // 4 nights * 280 = 1120 €
    assert.strictEqual(res.totalPrice, 1120);
    assert.strictEqual(res.minStayRequired, 3);
});

test('Special Period + Manual Override 320 € on 13/10: daily sum reflects override', () => {
    const res = calculateStayPricing({
        houseId: 'gredos',
        checkIn: '2028-10-12',
        checkOut: '2028-10-16', // 4 nights: 12 (280), 13 (320), 14 (280), 15 (280)
        pricingSeasons: [fixtureB_season],
        pricingSpecialPeriods: [fixtureB_specialPeriod],
        calendarSettings: fixtureC_calendarSettings
    });
    assert.strictEqual(res.isEligible, true);
    assert.strictEqual(res.hasSpecialPeriod, true);
    assert.strictEqual(res.hasManualOverride, true);
    assert.strictEqual(res.pricingMethod, 'daily');
    // 280 + 320 + 280 + 280 = 1160 €
    assert.strictEqual(res.totalPrice, 1160);
});

test('October 6 nights overlapping Pilar: applies weekly package under P7-E2C.7', () => {
    // 2028-10-11 to 2028-10-17: 6 nights, includes Oct 12, 13, 14, 15 (Special Period)
    // Under P7-E2C.7: Special periods do NOT deactivate packages! Applies weekly package (900 €).
    const res = calculateStayPricing({
        houseId: 'gredos',
        checkIn: '2028-10-11',
        checkOut: '2028-10-17',
        pricingSeasons: [fixtureB_season],
        pricingSpecialPeriods: [fixtureB_specialPeriod]
    });
    assert.strictEqual(res.isEligible, true);
    assert.strictEqual(res.nightsCount, 6);
    assert.strictEqual(res.hasSpecialPeriod, true);
    assert.strictEqual(res.pricingMethod, 'weekly_package');
    assert.strictEqual(res.totalPrice, 900);
    assert.strictEqual(res.breakdown.dailySum, 1480);
});

// ==========================================
// 5. BLOCKADES & OCCUPANCY
// ==========================================
test('Blockade: night blocked rejects stay with BLOCKED_DATES', () => {
    const calendarSettings = [{
        house_id: 'gredos',
        date: '2028-11-03',
        is_blocked: true
    }];
    const res = calculateStayPricing({
        houseId: 'gredos',
        checkIn: '2028-11-01',
        checkOut: '2028-11-05',
        pricingSeasons: [fixtureA_season],
        calendarSettings
    });
    assert.strictEqual(res.isEligible, false);
    assert.ok(res.reasons.includes('BLOCKED_DATES'));
    assert.strictEqual(res.totalPrice, null);
});

test('Occupancy: night overlapping confirmed booking rejects with OCCUPIED_DATES', () => {
    const bookings = [{
        houseId: 'gredos',
        checkIn: '2028-11-03',
        checkOut: '2028-11-06',
        status: 'confirmed'
    }];
    const res = calculateStayPricing({
        houseId: 'gredos',
        checkIn: '2028-11-01',
        checkOut: '2028-11-05',
        pricingSeasons: [fixtureA_season],
        bookings
    });
    assert.strictEqual(res.isEligible, false);
    assert.ok(res.reasons.includes('OCCUPIED_DATES'));
    assert.strictEqual(res.totalPrice, null);
});

test('CheckOut on same day as another booking checkIn: ALLOWED (no night collision)', () => {
    // Current guest checks out on 2028-11-05. Other guest checks in on 2028-11-05.
    const bookings = [{
        houseId: 'gredos',
        checkIn: '2028-11-05',
        checkOut: '2028-11-08',
        status: 'confirmed'
    }];
    const res = calculateStayPricing({
        houseId: 'gredos',
        checkIn: '2028-11-01',
        checkOut: '2028-11-05', // 4 nights: 1, 2, 3, 4
        pricingSeasons: [fixtureA_season],
        bookings
    });
    assert.strictEqual(res.isEligible, true);
    assert.strictEqual(res.nightsCount, 4);
});

test('CheckOut on a blocked date: ALLOWED (checkOut morning is not a slept night)', () => {
    const calendarSettings = [{
        house_id: 'gredos',
        date: '2028-11-05',
        is_blocked: true
    }];
    const res = calculateStayPricing({
        houseId: 'gredos',
        checkIn: '2028-11-01',
        checkOut: '2028-11-05', // 4 nights: 1, 2, 3, 4
        pricingSeasons: [fixtureA_season],
        calendarSettings
    });
    assert.strictEqual(res.isEligible, true);
    assert.strictEqual(res.nightsCount, 4);
});

// ==========================================
// 6. SEASON COVERAGE & CROSS-SEASON
// ==========================================
test('Out of season: date outside season rejects with OUT_OF_SEASON even with manual override', () => {
    // Season ends 2028-12-31. Stay extends to 2029-01-02.
    const calendarSettings = [{
        house_id: 'gredos',
        date: '2029-01-01',
        price_override: 200
    }];
    const res = calculateStayPricing({
        houseId: 'gredos',
        checkIn: '2028-12-30',
        checkOut: '2029-01-02',
        pricingSeasons: [fixtureA_season],
        calendarSettings
    });
    assert.strictEqual(res.isEligible, false);
    assert.ok(res.reasons.includes('OUT_OF_SEASON'));
    assert.strictEqual(res.totalPrice, null);
});

test('Cross-season contiguous: eligible with daily sum, isCrossSeason=true, no packages', () => {
    const season1 = {
        id: 's1',
        house_id: 'gredos',
        start_date: '2028-11-01',
        end_date: '2028-11-15',
        price_weekday: 180,
        price_weekend: 200,
        price_weekly: 800,
        min_stay: 2
    };
    const season2 = {
        id: 's2',
        house_id: 'gredos',
        start_date: '2028-11-16',
        end_date: '2028-11-30',
        price_weekday: 190,
        price_weekend: 210,
        price_weekly: 850,
        min_stay: 2
    };
    // Stay from Nov 14 to Nov 18 (4 nights: 14, 15 in s1; 16, 17 in s2)
    const res = calculateStayPricing({
        houseId: 'gredos',
        checkIn: '2028-11-14',
        checkOut: '2028-11-18',
        pricingSeasons: [season1, season2]
    });
    assert.strictEqual(res.isEligible, true);
    assert.strictEqual(res.isCrossSeason, true);
    assert.strictEqual(res.pricingMethod, 'daily');
});

test('Cross-season with gap: rejects with OUT_OF_SEASON for uncovered dates in gap', () => {
    const season1 = {
        id: 's1',
        house_id: 'gredos',
        start_date: '2028-11-01',
        end_date: '2028-11-10',
        price_weekday: 180,
        price_weekend: 200,
        min_stay: 2
    };
    const season2 = {
        id: 's2',
        house_id: 'gredos',
        start_date: '2028-11-15',
        end_date: '2028-11-30',
        price_weekday: 190,
        price_weekend: 210,
        min_stay: 2
    };
    // Stay from Nov 08 to Nov 18 (covers Nov 11-14 which has no season)
    const res = calculateStayPricing({
        houseId: 'gredos',
        checkIn: '2028-11-08',
        checkOut: '2028-11-18',
        pricingSeasons: [season1, season2]
    });
    assert.strictEqual(res.isEligible, false);
    assert.ok(res.reasons.includes('OUT_OF_SEASON'));
});

// ==========================================
// 7. EDGE CASES & FLOATING POINT PRECISION
// ==========================================
test('P7-E2C.7: Configured package rate applies directly without algorithm substitution', () => {
    // Fictitious season where weekly package is 1500 €, but daily rates are 100 €
    // Under P7-E2C.7: The application calculates directly without automatic algorithm substitution
    const cheapDailySeason = {
        id: 's-cheap',
        house_id: 'gredos',
        start_date: '2028-11-01',
        end_date: '2028-11-30',
        price_weekday: 100,
        price_weekend: 100,
        price_weekly: 1500, // expensive package
        min_stay: 2
    };
    const res = calculateStayPricing({
        houseId: 'gredos',
        checkIn: '2028-11-01',
        checkOut: '2028-11-07', // 6 nights
        pricingSeasons: [cheapDailySeason]
    });
    assert.strictEqual(res.isEligible, true);
    assert.strictEqual(res.totalPrice, 1500); // 1500 € package directly
    assert.strictEqual(res.pricingMethod, 'weekly_package');
});

test('Decimal rates: cents precision handles decimals without float drift', () => {
    const decimalSeason = {
        id: 's-dec',
        house_id: 'gredos',
        start_date: '2028-11-01',
        end_date: '2028-11-30',
        price_weekday: 180.25,
        price_weekend: 220.50,
        price_weekly: 900.75,
        min_stay: 2
    };
    // 2 weekdays: 180.25 + 180.25 = 360.50 €
    const res = calculateStayPricing({
        houseId: 'gredos',
        checkIn: '2028-11-01',
        checkOut: '2028-11-03',
        pricingSeasons: [decimalSeason]
    });
    assert.strictEqual(res.isEligible, true);
    assert.strictEqual(res.totalPrice, 360.50);
});

// ==========================================
// 8. P5-D HARDENING TESTS (BOOKING TIMESTAMPS, EXCLUDE ID, CAMELCASE, PARTIAL SUM)
// ==========================================

test('P5-D (A): normalizeBookingDate admits valid YYYY-MM-DD and valid ISO timestamps', () => {
    assert.strictEqual(normalizeBookingDate('2028-11-03'), '2028-11-03');
    assert.strictEqual(normalizeBookingDate('2028-11-03T15:00:00Z'), '2028-11-03');
    assert.strictEqual(normalizeBookingDate('2028-11-03T15:00:00.000Z'), '2028-11-03');
    assert.strictEqual(normalizeBookingDate('2028-11-03T14:30:00+02:00'), '2028-11-03');
    assert.strictEqual(normalizeBookingDate('2028-11-03T00:00'), '2028-11-03');
});

test('P5-D (A): normalizeBookingDate rejects invalid dates and arbitrary strings (no blind slice)', () => {
    assert.strictEqual(normalizeBookingDate('2028-11-03-basura'), null);
    assert.strictEqual(normalizeBookingDate('2028-11-03_extra_text'), null);
    assert.strictEqual(normalizeBookingDate('2028-02-30T10:00:00Z'), null);
    assert.strictEqual(normalizeBookingDate('2027-02-29'), null); // 2027 not leap year
    assert.strictEqual(normalizeBookingDate('2028-11-03T25:00:00Z'), null);
    assert.strictEqual(normalizeBookingDate('2028-11-03T12:60:00Z'), null);
    assert.strictEqual(normalizeBookingDate('invalid'), null);
    assert.strictEqual(normalizeBookingDate(12345), null);
});

test('P5-D (A): Occupancy detects bookings with valid ISO timestamps on first and middle nights', () => {
    const bookings = [{
        id: 'b-iso-1',
        house_id: 'gredos',
        check_in: '2028-11-03T15:00:00.000Z',
        check_out: '2028-11-06T11:00:00.000Z'
    }];
    // Attempting to book 2028-11-03 to 2028-11-05 (overlaps night of Nov 3 and Nov 4)
    const res = calculateStayPricing({
        houseId: 'gredos',
        checkIn: '2028-11-03',
        checkOut: '2028-11-05',
        pricingSeasons: [fixtureA_season],
        bookings
    });
    assert.strictEqual(res.isEligible, false);
    assert.ok(res.reasons.includes('OCCUPIED_DATES'));
    assert.strictEqual(res.breakdown.nights[0].isOccupied, true);
    assert.strictEqual(res.breakdown.nights[1].isOccupied, true);
});

test('P5-D (B): excludeBookingId excludes own booking when editing dates', () => {
    const existingBooking = {
        id: 'booking-edit-123',
        houseId: 'gredos',
        checkIn: '2028-11-01',
        checkOut: '2028-11-04'
    };
    // Extending own booking from Nov 4 to Nov 5
    const res = calculateStayPricing({
        houseId: 'gredos',
        checkIn: '2028-11-01',
        checkOut: '2028-11-05',
        pricingSeasons: [fixtureA_season],
        bookings: [existingBooking],
        excludeBookingId: 'booking-edit-123'
    });
    assert.strictEqual(res.isEligible, true);
    assert.strictEqual(res.nightsCount, 4);
    assert.strictEqual(res.totalPrice, 800); // Nov 1(Wed:180) + Nov 2(Thu:180) + Nov 3(Fri:220) + Nov 4(Sat:220) = 800
});

test('P5-D (B): excludeBookingId does NOT exclude other overlapping bookings', () => {
    const ownBooking = {
        id: 'booking-edit-123',
        houseId: 'gredos',
        checkIn: '2028-11-01',
        checkOut: '2028-11-04'
    };
    const otherBooking = {
        id: 'booking-other-999',
        houseId: 'gredos',
        checkIn: '2028-11-04',
        checkOut: '2028-11-07'
    };
    // Trying to extend own booking to Nov 5, colliding with otherBooking on night of Nov 4
    const res = calculateStayPricing({
        houseId: 'gredos',
        checkIn: '2028-11-01',
        checkOut: '2028-11-05',
        pricingSeasons: [fixtureA_season],
        bookings: [ownBooking, otherBooking],
        excludeBookingId: 'booking-edit-123'
    });
    assert.strictEqual(res.isEligible, false);
    assert.ok(res.reasons.includes('OCCUPIED_DATES'));
    assert.strictEqual(res.breakdown.nights[3].date, '2028-11-04');
    assert.strictEqual(res.breakdown.nights[3].isOccupied, true);
});

test('P5-D (C): camelCase houseId in seasons, special periods, and calendarSettings is supported cleanly', () => {
    const camelSeasons = [{
        id: 's-camel',
        houseId: 'gredos',
        start_date: '2028-11-01',
        end_date: '2028-11-30',
        price_weekday: 180,
        price_weekend: 220,
        price_weekly: 900,
        min_stay: 2
    }];
    const camelSpecial = [{
        id: 'sp-camel',
        houseId: 'gredos',
        name: 'Especial Camel',
        start_date: '2028-11-10',
        end_date: '2028-11-12',
        price_per_night: 260,
        min_stay: 2
    }];
    const camelSettings = [{
        houseId: 'gredos',
        date: '2028-11-11',
        price_override: 310,
        is_blocked: false
    }];

    const res = calculateStayPricing({
        houseId: 'gredos',
        checkIn: '2028-11-10',
        checkOut: '2028-11-12', // 2 nights: Nov 10 (260 special), Nov 11 (310 manual override)
        pricingSeasons: camelSeasons,
        pricingSpecialPeriods: camelSpecial,
        calendarSettings: camelSettings
    });
    assert.strictEqual(res.isEligible, true);
    assert.strictEqual(res.hasSpecialPeriod, true);
    assert.strictEqual(res.hasManualOverride, true);
    assert.strictEqual(res.totalPrice, 570);
});

test('P5-D (C): Records belonging to another house (valles) never affect target house (gredos)', () => {
    const vallesSeason = {
        id: 's-valles',
        houseId: 'valles',
        start_date: '2028-11-01',
        end_date: '2028-11-30',
        price_weekday: 500,
        price_weekend: 600,
        min_stay: 5
    };
    const vallesBlock = {
        houseId: 'valles',
        date: '2028-11-02',
        is_blocked: true,
        price_override: 999
    };
    const vallesBooking = {
        id: 'b-valles',
        houseId: 'valles',
        checkIn: '2028-11-01',
        checkOut: '2028-11-05'
    };
    const vallesHouseObj = {
        houseId: 'valles',
        price_night: 888
    };

    const res = calculateStayPricing({
        houseId: 'gredos',
        checkIn: '2028-11-01',
        checkOut: '2028-11-03', // 2 weekdays in Gredos @ 180 = 360 €
        house: vallesHouseObj,
        pricingSeasons: [vallesSeason, fixtureA_season],
        calendarSettings: [vallesBlock],
        bookings: [vallesBooking]
    });
    assert.strictEqual(res.isEligible, true);
    assert.strictEqual(res.totalPrice, 360);
    assert.strictEqual(res.minStayRequired, 2);
});

test('P5-D (D): Partial stay out of season returns null for both totalPrice and breakdown.dailySum', () => {
    // 2028-12-30 and 2028-12-31 are in fixtureA_season, 2029-01-01 is out of season
    const res = calculateStayPricing({
        houseId: 'gredos',
        checkIn: '2028-12-30',
        checkOut: '2029-01-02',
        pricingSeasons: [fixtureA_season]
    });
    assert.strictEqual(res.isEligible, false);
    assert.ok(res.reasons.includes('OUT_OF_SEASON'));
    assert.strictEqual(res.totalPrice, null);
    assert.strictEqual(res.breakdown.dailySum, null);
    // Diagnostic nights are still preserved
    assert.strictEqual(res.breakdown.nights.length, 3);
    assert.strictEqual(res.breakdown.nights[0].hasSeason, true);
    assert.strictEqual(res.breakdown.nights[1].hasSeason, true);
    assert.strictEqual(res.breakdown.nights[2].hasSeason, false);
});

// ==========================================
// 11. P7-C2 — SPECIAL PERIODS WITH DAILY RATES (resolveEffectiveRate & calculateStayPricing)
// ==========================================

test('P7-C2 (1): Legacy special period without daily_rates (null / undefined) maintains 100% existing behavior', () => {
    const legacySpecialNull = {
        id: 'sp-legacy-null',
        house_id: 'gredos',
        name: 'Navidad Clásica',
        start_date: '2028-12-22',
        end_date: '2028-12-26',
        price_per_night: 310,
        min_stay: 4,
        daily_rates: null
    };
    const legacySpecialUndefined = {
        id: 'sp-legacy-undef',
        house_id: 'gredos',
        name: 'Nochevieja Clásica',
        start_date: '2028-12-29',
        end_date: '2029-01-02',
        price_per_night: 350,
        min_stay: 3
    };

    const rateNull = resolveEffectiveRate({
        dateStr: '2028-12-24',
        houseId: 'gredos',
        pricingSeasons: [fixtureA_season],
        pricingSpecialPeriods: [legacySpecialNull]
    });
    assert.strictEqual(rateNull.price, 310);
    assert.strictEqual(rateNull.minStay, 4);
    assert.strictEqual(rateNull.source, 'special');
    assert.strictEqual(rateNull.label, 'Navidad Clásica');

    const rateUndef = resolveEffectiveRate({
        dateStr: '2028-12-30',
        houseId: 'gredos',
        pricingSeasons: [fixtureA_season],
        pricingSpecialPeriods: [legacySpecialUndefined]
    });
    assert.strictEqual(rateUndef.price, 350);
    assert.strictEqual(rateUndef.minStay, 3);
    assert.strictEqual(rateUndef.source, 'special');
    assert.strictEqual(rateUndef.label, 'Nochevieja Clásica');
});

test('P7-C2 (2): Special period with different daily prices in daily_rates resolves each day accurately', () => {
    const specialWithDailyPrices = {
        id: 'sp-navidad-daily',
        house_id: 'gredos',
        name: 'Navidad Variable',
        start_date: '2028-12-22',
        end_date: '2028-12-25',
        price_per_night: 280,
        min_stay: 3,
        daily_rates: {
            '2028-12-22': { price: 290, min_stay: 3 },
            '2028-12-23': { price: 320, min_stay: 3 },
            '2028-12-24': { price: 380, min_stay: 3 },
            '2028-12-25': { price: 260, min_stay: 3 }
        }
    };

    const r22 = resolveEffectiveRate({
        dateStr: '2028-12-22',
        houseId: 'gredos',
        pricingSeasons: [fixtureA_season],
        pricingSpecialPeriods: [specialWithDailyPrices]
    });
    const r24 = resolveEffectiveRate({
        dateStr: '2028-12-24',
        houseId: 'gredos',
        pricingSeasons: [fixtureA_season],
        pricingSpecialPeriods: [specialWithDailyPrices]
    });
    const r25 = resolveEffectiveRate({
        dateStr: '2028-12-25',
        houseId: 'gredos',
        pricingSeasons: [fixtureA_season],
        pricingSpecialPeriods: [specialWithDailyPrices]
    });

    assert.strictEqual(r22.price, 290);
    assert.strictEqual(r22.source, 'special');
    assert.strictEqual(r22.label, 'Navidad Variable');

    assert.strictEqual(r24.price, 380);
    assert.strictEqual(r24.source, 'special');
    assert.strictEqual(r24.label, 'Navidad Variable');

    assert.strictEqual(r25.price, 260);
    assert.strictEqual(r25.source, 'special');
    assert.strictEqual(r25.label, 'Navidad Variable');
});

test('P7-C2 (3): Special period with different daily min_stay in daily_rates resolves daily and stay minStayRequired', () => {
    const specialWithDailyMinStay = {
        id: 'sp-puente-minstay',
        house_id: 'gredos',
        name: 'Semana Santa Variable',
        start_date: '2028-11-10',
        end_date: '2028-11-14',
        price_per_night: 260,
        min_stay: 2,
        daily_rates: {
            '2028-11-10': { price: 270, min_stay: 3 },
            '2028-11-11': { price: 300, min_stay: 4 },
            '2028-11-12': { price: 300, min_stay: 4 },
            '2028-11-13': { price: 240, min_stay: 2 },
            '2028-11-14': { price: 240, min_stay: 2 }
        }
    };

    const r10 = resolveEffectiveRate({
        dateStr: '2028-11-10',
        houseId: 'gredos',
        pricingSeasons: [fixtureA_season],
        pricingSpecialPeriods: [specialWithDailyMinStay]
    });
    const r11 = resolveEffectiveRate({
        dateStr: '2028-11-11',
        houseId: 'gredos',
        pricingSeasons: [fixtureA_season],
        pricingSpecialPeriods: [specialWithDailyMinStay]
    });
    const r13 = resolveEffectiveRate({
        dateStr: '2028-11-13',
        houseId: 'gredos',
        pricingSeasons: [fixtureA_season],
        pricingSpecialPeriods: [specialWithDailyMinStay]
    });

    assert.strictEqual(r10.minStay, 3);
    assert.strictEqual(r11.minStay, 4);
    assert.strictEqual(r13.minStay, 2);

    // Stay covering 10, 11, 12 (3 nights) requires min_stay = max(3, 4, 4) = 4 -> MIN_STAY_NOT_MET
    const stayShort = calculateStayPricing({
        houseId: 'gredos',
        checkIn: '2028-11-10',
        checkOut: '2028-11-13',
        pricingSeasons: [fixtureA_season],
        pricingSpecialPeriods: [specialWithDailyMinStay]
    });
    assert.strictEqual(stayShort.isEligible, false);
    assert.strictEqual(stayShort.minStayRequired, 4);
    assert.ok(stayShort.reasons.includes('MIN_STAY_NOT_MET'));

    // Stay covering 13, 14 (2 nights) requires min_stay = max(2, 2) = 2 -> eligible! (240 + 240 = 480)
    const stayLate = calculateStayPricing({
        houseId: 'gredos',
        checkIn: '2028-11-13',
        checkOut: '2028-11-15',
        pricingSeasons: [fixtureA_season],
        pricingSpecialPeriods: [specialWithDailyMinStay]
    });
    assert.strictEqual(stayLate.isEligible, true);
    assert.strictEqual(stayLate.minStayRequired, 2);
    assert.strictEqual(stayLate.totalPrice, 480);
});

test('P7-C2 (4): Manual override in calendar_settings takes strict priority over special period daily_rates', () => {
    const specialPeriod = {
        id: 'sp-override-test',
        house_id: 'gredos',
        name: 'Puente Diciembre',
        start_date: '2028-12-05',
        end_date: '2028-12-09',
        price_per_night: 270,
        min_stay: 3,
        daily_rates: {
            '2028-12-06': { price: 310, min_stay: 3 },
            '2028-12-07': { price: 310, min_stay: 3 }
        }
    };
    const manualSetting = {
        house_id: 'gredos',
        date: '2028-12-06',
        price_override: 425,
        min_stay: 5,
        is_blocked: false
    };

    const r06 = resolveEffectiveRate({
        dateStr: '2028-12-06',
        houseId: 'gredos',
        pricingSeasons: [fixtureA_season],
        pricingSpecialPeriods: [specialPeriod],
        calendarSettings: [manualSetting]
    });
    assert.strictEqual(r06.price, 425);
    assert.strictEqual(r06.minStay, 5); // max(ruleMinStay 3, settingMinStay 5)
    assert.strictEqual(r06.source, 'manual');
    assert.strictEqual(r06.label, 'Manual');
    assert.strictEqual(r06.hasOverride, true);

    // Adjacent day without manual override uses daily_rates
    const r07 = resolveEffectiveRate({
        dateStr: '2028-12-07',
        houseId: 'gredos',
        pricingSeasons: [fixtureA_season],
        pricingSpecialPeriods: [specialPeriod],
        calendarSettings: [manualSetting]
    });
    assert.strictEqual(r07.price, 310);
    assert.strictEqual(r07.minStay, 3);
    assert.strictEqual(r07.source, 'special');
    assert.strictEqual(r07.label, 'Puente Diciembre');
});

test('P7-C2 (5): Stay spanning multiple nights with different daily_rates prices resolves daily_sum and applies weekly package under P7-E2C.7', () => {
    const specialNavidad = {
        id: 'sp-navidad-var',
        house_id: 'gredos',
        name: 'Navidad Variable',
        start_date: '2028-12-23',
        end_date: '2028-12-26',
        price_per_night: 260,
        min_stay: 3,
        daily_rates: {
            '2028-12-23': { price: 280, min_stay: 3 },
            '2028-12-24': { price: 350, min_stay: 3 },
            '2028-12-25': { price: 300, min_stay: 3 },
            '2028-12-26': { price: 240, min_stay: 2 }
        }
    };

    // 6-night stay: 2028-12-22 (Fri, season weekend 220) + 23..26 (special: 280+350+300+240 = 1170) + 27 (Wed, season weekday 180)
    // Total dailySum = 220 + 1170 + 180 = 1570 €.
    // Under P7-E2C.7: Special periods do NOT deactivate packages! Applies weekly package (900 €) and retains dailySum (1570 €).
    const res = calculateStayPricing({
        houseId: 'gredos',
        checkIn: '2028-12-22',
        checkOut: '2028-12-28',
        pricingSeasons: [fixtureA_season],
        pricingSpecialPeriods: [specialNavidad]
    });

    assert.strictEqual(res.isEligible, true);
    assert.strictEqual(res.nightsCount, 6);
    assert.strictEqual(res.pricingMethod, 'weekly_package');
    assert.strictEqual(res.minStayRequired, 3);
    assert.strictEqual(res.totalPrice, 900);
    assert.strictEqual(res.breakdown.dailySum, 1570);
    assert.strictEqual(res.breakdown.packageBreakdown.weeklyPrice, 900);
});

test('P7-C2 (6): Missing or invalid entries in daily_rates fall back cleanly to specialPeriod.price_per_night and min_stay', () => {
    const specialPartialDaily = {
        id: 'sp-partial-daily',
        house_id: 'gredos',
        name: 'Reyes Parcial',
        start_date: '2028-11-20',
        end_date: '2028-11-24',
        price_per_night: 250,
        min_stay: 3,
        daily_rates: {
            // 2028-11-20 is missing from daily_rates -> falls back to 250 / 3
            '2028-11-21': { price: 295 }, // min_stay omitted -> falls back to 3
            '2028-11-22': { min_stay: 4 }, // price omitted -> falls back to 250
            '2028-11-23': { price: -10, min_stay: 0 }, // invalid price & min_stay -> falls back to 250 / 3
            '2028-11-24': null // null entry -> falls back to 250 / 3
        }
    };

    const r20 = resolveEffectiveRate({
        dateStr: '2028-11-20',
        houseId: 'gredos',
        pricingSeasons: [fixtureA_season],
        pricingSpecialPeriods: [specialPartialDaily]
    });
    assert.strictEqual(r20.price, 250);
    assert.strictEqual(r20.minStay, 3);
    assert.strictEqual(r20.source, 'special');

    const r21 = resolveEffectiveRate({
        dateStr: '2028-11-21',
        houseId: 'gredos',
        pricingSeasons: [fixtureA_season],
        pricingSpecialPeriods: [specialPartialDaily]
    });
    assert.strictEqual(r21.price, 295);
    assert.strictEqual(r21.minStay, 3);
    assert.strictEqual(r21.source, 'special');

    const r22 = resolveEffectiveRate({
        dateStr: '2028-11-22',
        houseId: 'gredos',
        pricingSeasons: [fixtureA_season],
        pricingSpecialPeriods: [specialPartialDaily]
    });
    assert.strictEqual(r22.price, 250);
    assert.strictEqual(r22.minStay, 4);
    assert.strictEqual(r22.source, 'special');

    const r23 = resolveEffectiveRate({
        dateStr: '2028-11-23',
        houseId: 'gredos',
        pricingSeasons: [fixtureA_season],
        pricingSpecialPeriods: [specialPartialDaily]
    });
    assert.strictEqual(r23.price, 250);
    assert.strictEqual(r23.minStay, 3);
    assert.strictEqual(r23.source, 'special');

    const r24 = resolveEffectiveRate({
        dateStr: '2028-11-24',
        houseId: 'gredos',
        pricingSeasons: [fixtureA_season],
        pricingSpecialPeriods: [specialPartialDaily]
    });
    assert.strictEqual(r24.price, 250);
    assert.strictEqual(r24.minStay, 3);
    assert.strictEqual(r24.source, 'special');
});

// ==========================================
// 12. P7-C5 — SPECIAL PERIODS API WITH DAILY_RATES (POST, PATCH, VALIDATION & MOCKED DB)
// ==========================================

async function asyncTest(name, fn) {
    try {
        await fn();
        testsPassed++;
        console.log(`  ✓ ${name}`);
    } catch (err) {
        console.error(`  ✗ FAIL: ${name}`);
        console.error(err);
        process.exit(1);
    }
}

function createMockRes() {
    return {
        statusCode: 200,
        headers: {},
        body: null,
        ended: false,
        setHeader(k, v) {
            this.headers[k] = v;
        },
        status(code) {
            this.statusCode = code;
            return this;
        },
        json(payload) {
            this.body = payload;
            return this;
        },
        end() {
            this.ended = true;
            return this;
        }
    };
}

function createMockSupabase({ currentPeriod = null, insertError = null, updateError = null } = {}) {
    const state = {
        insertedPayloads: [],
        updatedPayloads: [],
        updatedIds: []
    };

    const client = {
        from(table) {
            assert.strictEqual(table, 'pricing_special_periods');
            return {
                insert(rows) {
                    state.insertedPayloads.push(...rows);
                    return {
                        select() {
                            return {
                                async single() {
                                    if (insertError) return { data: null, error: insertError };
                                    return {
                                        data: {
                                            id: '11111111-2222-3333-4444-555555555555',
                                            ...rows[0],
                                            daily_rates: rows[0].daily_rates ?? null,
                                            created_at: '2026-10-12T10:00:00Z',
                                            updated_at: '2026-10-12T10:00:00Z'
                                        },
                                        error: null
                                    };
                                }
                            };
                        }
                    };
                },
                select() {
                    return {
                        eq(col, val) {
                            assert.strictEqual(col, 'id');
                            return {
                                async maybeSingle() {
                                    if (!currentPeriod || currentPeriod.id !== val) {
                                        return { data: null, error: null };
                                    }
                                    return { data: { ...currentPeriod }, error: null };
                                }
                            };
                        }
                    };
                },
                update(payload) {
                    state.updatedPayloads.push(payload);
                    return {
                        eq(col, val) {
                            assert.strictEqual(col, 'id');
                            state.updatedIds.push(val);
                            return {
                                select() {
                                    return {
                                        async single() {
                                            if (updateError) return { data: null, error: updateError };
                                            return {
                                                data: {
                                                    ...currentPeriod,
                                                    ...payload,
                                                    updated_at: '2026-10-12T11:00:00Z'
                                                },
                                                error: null
                                            };
                                        }
                                    };
                                }
                            };
                        }
                    };
                }
            };
        }
    };

    return { client, state };
}

const mockAuthOk = async () => ({ status: 200, user: { email: 'admin@test.com' } });

await asyncTest('P7-C5 (1): POST without daily_rates maintains 100% legacy behavior', async () => {
    const { client, state } = createMockSupabase();
    const req = {
        method: 'POST',
        body: {
            house_id: 'gredos',
            name: '  Semana Santa 2027  ',
            start_date: '2027-03-25',
            end_date: '2027-03-28',
            price_per_night: '240',
            min_stay: '3'
        }
    };
    const res = createMockRes();

    await specialPeriodsHandler(req, res, {
        verifyGlobalAuth: mockAuthOk,
        getSupabaseBackendClient: () => client
    });

    assert.strictEqual(res.statusCode, 201);
    assert.strictEqual(state.insertedPayloads.length, 1);
    assert.deepStrictEqual(state.insertedPayloads[0], {
        house_id: 'gredos',
        name: 'Semana Santa 2027',
        start_date: '2027-03-25',
        end_date: '2027-03-28',
        price_per_night: 240,
        min_stay: 3
    });
    assert.strictEqual(Object.prototype.hasOwnProperty.call(state.insertedPayloads[0], 'daily_rates'), false);
});

await asyncTest('P7-C5 (2): POST with daily_rates = null succeeds and stores null explicitly', async () => {
    const { client, state } = createMockSupabase();
    const req = {
        method: 'POST',
        body: {
            house_id: 'valles',
            name: 'Puente Mayo',
            start_date: '2027-04-30',
            end_date: '2027-05-02',
            price_per_night: 210,
            min_stay: 2,
            daily_rates: null
        }
    };
    const res = createMockRes();

    await specialPeriodsHandler(req, res, {
        verifyGlobalAuth: mockAuthOk,
        getSupabaseBackendClient: () => client
    });

    assert.strictEqual(res.statusCode, 201);
    assert.strictEqual(state.insertedPayloads.length, 1);
    assert.strictEqual(state.insertedPayloads[0].daily_rates, null);
    assert.strictEqual(res.body.daily_rates, null);
});

await asyncTest('P7-C5 (3): POST with valid daily_rates object normalizes numbers and saves cleanly', async () => {
    const { client, state } = createMockSupabase();
    const req = {
        method: 'POST',
        body: {
            house_id: 'gredos',
            name: 'Navidad 2027',
            start_date: '2027-12-23',
            end_date: '2027-12-26',
            price_per_night: 260,
            min_stay: 3,
            daily_rates: {
                '2027-12-24': { price: '350.5', min_stay: '4' },
                '2027-12-23': { price: 280, min_stay: 3 },
                '2027-12-25': { price: 320, min_stay: 4 },
                '2027-12-26': { price: 240, min_stay: 2 }
            }
        }
    };
    const res = createMockRes();

    await specialPeriodsHandler(req, res, {
        verifyGlobalAuth: mockAuthOk,
        getSupabaseBackendClient: () => client
    });

    assert.strictEqual(res.statusCode, 201);
    assert.strictEqual(state.insertedPayloads.length, 1);
    assert.deepStrictEqual(state.insertedPayloads[0].daily_rates, {
        '2027-12-23': { price: 280, min_stay: 3 },
        '2027-12-24': { price: 350.5, min_stay: 4 },
        '2027-12-25': { price: 320, min_stay: 4 },
        '2027-12-26': { price: 240, min_stay: 2 }
    });
});

await asyncTest('P7-C5 (4): Rejects non-plain objects (arrays, primitives) in daily_rates and its entries', async () => {
    const base = {
        house_id: 'gredos',
        name: 'Test',
        start_date: '2027-03-18',
        end_date: '2027-03-21',
        price_per_night: 200,
        min_stay: 2
    };

    for (const invalidRoot of [[], '2027-03-18', 123, true]) {
        const { client, state } = createMockSupabase();
        const res = createMockRes();
        await specialPeriodsHandler(
            { method: 'POST', body: { ...base, daily_rates: invalidRoot } },
            res,
            { verifyGlobalAuth: mockAuthOk, getSupabaseBackendClient: () => client }
        );
        assert.strictEqual(res.statusCode, 400);
        assert.strictEqual(state.insertedPayloads.length, 0);
    }

    for (const invalidEntry of [null, [], '200', 200]) {
        const { client, state } = createMockSupabase();
        const res = createMockRes();
        await specialPeriodsHandler(
            {
                method: 'POST',
                body: {
                    ...base,
                    daily_rates: { '2027-03-18': invalidEntry }
                }
            },
            res,
            { verifyGlobalAuth: mockAuthOk, getSupabaseBackendClient: () => client }
        );
        assert.strictEqual(res.statusCode, 400);
        assert.strictEqual(state.insertedPayloads.length, 0);
    }
});

await asyncTest('P7-C5 (5): Rejects impossible calendar dates and malformed date keys in daily_rates', async () => {
    const base = {
        house_id: 'gredos',
        name: 'Test Fechas',
        start_date: '2027-02-01',
        end_date: '2027-03-05',
        price_per_night: 200,
        min_stay: 2
    };

    for (const badDate of ['2027-02-29', '2027-02-30', '18-02-2027', '2027/02/15', 'invalid']) {
        const err = validateSpecialPeriodValues({
            ...base,
            daily_rates: {
                [badDate]: { price: 220, min_stay: 2 }
            }
        });
        assert.ok(err && err.includes(badDate), `Expected rejection for bad date ${badDate}, got: ${err}`);
    }
});

await asyncTest('P7-C5 (6): Rejects daily_rates dates outside [start_date, end_date]', async () => {
    const { client, state } = createMockSupabase();
    const resBefore = createMockRes();
    await specialPeriodsHandler(
        {
            method: 'POST',
            body: {
                house_id: 'gredos',
                name: 'Puente',
                start_date: '2027-03-18',
                end_date: '2027-03-21',
                price_per_night: 200,
                min_stay: 2,
                daily_rates: {
                    '2027-03-17': { price: 210, min_stay: 2 }
                }
            }
        },
        resBefore,
        { verifyGlobalAuth: mockAuthOk, getSupabaseBackendClient: () => client }
    );
    assert.strictEqual(resBefore.statusCode, 400);
    assert.ok(resBefore.body.error.includes('2027-03-17'));
    assert.strictEqual(state.insertedPayloads.length, 0);

    const resAfter = createMockRes();
    await specialPeriodsHandler(
        {
            method: 'POST',
            body: {
                house_id: 'gredos',
                name: 'Puente',
                start_date: '2027-03-18',
                end_date: '2027-03-21',
                price_per_night: 200,
                min_stay: 2,
                daily_rates: {
                    '2027-03-22': { price: 210, min_stay: 2 }
                }
            }
        },
        resAfter,
        { verifyGlobalAuth: mockAuthOk, getSupabaseBackendClient: () => client }
    );
    assert.strictEqual(resAfter.statusCode, 400);
    assert.ok(resAfter.body.error.includes('2027-03-22'));
    assert.strictEqual(state.insertedPayloads.length, 0);
});

await asyncTest('P7-C5 (7): Rejects invalid price, invalid min_stay, and unexpected properties inside daily_rates[date]', async () => {
    const base = {
        house_id: 'gredos',
        name: 'Puente',
        start_date: '2027-03-18',
        end_date: '2027-03-21',
        price_per_night: 200,
        min_stay: 2
    };

    const invalidEntries = [
        { price: 0, min_stay: 2 },
        { price: -100, min_stay: 2 },
        { price: 'abc', min_stay: 2 },
        { price: '', min_stay: 2 },
        { price: true, min_stay: 2 },
        { min_stay: 2 }, // missing price key
        { price: 200, min_stay: 0 },
        { price: 200, min_stay: -1 },
        { price: 200, min_stay: 2.5 },
        { price: 200, min_stay: '' },
        { price: 200, min_stay: true },
        { price: 200 }, // missing min_stay key
        { price: null, min_stay: null }, // completely empty daily_rates without any active rule
        { price: 200, min_stay: 2, unexpected_prop: 123 } // unexpected property
    ];

    for (const entry of invalidEntries) {
        const err = validateSpecialPeriodValues({
            ...base,
            daily_rates: {
                '2027-03-18': entry
            }
        });
        assert.ok(typeof err === 'string' && err.length > 0, `Expected validation error for entry ${JSON.stringify(entry)}`);
    }

    // P7-D3: Partial inheritance entries ({ price: null, min_stay: 2 } and { price: 200, min_stay: null }) are valid
    assert.strictEqual(
        validateSpecialPeriodValues({
            ...base,
            daily_rates: { '2027-03-18': { price: null, min_stay: 2 } }
        }),
        null
    );
    assert.strictEqual(
        validateSpecialPeriodValues({
            ...base,
            daily_rates: { '2027-03-18': { price: 200, min_stay: null } }
        }),
        null
    );
});

await asyncTest('P7-C5 (8): PATCH updates daily_rates and accepts null to reset to classic period', async () => {
    const existing = {
        id: '6cacaa70-60ed-4136-9d7a-b688b11f0a83',
        house_id: 'gredos',
        name: 'Puente San Jose',
        start_date: '2027-03-18',
        end_date: '2027-03-21',
        price_per_night: 202.5,
        min_stay: 9,
        daily_rates: null
    };

    const { client, state } = createMockSupabase({ currentPeriod: existing });
    const resPatchObj = createMockRes();

    await specialPeriodsHandler(
        {
            method: 'PATCH',
            query: { id: existing.id },
            body: {
                daily_rates: {
                    '2027-03-18': { price: 190, min_stay: 3 },
                    '2027-03-19': { price: 230, min_stay: 3 },
                    '2027-03-20': { price: 230, min_stay: 3 },
                    '2027-03-21': { price: 180, min_stay: 2 }
                }
            }
        },
        resPatchObj,
        { verifyGlobalAuth: mockAuthOk, getSupabaseBackendClient: () => client }
    );

    assert.strictEqual(resPatchObj.statusCode, 200);
    assert.strictEqual(state.updatedPayloads.length, 1);
    assert.strictEqual(state.updatedPayloads[0].daily_rates['2027-03-19'].price, 230);

    // Reset to null via PATCH
    const resPatchNull = createMockRes();
    await specialPeriodsHandler(
        {
            method: 'PATCH',
            query: { id: existing.id },
            body: { daily_rates: null }
        },
        resPatchNull,
        { verifyGlobalAuth: mockAuthOk, getSupabaseBackendClient: () => client }
    );
    assert.strictEqual(resPatchNull.statusCode, 200);
    assert.strictEqual(state.updatedPayloads[1].daily_rates, null);
});

await asyncTest('P7-C5 (9): PATCH shrinking dates without updating daily_rates rejects if existing daily dates fall outside new interval (no silent deletion)', async () => {
    const existingWithDaily = {
        id: '6cacaa70-60ed-4136-9d7a-b688b11f0a83',
        house_id: 'gredos',
        name: 'Puente San Jose',
        start_date: '2027-03-18',
        end_date: '2027-03-21',
        price_per_night: 202.5,
        min_stay: 3,
        daily_rates: {
            '2027-03-18': { price: 190, min_stay: 3 },
            '2027-03-19': { price: 230, min_stay: 3 },
            '2027-03-20': { price: 230, min_stay: 3 },
            '2027-03-21': { price: 180, min_stay: 2 }
        }
    };

    const { client, state } = createMockSupabase({ currentPeriod: existingWithDaily });
    const resShrinkReject = createMockRes();

    // Attempt to move start_date to 2027-03-19 without cleaning 2027-03-18 from daily_rates
    await specialPeriodsHandler(
        {
            method: 'PATCH',
            query: { id: existingWithDaily.id },
            body: { start_date: '2027-03-19' }
        },
        resShrinkReject,
        { verifyGlobalAuth: mockAuthOk, getSupabaseBackendClient: () => client }
    );

    assert.strictEqual(resShrinkReject.statusCode, 400);
    assert.ok(resShrinkReject.body.error.includes('2027-03-18'));
    assert.strictEqual(state.updatedPayloads.length, 0);

    // Now move start_date to 2027-03-19 AND explicitly send updated daily_rates for [19..21] -> 200 OK
    const resShrinkValid = createMockRes();
    await specialPeriodsHandler(
        {
            method: 'PATCH',
            query: { id: existingWithDaily.id },
            body: {
                start_date: '2027-03-19',
                daily_rates: {
                    '2027-03-19': { price: 230, min_stay: 3 },
                    '2027-03-20': { price: 230, min_stay: 3 },
                    '2027-03-21': { price: 180, min_stay: 2 }
                }
            }
        },
        resShrinkValid,
        { verifyGlobalAuth: mockAuthOk, getSupabaseBackendClient: () => client }
    );

    assert.strictEqual(resShrinkValid.statusCode, 200);
    assert.strictEqual(state.updatedPayloads.length, 1);
    assert.strictEqual(state.updatedPayloads[0].start_date, '2027-03-19');
    assert.deepStrictEqual(Object.keys(state.updatedPayloads[0].daily_rates), ['2027-03-19', '2027-03-20', '2027-03-21']);
});

await asyncTest('P7-C5 (10): Preserves verifyGlobalAuth enforcement (401/403) and overlap error 23P01 (409)', async () => {
    const { client, state } = createMockSupabase({
        insertError: { code: '23P01', message: 'conflicting key value violates exclusion constraint "pricing_special_periods_no_overlap"' }
    });

    // Unauthenticated call -> 401
    const resUnauth = createMockRes();
    await specialPeriodsHandler(
        { method: 'POST', body: {} },
        resUnauth,
        {
            verifyGlobalAuth: async () => ({ status: 401, error: 'No autorizado' }),
            getSupabaseBackendClient: () => client
        }
    );
    assert.strictEqual(resUnauth.statusCode, 401);
    assert.strictEqual(state.insertedPayloads.length, 0);

    // Overlap 23P01 -> 409
    const resOverlap = createMockRes();
    await specialPeriodsHandler(
        {
            method: 'POST',
            body: {
                house_id: 'gredos',
                name: 'Solapado',
                start_date: '2027-03-18',
                end_date: '2027-03-21',
                price_per_night: 200,
                min_stay: 2
            }
        },
        resOverlap,
        { verifyGlobalAuth: mockAuthOk, getSupabaseBackendClient: () => client }
    );
    assert.strictEqual(resOverlap.statusCode, 409);
    assert.strictEqual(resOverlap.body.code, '23P01');
});

// ============================================================================
// P7-C6 — Editor visual de tarifas diarias para periodos especiales (Settings.jsx)
// ============================================================================

async function loadP7C6SettingsHelpers() {
    const fsMod = await import('fs');
    const settingsSrc = fsMod.readFileSync(new URL('./src/pages/Settings.jsx', import.meta.url), 'utf8');
    const marker = '// P7-C6 — Pure Helpers for Special Period Daily Rates Editor';
    const startIdx = settingsSrc.indexOf(marker);
    const endIdx = settingsSrc.lastIndexOf('export default Settings;');
    assert.ok(startIdx !== -1 && endIdx > startIdx, 'Could not locate P7-C6 pure helpers block in src/pages/Settings.jsx');
    const helperCode = settingsSrc.slice(startIdx, endIdx);
    const dataUrl = 'data:text/javascript;base64,' + Buffer.from(helperCode, 'utf8').toString('base64');
    return await import(dataUrl);
}

const p7c6 = await loadP7C6SettingsHelpers();

await asyncTest('P7-C6 Test 1: Inicialización de días con los valores comunes al seleccionar fechas válidas', async () => {
    let form = p7c6.createInitialSpecialPeriodForm();
    form = p7c6.applySpecialPeriodCommonValueChange(form, 'price_per_night', '240');
    form = p7c6.applySpecialPeriodCommonValueChange(form, 'min_stay', '3');

    const r1 = p7c6.applySpecialPeriodDateChange(form, 'start_date', '2027-12-23');
    assert.strictEqual(r1.updated, true);
    const r2 = p7c6.applySpecialPeriodDateChange(r1.form, 'end_date', '2027-12-26');
    assert.strictEqual(r2.updated, true);

    const nextForm = r2.form;
    const expectedDates = ['2027-12-23', '2027-12-24', '2027-12-25', '2027-12-26'];
    assert.deepStrictEqual(Object.keys(nextForm.daily_rates), expectedDates);
    for (const d of expectedDates) {
        assert.deepStrictEqual(nextForm.daily_rates[d], { price: '240', min_stay: '3' });
    }

    // Changing a common value automatically updates non-customized days
    const updatedCommon = p7c6.applySpecialPeriodCommonValueChange(nextForm, 'price_per_night', '260');
    for (const d of expectedDates) {
        assert.deepStrictEqual(updatedCommon.daily_rates[d], { price: '260', min_stay: '3' });
    }
});

await asyncTest('P7-C6 Test 2: Modificación independiente de días y metadatos visuales (viernes, sábados y festivos nacionales)', async () => {
    let form = {
        name: 'Navidad 2027',
        start_date: '2027-12-23',
        end_date: '2027-12-26',
        price_per_night: '200',
        min_stay: '2',
        daily_rates: {
            '2027-12-23': { price: '200', min_stay: '2' }, // Jueves
            '2027-12-24': { price: '200', min_stay: '2' }, // Viernes
            '2027-12-25': { price: '200', min_stay: '2' }, // Sábado + Festivo Navidad
            '2027-12-26': { price: '200', min_stay: '2' }  // Domingo
        }
    };

    // Modify 2027-12-24 and 2027-12-25 independently
    form = p7c6.updateSingleSpecialDayRate(form, '2027-12-24', 'price', '280');
    form = p7c6.updateSingleSpecialDayRate(form, '2027-12-24', 'min_stay', '3');
    form = p7c6.updateSingleSpecialDayRate(form, '2027-12-25', 'price', '310');
    form = p7c6.updateSingleSpecialDayRate(form, '2027-12-25', 'min_stay', '4');

    assert.deepStrictEqual(form.daily_rates['2027-12-23'], { price: '200', min_stay: '2' });
    assert.deepStrictEqual(form.daily_rates['2027-12-24'], { price: '280', min_stay: '3' });
    assert.deepStrictEqual(form.daily_rates['2027-12-25'], { price: '310', min_stay: '4' });
    assert.deepStrictEqual(form.daily_rates['2027-12-26'], { price: '200', min_stay: '2' });

    // Changing common price now updates ONLY the non-customized days (23 and 26), preserving 24 and 25
    const afterCommonChange = p7c6.applySpecialPeriodCommonValueChange(form, 'price_per_night', '210');
    assert.strictEqual(afterCommonChange.daily_rates['2027-12-23'].price, '210');
    assert.strictEqual(afterCommonChange.daily_rates['2027-12-24'].price, '280');
    assert.strictEqual(afterCommonChange.daily_rates['2027-12-25'].price, '310');
    assert.strictEqual(afterCommonChange.daily_rates['2027-12-26'].price, '210');

    // Visual differentiation metadata check (Viernes, Sábado, Festivo nacional con fecha fija)
    const meta23 = p7c6.getSpecialDayMeta('2027-12-23');
    assert.strictEqual(meta23.isWeekend, false);
    assert.strictEqual(meta23.holidayName, null);

    const meta24 = p7c6.getSpecialDayMeta('2027-12-24'); // Friday
    assert.strictEqual(meta24.dayOfWeek, 5);
    assert.strictEqual(meta24.isFriday, true);
    assert.strictEqual(meta24.isWeekend, true);
    assert.strictEqual(meta24.holidayName, null);

    const meta25 = p7c6.getSpecialDayMeta('2027-12-25'); // Saturday + Navidad (12-25)
    assert.strictEqual(meta25.dayOfWeek, 6);
    assert.strictEqual(meta25.isSaturday, true);
    assert.strictEqual(meta25.isWeekend, true);
    assert.strictEqual(meta25.holidayName, 'Navidad');
});

await asyncTest('P7-C6 Test 3: Botón «Aplicar valores comunes a todos los días» con confirmación si existen valores personalizados', async () => {
    const formWithCustom = {
        name: 'Puente Diciembre',
        start_date: '2027-12-05',
        end_date: '2027-12-07',
        price_per_night: '200',
        min_stay: '2',
        daily_rates: {
            '2027-12-05': { price: '200', min_stay: '2' },
            '2027-12-06': { price: '250', min_stay: '3' },
            '2027-12-07': { price: '200', min_stay: '2' }
        }
    };

    assert.strictEqual(
        p7c6.hasCustomizedSpecialDailyRates(formWithCustom.daily_rates, formWithCustom.price_per_night, formWithCustom.min_stay),
        true
    );

    // 1. User cancels confirmation -> preserves custom values
    let confirmPromptSeen = '';
    const cancelledRes = p7c6.applyCommonValuesToAllSpecialDays(formWithCustom, (msg) => {
        confirmPromptSeen = msg;
        return false;
    });
    assert.strictEqual(cancelledRes.applied, false);
    assert.ok(confirmPromptSeen.includes('personalizados'));
    assert.strictEqual(cancelledRes.form.daily_rates['2027-12-06'].price, '250');

    // 2. User accepts confirmation -> resets all days to common values
    const acceptedRes = p7c6.applyCommonValuesToAllSpecialDays(formWithCustom, () => true);
    assert.strictEqual(acceptedRes.applied, true);
    for (const d of ['2027-12-05', '2027-12-06', '2027-12-07']) {
        assert.deepStrictEqual(acceptedRes.form.daily_rates[d], { price: '200', min_stay: '2' });
    }
});

await asyncTest('P7-C6 Test 4: Edición de un periodo existente (tradicional con daily_rates null y avanzado con daily_rates poblado)', async () => {
    // Traditional period (daily_rates: null)
    const legacyPeriod = {
        id: 'sp-legacy',
        house_id: 'gredos',
        name: 'Puente San Jose',
        start_date: '2027-03-18',
        end_date: '2027-03-20',
        price_per_night: 202.5,
        min_stay: 9,
        daily_rates: null
    };
    const editLegacy = p7c6.createEditSpecialPeriodForm(legacyPeriod);
    assert.strictEqual(editLegacy.name, 'Puente San Jose');
    assert.deepStrictEqual(Object.keys(editLegacy.daily_rates), ['2027-03-18', '2027-03-19', '2027-03-20']);
    assert.deepStrictEqual(editLegacy.daily_rates['2027-03-19'], { price: '202.5', min_stay: '9' });

    // Advanced period with stored daily_rates
    const customPeriod = {
        id: 'sp-custom',
        house_id: 'gredos',
        name: 'Semana Santa',
        start_date: '2027-03-25',
        end_date: '2027-03-27',
        price_per_night: 220,
        min_stay: 3,
        daily_rates: {
            '2027-03-25': { price: 240, min_stay: 3 },
            '2027-03-26': { price: 290, min_stay: 4 },
            '2027-03-27': { price: 250, min_stay: 3 }
        }
    };
    const editCustom = p7c6.createEditSpecialPeriodForm(customPeriod);
    assert.deepStrictEqual(editCustom.daily_rates['2027-03-25'], { price: '240', min_stay: '3' });
    assert.deepStrictEqual(editCustom.daily_rates['2027-03-26'], { price: '290', min_stay: '4' });
    assert.deepStrictEqual(editCustom.daily_rates['2027-03-27'], { price: '250', min_stay: '3' });
});

await asyncTest('P7-C6 Test 5: Ampliación y reducción del rango de fechas (conservación de días coincidentes y confirmación antes de eliminar días)', async () => {
    const initialForm = {
        name: 'Reyes 2028',
        start_date: '2028-01-05',
        end_date: '2028-01-07',
        price_per_night: '210',
        min_stay: '2',
        daily_rates: {
            '2028-01-05': { price: '260', min_stay: '3' },
            '2028-01-06': { price: '280', min_stay: '3' },
            '2028-01-07': { price: '210', min_stay: '2' }
        }
    };

    // 1. Expand range to 2028-01-04 .. 2028-01-08 -> no confirmation needed, preserves 05..07, initializes 04 and 08 with common values
    let confirmCalled = false;
    const expandStart = p7c6.applySpecialPeriodDateChange(initialForm, 'start_date', '2028-01-04', () => {
        confirmCalled = true;
        return true;
    });
    assert.strictEqual(expandStart.updated, true);
    assert.strictEqual(confirmCalled, false);

    const expandEnd = p7c6.applySpecialPeriodDateChange(expandStart.form, 'end_date', '2028-01-08', () => {
        confirmCalled = true;
        return true;
    });
    assert.strictEqual(expandEnd.updated, true);
    assert.strictEqual(confirmCalled, false);

    const expanded = expandEnd.form;
    assert.deepStrictEqual(Object.keys(expanded.daily_rates), [
        '2028-01-04',
        '2028-01-05',
        '2028-01-06',
        '2028-01-07',
        '2028-01-08'
    ]);
    assert.deepStrictEqual(expanded.daily_rates['2028-01-04'], { price: '210', min_stay: '2' }); // initialized with common
    assert.deepStrictEqual(expanded.daily_rates['2028-01-05'], { price: '260', min_stay: '3' }); // preserved
    assert.deepStrictEqual(expanded.daily_rates['2028-01-06'], { price: '280', min_stay: '3' }); // preserved
    assert.deepStrictEqual(expanded.daily_rates['2028-01-07'], { price: '210', min_stay: '2' }); // preserved
    assert.deepStrictEqual(expanded.daily_rates['2028-01-08'], { price: '210', min_stay: '2' }); // initialized with common

    // 2. Shrink range removing days (including days with common values) -> STILL asks confirmation before discarding any existing daily configuration
    let shrinkPrompt = '';
    const shrinkCancelled = p7c6.applySpecialPeriodDateChange(expanded, 'end_date', '2028-01-06', (msg) => {
        shrinkPrompt = msg;
        return false; // cancel
    });
    assert.strictEqual(shrinkCancelled.updated, false);
    assert.deepStrictEqual(shrinkCancelled.discardedDates, ['2028-01-07', '2028-01-08']);
    assert.ok(shrinkPrompt.includes('2 días'));
    assert.strictEqual(shrinkCancelled.form.end_date, '2028-01-08');
    assert.strictEqual(Object.keys(shrinkCancelled.form.daily_rates).length, 5);

    // 3. Confirm shrink -> keeps only 2028-01-04 .. 2028-01-06 with their preserved configurations
    const shrinkConfirmed = p7c6.applySpecialPeriodDateChange(expanded, 'end_date', '2028-01-06', () => true);
    assert.strictEqual(shrinkConfirmed.updated, true);
    assert.deepStrictEqual(Object.keys(shrinkConfirmed.form.daily_rates), [
        '2028-01-04',
        '2028-01-05',
        '2028-01-06'
    ]);
    assert.deepStrictEqual(shrinkConfirmed.form.daily_rates['2028-01-05'], { price: '260', min_stay: '3' });
    assert.deepStrictEqual(shrinkConfirmed.form.daily_rates['2028-01-06'], { price: '280', min_stay: '3' });
});

await asyncTest('P7-C6 Test 6: Validación completa antes de guardar, bloqueo de solapamientos y resumen visual en tarjetas', async () => {
    const existingPeriods = [
        {
            id: 'sp-existing-1',
            house_id: 'gredos',
            name: 'Puente San Jose',
            start_date: '2027-03-18',
            end_date: '2027-03-21',
            price_per_night: 202.5,
            min_stay: 9,
            daily_rates: null
        }
    ];

    // 1. Invalid daily price (0 or negative) is rejected
    const invalidDayForm = {
        name: 'Semana Santa',
        start_date: '2027-03-25',
        end_date: '2027-03-26',
        price_per_night: '200',
        min_stay: '2',
        daily_rates: {
            '2027-03-25': { price: '220', min_stay: '2' },
            '2027-03-26': { price: '0', min_stay: '2' }
        }
    };
    const resInvalidPrice = p7c6.validateAndBuildSpecialPeriodPayload({
        form: invalidDayForm,
        houseId: 'gredos',
        existingPeriods
    });
    assert.strictEqual(resInvalidPrice.valid, false);
    assert.ok(resInvalidPrice.error.includes('26/03/2027'));

    // 2. Invalid daily min_stay (decimal or < 1) is rejected
    const invalidMinStayForm = {
        name: 'Semana Santa',
        start_date: '2027-03-25',
        end_date: '2027-03-26',
        price_per_night: '200',
        min_stay: '2',
        daily_rates: {
            '2027-03-25': { price: '220', min_stay: '2.5' },
            '2027-03-26': { price: '220', min_stay: '2' }
        }
    };
    const resInvalidMinStay = p7c6.validateAndBuildSpecialPeriodPayload({
        form: invalidMinStayForm,
        houseId: 'gredos',
        existingPeriods
    });
    assert.strictEqual(resInvalidMinStay.valid, false);
    assert.ok(resInvalidMinStay.error.includes('estancia mínima del día 25/03/2027'));

    // 3. Overlap with another period of the same house is rejected
    const overlappingForm = {
        name: 'Solapado Marzo',
        start_date: '2027-03-20',
        end_date: '2027-03-22',
        price_per_night: '200',
        min_stay: '2',
        daily_rates: {
            '2027-03-20': { price: '200', min_stay: '2' },
            '2027-03-21': { price: '200', min_stay: '2' },
            '2027-03-22': { price: '200', min_stay: '2' }
        }
    };
    const resOverlap = p7c6.validateAndBuildSpecialPeriodPayload({
        form: overlappingForm,
        houseId: 'gredos',
        existingPeriods
    });
    assert.strictEqual(resOverlap.valid, false);
    assert.ok(resOverlap.error.includes('se solapan con otro Periodo Especial existente'));

    // 4. Valid payload includes normalized numeric daily_rates for every day in range
    const validForm = {
        name: 'Semana Santa 2027',
        start_date: '2027-03-25',
        end_date: '2027-03-27',
        price_per_night: '220',
        min_stay: '3',
        daily_rates: {
            '2027-03-25': { price: '220', min_stay: '3' },
            '2027-03-26': { price: '275.5', min_stay: '4' },
            '2027-03-27': { price: '250', min_stay: '3' }
        }
    };
    const resValid = p7c6.validateAndBuildSpecialPeriodPayload({
        form: validForm,
        houseId: 'gredos',
        existingPeriods
    });
    assert.strictEqual(resValid.valid, true);
    assert.deepStrictEqual(resValid.payload, {
        house_id: 'gredos',
        name: 'Semana Santa 2027',
        start_date: '2027-03-25',
        end_date: '2027-03-27',
        price_per_night: 220,
        min_stay: 3,
        daily_rates: {
            '2027-03-25': { price: 220, min_stay: 3 },
            '2027-03-26': { price: 275.5, min_stay: 4 },
            '2027-03-27': { price: 250, min_stay: 3 }
        }
    });

    // 5. Card summary helper for variable vs uniform periods
    const summaryVariable = p7c6.summarizeSpecialPeriodRates(resValid.payload);
    assert.strictEqual(summaryVariable.hasVariablePrices, true);
    assert.strictEqual(summaryVariable.hasVariableMinStay, true);
    assert.strictEqual(summaryVariable.minPrice, 220);
    assert.strictEqual(summaryVariable.maxPrice, 275.5);
    assert.strictEqual(summaryVariable.minStayMin, 3);
    assert.strictEqual(summaryVariable.minStayMax, 4);
    assert.strictEqual(summaryVariable.priceLabel, 'De 220 € a 275.5 €');
    assert.strictEqual(summaryVariable.minStayLabel, 'De 3 a 4 noches');

    const summaryUniform = p7c6.summarizeSpecialPeriodRates(existingPeriods[0]);
    assert.strictEqual(summaryUniform.hasVariablePrices, false);
    assert.strictEqual(summaryUniform.hasVariableMinStay, false);
    assert.strictEqual(summaryUniform.minPrice, 202.5);
    assert.strictEqual(summaryUniform.maxPrice, 202.5);
    assert.strictEqual(summaryUniform.priceLabel, '202.5 €');
    assert.strictEqual(summaryUniform.minStayLabel, '9 noches');
});

// ============================================================================
// P7-C8B & P7-C9B — Diseño horizontal, orden de secciones, compacto y agrupación por temporadas
// ============================================================================

await asyncTest('P7-C8B & P7-C9B Test 1: Orden de las 5 secciones de Precios (Simulador, Temporadas Base, Periodos Especiales, Tarifas Maestras, Configurar Tarifas) y controles independientes', async () => {
    const fsMod = await import('fs');
    const settingsSrc = fsMod.readFileSync(new URL('./src/pages/Settings.jsx', import.meta.url), 'utf8');

    // 1. Verificar el orden exacto acordado en P7-C9B debajo del calendario mensual:
    // Simulador -> Temporadas Base -> Periodos Especiales -> Tarifas Maestras -> Configurar Tarifas
    const idxCalendar = settingsSrc.indexOf('className="glass-card cal-pricing-card"');
    const idxSim = settingsSrc.indexOf('className="glass-card card-stay-simulator"');
    const idxSeasons = settingsSrc.indexOf('className="card-base-seasons glass-card"');
    const idxSpecial = settingsSrc.indexOf('className="card-special-periods glass-card"');
    const idxMaster = settingsSrc.indexOf('className="card-master-rates glass-card"');
    const idxConfig = settingsSrc.indexOf('className="card-config-rates glass-card"');

    assert.ok(idxCalendar !== -1, 'Calendario mensual presente');
    assert.ok(idxCalendar < idxSim, 'Simulador después del calendario');
    assert.ok(idxSim < idxSeasons, 'Temporadas Base después del Simulador');
    assert.ok(idxSeasons < idxSpecial, 'Periodos Especiales después de Temporadas Base');
    assert.ok(idxSpecial < idxMaster, 'Tarifas Maestras después de Periodos Especiales');
    assert.ok(idxMaster < idxConfig, 'Configurar Tarifas después de Tarifas Maestras');

    // 2. Verificar que el grid es de una sola columna de ancho completo y contiene las clases compactas de P7-C9B
    const styleBlock = settingsSrc.slice(settingsSrc.indexOf('<style>{'), settingsSrc.indexOf('</style>'));
    assert.ok(styleBlock.includes('.settings-management-grid {'));
    assert.ok(styleBlock.includes('flex-direction: column;'));
    assert.ok(styleBlock.includes('.sp-compact-top-grid {'));
    assert.ok(styleBlock.includes('.sp-common-toolbar {'));
    assert.ok(!styleBlock.includes('grid-column: 1;'));
    assert.ok(!styleBlock.includes('grid-column: 2;'));

    // 3. Verificar orden exportado y estados independientes
    assert.deepStrictEqual(p7c6.PRICING_SECTIONS_ORDER, [
        'simulator',
        'base_seasons',
        'special_periods',
        'master_rates',
        'config_rates'
    ]);

    let secState = p7c6.createInitialPricingSectionsState();
    assert.strictEqual(secState.simulator, false);
    assert.strictEqual(secState.base_seasons, false);
    assert.strictEqual(secState.special_periods, false);
    assert.strictEqual(secState.master_rates, false);
    assert.strictEqual(secState.config_rates, false);

    secState = p7c6.togglePricingSectionState(secState, 'special_periods');
    secState = p7c6.togglePricingSectionState(secState, 'base_seasons');
    secState = p7c6.togglePricingSectionState(secState, 'simulator');
    assert.strictEqual(secState.special_periods, true);
    assert.strictEqual(secState.base_seasons, true);
    assert.strictEqual(secState.simulator, true);
    assert.strictEqual(secState.master_rates, false);
    assert.strictEqual(secState.config_rates, false);

    secState = p7c6.togglePricingSectionState(secState, 'base_seasons');
    assert.strictEqual(secState.special_periods, true);
    assert.strictEqual(secState.base_seasons, false);
    assert.strictEqual(secState.simulator, true);
});

await asyncTest('P7-C8B Test 2: Seleccionar un día del calendario abre automáticamente Configurar Tarifas y cerrar/abrir secciones conserva datos sin guardar', async () => {
    const fsMod = await import('fs');
    const settingsSrc = fsMod.readFileSync(new URL('./src/pages/Settings.jsx', import.meta.url), 'utf8');

    const selWithOverride = p7c6.applyCalendarDateSelection('2027-08-15', {
        price_override: 250,
        min_stay: 4,
        is_blocked: true
    });
    assert.strictEqual(selWithOverride.selectedDate, '2027-08-15');
    assert.strictEqual(selWithOverride.price, 250);
    assert.strictEqual(selWithOverride.minStay, 4);
    assert.strictEqual(selWithOverride.isBlocked, true);
    assert.strictEqual(selWithOverride.isConfigRatesOpen, true);

    const selDefault = p7c6.applyCalendarDateSelection('2027-08-16', null);
    assert.strictEqual(selDefault.selectedDate, '2027-08-16');
    assert.strictEqual(selDefault.price, '');
    assert.strictEqual(selDefault.minStay, '2');
    assert.strictEqual(selDefault.isBlocked, false);
    assert.strictEqual(selDefault.isConfigRatesOpen, true);

    const headerButtons = [
        'aria-expanded={isSimulatorOpen}',
        'aria-expanded={isConfigRatesOpen}',
        'aria-expanded={isBaseSeasonsOpen}',
        'aria-expanded={isSpecialPeriodsOpen}',
        'aria-expanded={isMasterRatesOpen}'
    ];
    for (const marker of headerButtons) {
        const idx = settingsSrc.indexOf(marker);
        assert.ok(idx !== -1, `Cabecera plegable encontrada: ${marker}`);
        const closeBtnIdx = settingsSrc.indexOf('</button>', idx);
        const innerSlice = settingsSrc.slice(idx, closeBtnIdx);
        assert.strictEqual(innerSlice.includes('<button'), false, `No debe haber botones anidados dentro de ${marker}`);
    }
});

await asyncTest('P7-C9B Test 3: Grupos de temporadas inicialmente CERRADOS y plegado/desplegado independiente por grupo', async () => {
    const initialGroupsState = {};
    // Por defecto, cualquier grupo aparece inicialmente CERRADO (false)
    assert.strictEqual(p7c6.isSpecialSeasonGroupOpen(initialGroupsState, 'season:s1'), false);
    assert.strictEqual(p7c6.isSpecialSeasonGroupOpen(initialGroupsState, 'season:s2'), false);
    assert.strictEqual(p7c6.isSpecialSeasonGroupOpen(initialGroupsState, 'out_of_season'), false);

    // Abrir un grupo no abre los demás
    const afterOpenS1 = p7c6.toggleSpecialSeasonGroupState(initialGroupsState, 'season:s1');
    assert.strictEqual(p7c6.isSpecialSeasonGroupOpen(afterOpenS1, 'season:s1'), true);
    assert.strictEqual(p7c6.isSpecialSeasonGroupOpen(afterOpenS1, 'season:s2'), false);

    // Abrir un segundo grupo mantiene ambos abiertos
    const afterOpenBoth = p7c6.toggleSpecialSeasonGroupState(afterOpenS1, 'out_of_season');
    assert.strictEqual(p7c6.isSpecialSeasonGroupOpen(afterOpenBoth, 'season:s1'), true);
    assert.strictEqual(p7c6.isSpecialSeasonGroupOpen(afterOpenBoth, 'out_of_season'), true);

    // Cerrar el primero mantiene el segundo abierto
    const afterCloseS1 = p7c6.toggleSpecialSeasonGroupState(afterOpenBoth, 'season:s1');
    assert.strictEqual(p7c6.isSpecialSeasonGroupOpen(afterCloseS1, 'season:s1'), false);
    assert.strictEqual(p7c6.isSpecialSeasonGroupOpen(afterCloseS1, 'out_of_season'), true);
});

await asyncTest('P7-C9B Test 4: Agrupación de 14+ periodos especiales por temporadas reales (no años naturales), sin duplicados ni omisiones', async () => {
    const seasons = [
        {
            id: 's-27-28',
            house_id: 'gredos',
            name: 'Temporada 2027-2028',
            start_date: '2027-02-01',
            end_date: '2028-01-31'
        },
        {
            id: 's-28-29',
            house_id: 'gredos',
            name: 'Temporada 2028/29',
            start_date: '2028-02-01',
            end_date: '2029-01-31'
        }
    ];

    // Generar 14 periodos dentro de Temporada 2027-2028 (incluyendo enero 2028, que pertenece a Temporada 2027-2028 aunque sea otro año natural)
    const fourteenPeriods = [
        { id: 'p1', house_id: 'gredos', name: 'San Valentín', start_date: '2027-02-12', end_date: '2027-02-14', price_per_night: 210, min_stay: 2 },
        { id: 'p2', house_id: 'gredos', name: 'San José', start_date: '2027-03-18', end_date: '2027-03-21', price_per_night: 220, min_stay: 3 },
        { id: 'p3', house_id: 'gredos', name: 'Semana Santa', start_date: '2027-03-25', end_date: '2027-03-28', price_per_night: 260, min_stay: 4 },
        { id: 'p4', house_id: 'gredos', name: 'Puente Mayo', start_date: '2027-04-30', end_date: '2027-05-02', price_per_night: 230, min_stay: 3 },
        { id: 'p5', house_id: 'gredos', name: 'San Isidro', start_date: '2027-05-14', end_date: '2027-05-16', price_per_night: 220, min_stay: 2 },
        { id: 'p6', house_id: 'gredos', name: 'Julio Quincena 1', start_date: '2027-07-01', end_date: '2027-07-15', price_per_night: 240, min_stay: 6 },
        { id: 'p7', house_id: 'gredos', name: 'Julio Quincena 2', start_date: '2027-07-16', end_date: '2027-07-31', price_per_night: 250, min_stay: 6 },
        { id: 'p8', house_id: 'gredos', name: 'Agosto Puente', start_date: '2027-08-13', end_date: '2027-08-16', price_per_night: 270, min_stay: 4 },
        { id: 'p9', house_id: 'gredos', name: 'El Pilar', start_date: '2027-10-08', end_date: '2027-10-12', price_per_night: 240, min_stay: 3 },
        { id: 'p10', house_id: 'gredos', name: 'Todos los Santos', start_date: '2027-10-29', end_date: '2027-11-01', price_per_night: 230, min_stay: 3 },
        { id: 'p11', house_id: 'gredos', name: 'Constitución', start_date: '2027-12-03', end_date: '2027-12-08', price_per_night: 250, min_stay: 4 },
        { id: 'p12', house_id: 'gredos', name: 'Navidad', start_date: '2027-12-23', end_date: '2027-12-26', price_per_night: 280, min_stay: 3 },
        { id: 'p13', house_id: 'gredos', name: 'Nochevieja', start_date: '2027-12-30', end_date: '2028-01-02', price_per_night: 310, min_stay: 3 },
        { id: 'p14', house_id: 'gredos', name: 'Reyes 2028', start_date: '2028-01-05', end_date: '2028-01-08', price_per_night: 260, min_stay: 3 }
    ];

    const grouped = p7c6.groupSpecialPeriodsBySeason({
        periods: fourteenPeriods,
        seasons,
        todayStr: '2026-10-12'
    });

    assert.strictEqual(grouped.activeSeasonGroups.length, 2);
    assert.strictEqual(grouped.activeSeasonGroups[0].title, 'Temporada 2027-2028');
    assert.strictEqual(grouped.activeSeasonGroups[0].items.length, 14);
    assert.strictEqual(grouped.activeSeasonGroups[0].warningCount, 0);
    assert.strictEqual(grouped.activeSeasonGroups[1].title, 'Temporada 2028/29');
    assert.strictEqual(grouped.activeSeasonGroups[1].items.length, 0);
    assert.strictEqual(grouped.outOfSeasonGroup, null);
    assert.strictEqual(grouped.historicalCount, 0);

    // Verificar que ningún periodo ha sido duplicado ni omitido y que sus fechas permanecen intactas
    const seenIds = grouped.activeSeasonGroups.flatMap(g => g.items.map(i => i.period.id));
    assert.strictEqual(seenIds.length, 14);
    assert.strictEqual(new Set(seenIds).size, 14);
});

await asyncTest('P7-C9B Test 5: Periodos fuera de temporada, cruces de temporadas, exceso parcial y temporadas inexistentes', async () => {
    const seasons = [
        {
            id: 's-27-28',
            house_id: 'gredos',
            name: 'Temporada 2027-2028',
            start_date: '2027-02-01',
            end_date: '2028-01-31'
        },
        {
            id: 's-28-29',
            house_id: 'gredos',
            name: 'Temporada 2028/29',
            start_date: '2028-02-01',
            end_date: '2029-01-31'
        }
    ];

    const mixedPeriods = [
        // 1. Cruza el límite entre Temporada 2027-2028 y Temporada 2028/29
        {
            id: 'p-cross',
            house_id: 'gredos',
            name: 'Puente Cambio Temporada',
            start_date: '2028-01-29',
            end_date: '2028-02-03',
            price_per_night: 230,
            min_stay: 3
        },
        // 2. Empieza antes de Temporada 2027-2028 y termina dentro (parcialmente fuera)
        {
            id: 'p-partial',
            house_id: 'gredos',
            name: 'Final Enero 2027',
            start_date: '2027-01-29',
            end_date: '2027-02-02',
            price_per_night: 210,
            min_stay: 2
        },
        // 3. Completamente fuera de cualquier temporada
        {
            id: 'p-out',
            house_id: 'gredos',
            name: 'Puente 2030 Sin Temporada',
            start_date: '2030-05-01',
            end_date: '2030-05-04',
            price_per_night: 250,
            min_stay: 3
        },
        // 4. Periodo histórico sin temporada
        {
            id: 'p-hist-out',
            house_id: 'gredos',
            name: 'Periodo Pasado 2025',
            start_date: '2025-04-10',
            end_date: '2025-04-13',
            price_per_night: 190,
            min_stay: 2
        }
    ];

    const grouped = p7c6.groupSpecialPeriodsBySeason({
        periods: mixedPeriods,
        seasons,
        todayStr: '2026-10-12'
    });

    // El periodo que cruza temporadas aparece UNA SOLA VEZ (en Temporada 2027-2028) con advertencia visible y sin alterar fechas
    const g1 = grouped.activeSeasonGroups[0];
    const g2 = grouped.activeSeasonGroups[1];
    assert.strictEqual(g1.items.length, 2); // p-partial y p-cross
    assert.strictEqual(g2.items.length, 0); // No duplicado en la segunda temporada

    const itemPartial = g1.items.find(i => i.period.id === 'p-partial');
    assert.strictEqual(itemPartial.status, 'partial_out_of_season');
    assert.ok(itemPartial.warning.includes('Excede límites'));
    assert.strictEqual(itemPartial.period.start_date, '2027-01-29');
    assert.strictEqual(itemPartial.period.end_date, '2027-02-02');

    const itemCross = g1.items.find(i => i.period.id === 'p-cross');
    assert.strictEqual(itemCross.status, 'crosses_seasons');
    assert.ok(itemCross.warning.includes('Cruza temporadas (Temporada 2027-2028 → Temporada 2028/29)'));
    assert.strictEqual(itemCross.period.start_date, '2028-01-29');
    assert.strictEqual(itemCross.period.end_date, '2028-02-03');

    // El periodo completamente fuera de temporada aparece en el grupo separado outOfSeasonGroup
    assert.ok(grouped.outOfSeasonGroup !== null);
    assert.strictEqual(grouped.outOfSeasonGroup.items.length, 1);
    assert.strictEqual(grouped.outOfSeasonGroup.items[0].period.id, 'p-out');
    assert.strictEqual(grouped.outOfSeasonGroup.items[0].status, 'out_of_season');

    // El periodo histórico aparece en historicalGroups
    assert.strictEqual(grouped.historicalCount, 1);
    assert.strictEqual(grouped.historicalGroups[0].items[0].period.id, 'p-hist-out');

    // Caso sin temporadas configuradas en la casa (seasons = []): todos los periodos activos van a outOfSeasonGroup sin perderse ninguno
    const groupedNoSeasons = p7c6.groupSpecialPeriodsBySeason({
        periods: mixedPeriods.slice(0, 3),
        seasons: [],
        todayStr: '2026-10-12'
    });
    assert.strictEqual(groupedNoSeasons.activeSeasonGroups.length, 0);
    assert.strictEqual(groupedNoSeasons.outOfSeasonGroup.items.length, 3);
});

await asyncTest('P7-C9D Test 6: Simplificación visual de las tarjetas de Periodos Especiales (sin etiquetas redundantes y conservando advertencias y detalles)', async () => {
    const fsMod = await import('fs');
    const settingsSrc = fsMod.readFileSync(new URL('./src/pages/Settings.jsx', import.meta.url), 'utf8');

    // Extraer el bloque de renderCompactPeriodCard
    const startIdx = settingsSrc.indexOf('const renderCompactPeriodCard =');
    const endIdx = settingsSrc.indexOf('const renderSeasonGroupAccordion =', startIdx);
    assert.ok(startIdx !== -1 && endIdx > startIdx, 'renderCompactPeriodCard presente');

    const cardCode = settingsSrc.slice(startIdx, endIdx);

    // 1. Verificar que se han eliminado las etiquetas redundantes de las tarjetas individuales
    assert.strictEqual(cardCode.includes('Tarifas variables por día'), false, 'Etiqueta Tarifas variables por día eliminada');
    assert.strictEqual(cardCode.includes('getPeriodBadge'), false, 'Etiquetas En vigor / Próximo / Histórico eliminadas de la tarjeta individual');
    assert.strictEqual(settingsSrc.includes('const getPeriodBadge ='), false, 'Función getPeriodBadge eliminada de Periodos Especiales');

    // 2. Verificar que se conservan nombre, fechas, precios, estancias mínimas, advertencias, tira diaria y botones Editar/Eliminar
    assert.ok(cardCode.includes('{period.name}'), 'Conserva nombre del periodo');
    assert.ok(cardCode.includes('{formatDateSpanish(period.start_date)} → {formatDateSpanish(period.end_date)}'), 'Conserva fechas del periodo');
    assert.ok(cardCode.includes('{summary.priceLabel}'), 'Conserva resumen de precios');
    assert.ok(cardCode.includes('{summary.minStayLabel}'), 'Conserva resumen de estancia mínima');
    assert.ok(cardCode.includes('⚠️ {item.warning}'), 'Conserva advertencia de cruce/fuera de temporada');
    assert.ok(cardCode.includes('summary.days') && (cardCode.includes('summary.days.map') || cardCode.includes('splitSpecialPeriodDaysIntoRows') || cardCode.includes('chunkSpecialPeriodDays')), 'Conserva tira de detalle diario para tarifas variables');
    assert.ok(cardCode.includes('handleStartEditSpecialPeriod(period)'), 'Conserva botón Editar');
    assert.ok(cardCode.includes('handleDeleteSpecialPeriod(period)'), 'Conserva botón Eliminar');
});


// ============================================================================
// P7-D3 — Herencia independiente de precios y estancia mínima (Motor y API)
// ============================================================================

const seasonAgosto2027 = {
    id: 's-gredos-2027-2028',
    house_id: 'gredos',
    name: 'Temporada 2027-2028',
    start_date: '2027-02-01',
    end_date: '2028-01-31',
    price_weekday: 180,
    price_weekend: 220,
    price_weekly: 900,
    price_monthly: 2900,
    min_stay: 2
};

await asyncTest('P7-D3 Test 1: Agosto 2027 con min_stay = 6 y precios heredados (laborables de domingo a jueves y fines de semana viernes/sábado, o Tarifa Maestra si no hay temporada)', async () => {
    const specialAgostoHeaderNull = {
        id: 'sp-agosto-2027-header',
        house_id: 'gredos',
        name: 'Agosto 2027',
        start_date: '2027-08-01',
        end_date: '2027-08-31',
        price_per_night: null,
        min_stay: 6,
        daily_rates: null
    };

    // 2027-08-01 (Domingo -> laborable 180), 2027-08-02 (Lunes -> 180), 2027-08-05 (Jueves -> 180)
    for (const weekdayDate of ['2027-08-01', '2027-08-02', '2027-08-05']) {
        const rate = resolveEffectiveRate({
            dateStr: weekdayDate,
            houseId: 'gredos',
            pricingSeasons: [seasonAgosto2027],
            pricingSpecialPeriods: [specialAgostoHeaderNull]
        });
        assert.strictEqual(rate.price, 180, `Expected weekday price 180 on ${weekdayDate}`);
        assert.strictEqual(rate.minStay, 6, `Expected minStay 6 on ${weekdayDate}`);
        assert.strictEqual(rate.source, 'season', `Expected source 'season' on ${weekdayDate}`);
        assert.strictEqual(rate.label, 'Laborable');
    }

    // 2027-08-06 (Viernes -> fin de semana 220), 2027-08-07 (Sábado -> fin de semana 220)
    for (const weekendDate of ['2027-08-06', '2027-08-07']) {
        const rate = resolveEffectiveRate({
            dateStr: weekendDate,
            houseId: 'gredos',
            pricingSeasons: [seasonAgosto2027],
            pricingSpecialPeriods: [specialAgostoHeaderNull]
        });
        assert.strictEqual(rate.price, 220, `Expected weekend price 220 on ${weekendDate}`);
        assert.strictEqual(rate.minStay, 6, `Expected minStay 6 on ${weekendDate}`);
        assert.strictEqual(rate.source, 'season', `Expected source 'season' on ${weekendDate}`);
        assert.strictEqual(rate.label, 'Fin de sem.');
    }

    // Si no existe Temporada Base aplicable, hereda el precio de Tarifa Maestra manteniendo minStay = 6
    const rateMasterFallback = resolveEffectiveRate({
        dateStr: '2027-08-06',
        houseId: 'gredos',
        house: { id: 'gredos', price_night: 165 },
        pricingSeasons: [],
        pricingSpecialPeriods: [specialAgostoHeaderNull]
    });
    assert.strictEqual(rateMasterFallback.price, 165);
    assert.strictEqual(rateMasterFallback.minStay, 6);
    assert.strictEqual(rateMasterFallback.source, 'master');
    assert.strictEqual(rateMasterFallback.label, 'Base');
});

await asyncTest('P7-D3 Test 2: Agosto 2027 rechaza estancia de 5 noches (MIN_STAY_NOT_MET) y aplica tarifas semanales de 6 noches y mensuales de 28 noches (Decisión D1)', async () => {
    // Generar daily_rates con { price: null, min_stay: 6 } para los 31 días de agosto 2027
    const augustDailyRates = {};
    for (let d = 1; d <= 31; d++) {
        const dateKey = `2027-08-${String(d).padStart(2, '0')}`;
        augustDailyRates[dateKey] = { price: null, min_stay: 6 };
    }

    const specialAgostoDailyNull = {
        id: 'sp-agosto-2027-daily',
        house_id: 'gredos',
        name: 'Agosto 2027',
        start_date: '2027-08-01',
        end_date: '2027-08-31',
        price_per_night: null,
        min_stay: 6,
        daily_rates: augustDailyRates
    };

    // 1. Estancia de 5 noches en agosto 2027 -> rechazada por estancia mínima de 6 noches
    const stay5Nights = calculateStayPricing({
        houseId: 'gredos',
        checkIn: '2027-08-02',
        checkOut: '2027-08-07',
        pricingSeasons: [seasonAgosto2027],
        pricingSpecialPeriods: [specialAgostoDailyNull]
    });
    assert.strictEqual(stay5Nights.isEligible, false);
    assert.strictEqual(stay5Nights.nightsCount, 5);
    assert.strictEqual(stay5Nights.minStayRequired, 6);
    assert.ok(stay5Nights.reasons.includes('MIN_STAY_NOT_MET'));

    // 2. Estancia de 6 noches en agosto 2027 -> elegible y aplica paquete semanal de Temporada Base (900 €) según Decisión D1
    const stay6Nights = calculateStayPricing({
        houseId: 'gredos',
        checkIn: '2027-08-02',
        checkOut: '2027-08-08',
        pricingSeasons: [seasonAgosto2027],
        pricingSpecialPeriods: [specialAgostoDailyNull]
    });
    assert.strictEqual(stay6Nights.isEligible, true);
    assert.strictEqual(stay6Nights.nightsCount, 6);
    assert.strictEqual(stay6Nights.minStayRequired, 6);
    assert.strictEqual(stay6Nights.hasSpecialPeriod, false);
    assert.strictEqual(stay6Nights.pricingMethod, 'weekly_package');
    assert.strictEqual(stay6Nights.totalPrice, 900);
    assert.strictEqual(stay6Nights.breakdown.dailySum, 1160); // 4 laborables (180) + 2 fin de semana (220)
    assert.strictEqual(stay6Nights.breakdown.packageBreakdown.packageType, 'weekly');
    assert.strictEqual(stay6Nights.breakdown.packageBreakdown.weeklyPrice, 900);

    // 3. Estancia de 28 noches en agosto 2027 -> elegible y aplica paquete mensual de Temporada Base (2900 €) según Decisión D1
    const stay28Nights = calculateStayPricing({
        houseId: 'gredos',
        checkIn: '2027-08-01',
        checkOut: '2027-08-29',
        pricingSeasons: [seasonAgosto2027],
        pricingSpecialPeriods: [specialAgostoDailyNull]
    });
    assert.strictEqual(stay28Nights.isEligible, true);
    assert.strictEqual(stay28Nights.nightsCount, 28);
    assert.strictEqual(stay28Nights.minStayRequired, 6);
    assert.strictEqual(stay28Nights.hasSpecialPeriod, false);
    assert.strictEqual(stay28Nights.pricingMethod, 'monthly_package');
    assert.strictEqual(stay28Nights.totalPrice, 2900);
    assert.strictEqual(stay28Nights.breakdown.packageBreakdown.packageType, 'monthly');
    assert.strictEqual(stay28Nights.breakdown.packageBreakdown.monthlyPrice, 2900);
});

await asyncTest('P7-D3 Test 3: Periodo especial con precio explícito y estancia mínima heredada (min_stay = null) + desactivación de paquetes cuando existe precio explícito', async () => {
    const specialPriceOnly = {
        id: 'sp-price-only',
        house_id: 'gredos',
        name: 'Evento Especial Agosto',
        start_date: '2027-08-10',
        end_date: '2027-08-16',
        price_per_night: 265,
        min_stay: null,
        daily_rates: null
    };

    const rDay = resolveEffectiveRate({
        dateStr: '2027-08-11',
        houseId: 'gredos',
        pricingSeasons: [seasonAgosto2027],
        pricingSpecialPeriods: [specialPriceOnly]
    });
    assert.strictEqual(rDay.price, 265);
    assert.strictEqual(rDay.minStay, 2); // Heredado de seasonAgosto2027.min_stay
    assert.strictEqual(rDay.source, 'special');
    assert.strictEqual(rDay.label, 'Evento Especial Agosto');

    // Estancia de 2 noches es elegible (heredó min_stay = 2 de la temporada)
    const stay2Nights = calculateStayPricing({
        houseId: 'gredos',
        checkIn: '2027-08-10',
        checkOut: '2027-08-12',
        pricingSeasons: [seasonAgosto2027],
        pricingSpecialPeriods: [specialPriceOnly]
    });
    assert.strictEqual(stay2Nights.isEligible, true);
    assert.strictEqual(stay2Nights.minStayRequired, 2);
    assert.strictEqual(stay2Nights.totalPrice, 530);

    // Estancia de 6 noches bajo P7-E2C.7 aplica paquete semanal (960 € de seasonAgosto2027) sin desactivación automática
    const stay6NightsSpecialPrice = calculateStayPricing({
        houseId: 'gredos',
        checkIn: '2027-08-10',
        checkOut: '2027-08-16',
        pricingSeasons: [seasonAgosto2027],
        pricingSpecialPeriods: [specialPriceOnly]
    });
    assert.strictEqual(stay6NightsSpecialPrice.isEligible, true);
    assert.strictEqual(stay6NightsSpecialPrice.hasSpecialPeriod, true);
    assert.strictEqual(stay6NightsSpecialPrice.pricingMethod, 'weekly_package');
    assert.strictEqual(stay6NightsSpecialPrice.totalPrice, 900);
    assert.strictEqual(stay6NightsSpecialPrice.breakdown.dailySum, 265 * 6);
});

await asyncTest('P7-D3 Test 4: Periodo especial mixto por días y diferenciación estricta entre entrada diaria ausente vs entrada diaria con null explícito', async () => {
    const specialMixed = {
        id: 'sp-mixed-august',
        house_id: 'gredos',
        name: 'Agosto Mixto',
        start_date: '2027-08-10',
        end_date: '2027-08-13',
        price_per_night: 250,
        min_stay: 4,
        daily_rates: {
            // '2027-08-10' (Martes) ausente en daily_rates -> cae a la cabecera del periodo (price: 250, min_stay: 4)
            '2027-08-11': { price: null, min_stay: 6 }, // Miércoles: price: null explícito -> hereda de Temporada Base (180), NO cae a cabecera 250
            '2027-08-12': { price: 295, min_stay: null }, // Jueves: min_stay: null explícito -> hereda de Temporada Base (2), NO cae a cabecera 4
            '2027-08-13': { price: null, min_stay: null } // Viernes: ambos null explícitos -> hereda fin de semana (220) y min_stay (2) de Temporada Base
        }
    };

    const r10 = resolveEffectiveRate({
        dateStr: '2027-08-10',
        houseId: 'gredos',
        pricingSeasons: [seasonAgosto2027],
        pricingSpecialPeriods: [specialMixed]
    });
    assert.strictEqual(r10.price, 250);
    assert.strictEqual(r10.minStay, 4);
    assert.strictEqual(r10.source, 'special');

    const r11 = resolveEffectiveRate({
        dateStr: '2027-08-11',
        houseId: 'gredos',
        pricingSeasons: [seasonAgosto2027],
        pricingSpecialPeriods: [specialMixed]
    });
    assert.strictEqual(r11.price, 180);
    assert.strictEqual(r11.minStay, 6);
    assert.strictEqual(r11.source, 'season');
    assert.strictEqual(r11.label, 'Laborable');

    const r12 = resolveEffectiveRate({
        dateStr: '2027-08-12',
        houseId: 'gredos',
        pricingSeasons: [seasonAgosto2027],
        pricingSpecialPeriods: [specialMixed]
    });
    assert.strictEqual(r12.price, 295);
    assert.strictEqual(r12.minStay, 2);
    assert.strictEqual(r12.source, 'special');
    assert.strictEqual(r12.label, 'Agosto Mixto');

    const r13 = resolveEffectiveRate({
        dateStr: '2027-08-13',
        houseId: 'gredos',
        pricingSeasons: [seasonAgosto2027],
        pricingSpecialPeriods: [specialMixed]
    });
    assert.strictEqual(r13.price, 220);
    assert.strictEqual(r13.minStay, 2);
    assert.strictEqual(r13.source, 'season');
    assert.strictEqual(r13.label, 'Fin de sem.');
});

await asyncTest('P7-D3 Test 5: Prioridad de calendar_settings (override manual de día) sobre periodo especial con herencia', async () => {
    const specialAgosto = {
        id: 'sp-agosto-override',
        house_id: 'gredos',
        name: 'Agosto 2027',
        start_date: '2027-08-01',
        end_date: '2027-08-31',
        price_per_night: null,
        min_stay: 6,
        daily_rates: null
    };

    const manualSettings = [
        {
            house_id: 'gredos',
            date: '2027-08-14',
            price_override: 320,
            min_stay: 4,
            is_blocked: false
        },
        {
            house_id: 'gredos',
            date: '2027-08-15',
            price_override: null,
            min_stay: 8,
            is_blocked: false
        }
    ];

    // 2027-08-14: precio manual (320) gana sobre herencia; minStay = max(6, 4) = 6
    const r14 = resolveEffectiveRate({
        dateStr: '2027-08-14',
        houseId: 'gredos',
        pricingSeasons: [seasonAgosto2027],
        pricingSpecialPeriods: [specialAgosto],
        calendarSettings: manualSettings
    });
    assert.strictEqual(r14.price, 320);
    assert.strictEqual(r14.minStay, 6);
    assert.strictEqual(r14.source, 'manual');
    assert.strictEqual(r14.hasOverride, true);

    // 2027-08-15: sin price_override manual, hereda precio de temporada (180 domingo) y minStay sube a max(6, 8) = 8
    const r15 = resolveEffectiveRate({
        dateStr: '2027-08-15',
        houseId: 'gredos',
        pricingSeasons: [seasonAgosto2027],
        pricingSpecialPeriods: [specialAgosto],
        calendarSettings: manualSettings
    });
    assert.strictEqual(r15.price, 180);
    assert.strictEqual(r15.minStay, 8);
    assert.strictEqual(r15.source, 'season');
    assert.strictEqual(r15.hasOverride, true);
});

await asyncTest('P7-D3 Test 6: API POST y PATCH soportan herencia independiente (null), preservan null en daily_rates y rechazan periodos vacíos o valores <= 0', async () => {
    const { client, state } = createMockSupabase();

    // 1. POST con price_per_night = null, min_stay = 6 y daily_rates con { price: null, min_stay: 6 }
    const resPostAgosto = createMockRes();
    await specialPeriodsHandler(
        {
            method: 'POST',
            body: {
                house_id: 'gredos',
                name: 'Agosto 2027',
                start_date: '2027-08-01',
                end_date: '2027-08-03',
                price_per_night: null,
                min_stay: 6,
                daily_rates: {
                    '2027-08-01': { price: null, min_stay: 6 },
                    '2027-08-02': { price: null, min_stay: 6 },
                    '2027-08-03': { price: null, min_stay: 6 }
                }
            }
        },
        resPostAgosto,
        { verifyGlobalAuth: mockAuthOk, getSupabaseBackendClient: () => client }
    );
    assert.strictEqual(resPostAgosto.statusCode, 201);
    assert.strictEqual(state.insertedPayloads.length, 1);
    assert.strictEqual(state.insertedPayloads[0].price_per_night, null);
    assert.strictEqual(state.insertedPayloads[0].min_stay, 6);
    assert.deepStrictEqual(state.insertedPayloads[0].daily_rates['2027-08-01'], { price: null, min_stay: 6 });

    // 2. POST con price_per_night = 240, min_stay = null, daily_rates = null
    const resPostPriceOnly = createMockRes();
    await specialPeriodsHandler(
        {
            method: 'POST',
            body: {
                house_id: 'valles',
                name: 'Puente Precio Fijo',
                start_date: '2027-09-10',
                end_date: '2027-09-12',
                price_per_night: 240,
                min_stay: null,
                daily_rates: null
            }
        },
        resPostPriceOnly,
        { verifyGlobalAuth: mockAuthOk, getSupabaseBackendClient: () => client }
    );
    assert.strictEqual(resPostPriceOnly.statusCode, 201);
    assert.strictEqual(state.insertedPayloads[1].price_per_night, 240);
    assert.strictEqual(state.insertedPayloads[1].min_stay, null);

    // 3. POST de periodo completamente vacío (cabecera null/null y daily_rates null) -> 400
    const resPostEmptyHeader = createMockRes();
    await specialPeriodsHandler(
        {
            method: 'POST',
            body: {
                house_id: 'gredos',
                name: 'Periodo Vacío',
                start_date: '2027-10-01',
                end_date: '2027-10-03',
                price_per_night: null,
                min_stay: null,
                daily_rates: null
            }
        },
        resPostEmptyHeader,
        { verifyGlobalAuth: mockAuthOk, getSupabaseBackendClient: () => client }
    );
    assert.strictEqual(resPostEmptyHeader.statusCode, 400);
    assert.ok(resPostEmptyHeader.body.error.includes('no puede estar vacío'));

    // 4. POST de periodo con daily_rates donde todos los días son { price: null, min_stay: null } -> 400
    const resPostEmptyDaily = createMockRes();
    await specialPeriodsHandler(
        {
            method: 'POST',
            body: {
                house_id: 'gredos',
                name: 'Periodo Diario Vacío',
                start_date: '2027-10-01',
                end_date: '2027-10-02',
                price_per_night: null,
                min_stay: null,
                daily_rates: {
                    '2027-10-01': { price: null, min_stay: null },
                    '2027-10-02': { price: null, min_stay: null }
                }
            }
        },
        resPostEmptyDaily,
        { verifyGlobalAuth: mockAuthOk, getSupabaseBackendClient: () => client }
    );
    assert.strictEqual(resPostEmptyDaily.statusCode, 400);
    assert.ok(resPostEmptyDaily.body.error.includes('no puede estar vacío'));

    // 5. PATCH actualizando un periodo clásico para que herede el precio (price_per_night: null) manteniendo min_stay: 6
    const existingPeriod = {
        id: '6cacaa70-60ed-4136-9d7a-b688b11f0a83',
        house_id: 'gredos',
        name: 'Agosto 2027',
        start_date: '2027-08-01',
        end_date: '2027-08-31',
        price_per_night: 250,
        min_stay: 6,
        daily_rates: null
    };
    const { client: patchClient, state: patchState } = createMockSupabase({ currentPeriod: existingPeriod });
    const resPatchInheritPrice = createMockRes();
    await specialPeriodsHandler(
        {
            method: 'PATCH',
            query: { id: existingPeriod.id },
            body: { price_per_night: null }
        },
        resPatchInheritPrice,
        { verifyGlobalAuth: mockAuthOk, getSupabaseBackendClient: () => patchClient }
    );
    assert.strictEqual(resPatchInheritPrice.statusCode, 200);
    assert.strictEqual(patchState.updatedPayloads.length, 1);
    assert.strictEqual(patchState.updatedPayloads[0].price_per_night, null);

    // 6. PATCH que dejaría tanto price_per_night como min_stay en null con daily_rates null -> 400
    const resPatchMakeEmpty = createMockRes();
    await specialPeriodsHandler(
        {
            method: 'PATCH',
            query: { id: existingPeriod.id },
            body: { price_per_night: null, min_stay: null }
        },
        resPatchMakeEmpty,
        { verifyGlobalAuth: mockAuthOk, getSupabaseBackendClient: () => patchClient }
    );
    assert.strictEqual(resPatchMakeEmpty.statusCode, 400);
    assert.strictEqual(patchState.updatedPayloads.length, 1);
});

// ============================================================================
// P7-D4 — Interfaz de Periodos Especiales con herencia independiente (Settings.jsx)
// ============================================================================

await asyncTest('P7-D4 Test 1: Configuración de Agosto 2027 en el editor UI con precio común vacío (heredado) y estancia mínima de 6 noches (sin convertir null en 0)', async () => {
    let form = p7c6.createInitialSpecialPeriodForm();
    form.name = 'Agosto 2027';
    // Precio común se deja vacío ('') para heredar de Temporada Base; estancia mínima común se fija en '6'
    form = p7c6.applySpecialPeriodCommonValueChange(form, 'price_per_night', '');
    form = p7c6.applySpecialPeriodCommonValueChange(form, 'min_stay', '6');

    const rStart = p7c6.applySpecialPeriodDateChange(form, 'start_date', '2027-08-01');
    const rEnd = p7c6.applySpecialPeriodDateChange(rStart.form, 'end_date', '2027-08-31');
    form = rEnd.form;

    assert.strictEqual(Object.keys(form.daily_rates).length, 31);
    assert.deepStrictEqual(form.daily_rates['2027-08-01'], { price: '', min_stay: '6' });
    assert.deepStrictEqual(form.daily_rates['2027-08-06'], { price: '', min_stay: '6' });

    const validation = p7c6.validateAndBuildSpecialPeriodPayload({
        form,
        houseId: 'gredos',
        existingPeriods: []
    });

    assert.strictEqual(validation.valid, true);
    assert.strictEqual(validation.payload.price_per_night, null, 'price_per_night debe ser null, nunca 0');
    assert.strictEqual(validation.payload.min_stay, 6);
    assert.strictEqual(validation.payload.daily_rates['2027-08-01'].price, null, 'El precio diario heredado debe ser null, nunca 0');
    assert.strictEqual(validation.payload.daily_rates['2027-08-01'].min_stay, 6);
    assert.strictEqual(validation.payload.daily_rates['2027-08-06'].price, null);
    assert.strictEqual(validation.payload.daily_rates['2027-08-06'].min_stay, 6);

    // Verificar referencia visual de herencia (Dom–Jue 180 € vs Vie–Sáb 220 €) y resumen en tarjeta
    const previewThu = p7c6.resolveSpecialDayInheritancePreview({
        dateStr: '2027-08-05',
        houseId: 'gredos',
        pricingSeasons: [seasonAgosto2027]
    });
    assert.strictEqual(previewThu.inheritedPrice, 180);
    assert.strictEqual(previewThu.inheritedPriceShortLabel, 'Dom–Jue');
    assert.strictEqual(previewThu.inheritedMinStay, 2);

    const previewFri = p7c6.resolveSpecialDayInheritancePreview({
        dateStr: '2027-08-06',
        houseId: 'gredos',
        pricingSeasons: [seasonAgosto2027]
    });
    assert.strictEqual(previewFri.inheritedPrice, 220);
    assert.strictEqual(previewFri.inheritedPriceShortLabel, 'Vie–Sáb');

    const cardSummary = p7c6.summarizeSpecialPeriodRates(validation.payload, {
        pricingSeasons: [seasonAgosto2027]
    });
    assert.strictEqual(cardSummary.priceLabel, 'Heredado (180–220 €)');
    assert.strictEqual(cardSummary.minStayLabel, '6 noches');
});

await asyncTest('P7-D4 Test 2: Diferenciación entre día sin entrada propia y día con null explícito al editar, y rechazo de periodo completamente vacío o valores <= 0', async () => {
    // Periodo con cabecera (price_per_night: 250, min_stay: 4), donde:
    // - 2027-08-10 no tiene entrada en daily_rates -> hereda cabecera (250 / 4)
    // - 2027-08-11 tiene { price: null, min_stay: 6 } -> salta el precio común (250) y queda vacío ('') para heredar de temporada
    // - 2027-08-12 tiene { price: 290, min_stay: null } -> salta la estancia común (4) y queda vacía ('') para heredar de temporada
    const mixedStoredPeriod = {
        id: 'sp-mixed-edit',
        house_id: 'gredos',
        name: 'Agosto Mixto',
        start_date: '2027-08-10',
        end_date: '2027-08-12',
        price_per_night: 250,
        min_stay: 4,
        daily_rates: {
            '2027-08-11': { price: null, min_stay: 6 },
            '2027-08-12': { price: 290, min_stay: null }
        }
    };

    const editForm = p7c6.createEditSpecialPeriodForm(mixedStoredPeriod);
    assert.deepStrictEqual(editForm.daily_rates['2027-08-10'], { price: '250', min_stay: '4' });
    assert.deepStrictEqual(editForm.daily_rates['2027-08-11'], { price: '', min_stay: '6' });
    assert.deepStrictEqual(editForm.daily_rates['2027-08-12'], { price: '290', min_stay: '' });

    // Al guardar sin cambios, conserva exactamente null en los días con herencia explícita
    const rebuilt = p7c6.validateAndBuildSpecialPeriodPayload({
        form: editForm,
        houseId: 'gredos',
        existingPeriods: [mixedStoredPeriod],
        editingId: mixedStoredPeriod.id
    });
    assert.strictEqual(rebuilt.valid, true);
    assert.deepStrictEqual(rebuilt.payload.daily_rates['2027-08-10'], { price: 250, min_stay: 4 });
    assert.deepStrictEqual(rebuilt.payload.daily_rates['2027-08-11'], { price: null, min_stay: 6 });
    assert.deepStrictEqual(rebuilt.payload.daily_rates['2027-08-12'], { price: 290, min_stay: null });

    // Rechazo de periodo completamente vacío (ni precio ni estancia mínima en ningún día)
    let emptyForm = p7c6.createInitialSpecialPeriodForm();
    emptyForm.name = 'Vacío';
    emptyForm = p7c6.applySpecialPeriodCommonValueChange(emptyForm, 'price_per_night', '');
    emptyForm = p7c6.applySpecialPeriodCommonValueChange(emptyForm, 'min_stay', '');
    emptyForm = p7c6.applySpecialPeriodDateChange(emptyForm, 'start_date', '2027-09-01').form;
    emptyForm = p7c6.applySpecialPeriodDateChange(emptyForm, 'end_date', '2027-09-02').form;

    const emptyRes = p7c6.validateAndBuildSpecialPeriodPayload({
        form: emptyForm,
        houseId: 'gredos',
        existingPeriods: []
    });
    assert.strictEqual(emptyRes.valid, false);
    assert.ok(emptyRes.error.includes('completamente vacío'));
});

await asyncTest('P7-D4 Test 3: Conservación intacta de los 5 periodos especiales reales existentes y advertencia de ajustes manuales en calendar_settings', async () => {
    const snapshotPeriods = [
        {
            id: '6cacaa70-60ed-4136-9d7a-b688b11f0a83',
            house_id: 'gredos',
            name: 'Puente San Jose',
            start_date: '2027-03-18',
            end_date: '2027-03-21',
            price_per_night: 202.5,
            min_stay: 9,
            daily_rates: {
                '2027-03-18': { price: 202.5, min_stay: 9 },
                '2027-03-19': { price: 202.5, min_stay: 9 },
                '2027-03-20': { price: 202.5, min_stay: 9 },
                '2027-03-21': { price: 180, min_stay: 9 }
            }
        },
        {
            id: '9f77ef40-6711-47b7-a4b3-2cdf415182cc',
            house_id: 'gredos',
            name: 'Semana Santa',
            start_date: '2027-03-23',
            end_date: '2027-03-27',
            price_per_night: 250,
            min_stay: 9,
            daily_rates: {
                '2027-03-23': { price: 180, min_stay: 9 },
                '2027-03-24': { price: 180, min_stay: 9 },
                '2027-03-25': { price: 250, min_stay: 9 },
                '2027-03-26': { price: 250, min_stay: 9 },
                '2027-03-27': { price: 202.5, min_stay: 9 }
            }
        },
        {
            id: '09e7260e-ffba-42fd-afd0-cebe6a7382c3',
            house_id: 'gredos',
            name: 'Desconocido',
            start_date: '2027-04-22',
            end_date: '2027-04-24',
            price_per_night: 202.5,
            min_stay: 3,
            daily_rates: {
                '2027-04-22': { price: 202.5, min_stay: 3 },
                '2027-04-23': { price: 202.5, min_stay: 3 },
                '2027-04-24': { price: 202.5, min_stay: 3 }
            }
        },
        {
            id: '3dd2fbf4-8c91-42f2-b251-34cc9bfbc001',
            house_id: 'gredos',
            name: 'Puente 1 de Mayo',
            start_date: '2027-04-30',
            end_date: '2027-05-02',
            price_per_night: 202.5,
            min_stay: 3,
            daily_rates: {
                '2027-04-30': { price: 202.5, min_stay: 3 },
                '2027-05-01': { price: 202.5, min_stay: 3 },
                '2027-05-02': { price: 202.5, min_stay: 3 }
            }
        },
        {
            id: 'c92078ac-ea9c-413d-957f-156dbe7a0ccc',
            house_id: 'gredos',
            name: 'Festival',
            start_date: '2027-07-02',
            end_date: '2027-07-03',
            price_per_night: 300,
            min_stay: 2,
            daily_rates: {
                '2027-07-02': { price: 300, min_stay: 2 },
                '2027-07-03': { price: 300, min_stay: 2 }
            }
        }
    ];
    assert.strictEqual(snapshotPeriods.length, 5);

    for (const sp of snapshotPeriods) {
        const editForm = p7c6.createEditSpecialPeriodForm(sp);
        const validation = p7c6.validateAndBuildSpecialPeriodPayload({
            form: editForm,
            houseId: sp.house_id,
            existingPeriods: snapshotPeriods,
            editingId: sp.id
        });
        assert.strictEqual(validation.valid, true, `El periodo existente "${sp.name}" debe validarse sin errores`);
        assert.strictEqual(validation.payload.name, sp.name);
        assert.strictEqual(validation.payload.start_date, sp.start_date);
        assert.strictEqual(validation.payload.end_date, sp.end_date);
        assert.strictEqual(validation.payload.price_per_night, Number(sp.price_per_night));
        assert.strictEqual(validation.payload.min_stay, Number(sp.min_stay));
        assert.deepStrictEqual(validation.payload.daily_rates, sp.daily_rates);
    }

    // Verificar advertencia cuando existen ajustes manuales en calendar_settings dentro del rango del periodo especial
    const manualWarn = p7c6.getSpecialPeriodManualOverridesSummary({
        startDate: '2027-08-01',
        endDate: '2027-08-31',
        houseId: 'gredos',
        calendarSettings: [
            { house_id: 'gredos', date: '2027-08-14', price_override: 310, min_stay: 6, is_blocked: false },
            { house_id: 'valles', date: '2027-08-15', price_override: 400, min_stay: 6, is_blocked: false } // otra casa -> ignorado
        ]
    });
    assert.strictEqual(manualWarn.count, 1);
    assert.deepStrictEqual(manualWarn.dates, ['2027-08-14']);
    assert.ok(manualWarn.message.includes('14/08/2027'));
    assert.ok(manualWarn.message.includes('prioridad'));
});

// ============================================================================
// P7-D6 — Distribución de días en filas de máximo 7 columnas
// ============================================================================

await asyncTest('P7-D6 Test 1: Navidad 20/12/2027 al 02/01/2028: exactamente 14 días distribuidos en 2 filas de 7', async () => {
    const dates = p7c6.generateSpecialPeriodDates('2027-12-20', '2028-01-02');
    assert.strictEqual(dates.length, 14, 'El periodo de Navidad debe contener exactamente 14 días');

    const rows = p7c6.chunkSpecialPeriodDays(dates, 7);
    assert.strictEqual(rows.length, 2, '14 días deben distribuirse en exactamente 2 filas');
    assert.strictEqual(rows[0].length, 7, 'La primera fila debe contener exactamente 7 días');
    assert.strictEqual(rows[1].length, 7, 'La segunda fila debe contener exactamente 7 días');

    // Comprobar orden cronológico y fechas exactas en cada fila
    assert.strictEqual(rows[0][0], '2027-12-20');
    assert.strictEqual(rows[0][6], '2027-12-26');
    assert.strictEqual(rows[1][0], '2027-12-27');
    assert.strictEqual(rows[1][6], '2028-01-02');

    // Comprobar que ningún día se pierde o se duplica
    const flattened = rows.flat();
    assert.deepStrictEqual(flattened, dates);

    // Comprobar también el alias splitSpecialPeriodDaysIntoRows
    const splitRows = p7c6.splitSpecialPeriodDaysIntoRows(dates, 7);
    assert.deepStrictEqual(splitRows, rows);
});

await asyncTest('P7-D6 Test 2: Periodo de 8 días: una fila de 7 y otra de 1', async () => {
    const dates = p7c6.generateSpecialPeriodDates('2027-08-01', '2027-08-08');
    assert.strictEqual(dates.length, 8);

    const rows = p7c6.chunkSpecialPeriodDays(dates, 7);
    assert.strictEqual(rows.length, 2, '8 días deben dividirse en exactamente 2 filas');
    assert.strictEqual(rows[0].length, 7, 'Fila 1 debe tener 7 días');
    assert.strictEqual(rows[1].length, 1, 'Fila 2 debe tener 1 día');
    assert.strictEqual(rows[0][0], '2027-08-01');
    assert.strictEqual(rows[0][6], '2027-08-07');
    assert.strictEqual(rows[1][0], '2027-08-08');
    assert.deepStrictEqual(rows.flat(), dates);
});

await asyncTest('P7-D6 Test 3: Periodo de 3 días: una sola fila', async () => {
    const dates = p7c6.generateSpecialPeriodDates('2027-04-22', '2027-04-24');
    assert.strictEqual(dates.length, 3);

    const rows = p7c6.chunkSpecialPeriodDays(dates, 7);
    assert.strictEqual(rows.length, 1, '3 días deben distribuirse en una única fila');
    assert.strictEqual(rows[0].length, 3);
    assert.deepStrictEqual(rows[0], ['2027-04-22', '2027-04-23', '2027-04-24']);
});

await asyncTest('P7-D6 Test 4: Periodo que cruza de diciembre a enero sin pérdida de días ni saltos', async () => {
    const dates = p7c6.generateSpecialPeriodDates('2027-12-28', '2028-01-05');
    assert.strictEqual(dates.length, 9);

    const rows = p7c6.chunkSpecialPeriodDays(dates, 7);
    assert.strictEqual(rows.length, 2);
    assert.strictEqual(rows[0].length, 7);
    assert.strictEqual(rows[1].length, 2);

    // Verificar transición de año: 31/12 seguido inmediatamente de 01/01
    assert.strictEqual(rows[0][3], '2027-12-31');
    assert.strictEqual(rows[0][4], '2028-01-01');
    assert.strictEqual(rows[0][5], '2028-01-02');
    assert.strictEqual(rows[0][6], '2028-01-03');
    assert.strictEqual(rows[1][0], '2028-01-04');
    assert.strictEqual(rows[1][1], '2028-01-05');
    assert.deepStrictEqual(rows.flat(), dates);
});

await asyncTest('P7-D6 Test 5: Edición de un periodo existente con precios y noches diferentes cada día sin alterarlos', async () => {
    // Periodo con precios y estancias variables (Semana Santa real del snapshot)
    const semanaSanta = {
        id: '9f77ef40-6711-47b7-a4b3-2cdf415182cc',
        house_id: 'gredos',
        name: 'Semana Santa',
        start_date: '2027-03-23',
        end_date: '2027-03-27',
        price_per_night: 250,
        min_stay: 9,
        daily_rates: {
            '2027-03-23': { price: 180, min_stay: 9 },
            '2027-03-24': { price: 180, min_stay: 9 },
            '2027-03-25': { price: 250, min_stay: 9 },
            '2027-03-26': { price: 250, min_stay: 9 },
            '2027-03-27': { price: 202.5, min_stay: 9 }
        }
    };

    // Al abrir en edición, se cargan exactamente sus 5 días
    const form = p7c6.createEditSpecialPeriodForm(semanaSanta);
    const formDates = Object.keys(form.daily_rates).sort();
    assert.strictEqual(formDates.length, 5);

    // Al distribuirse en filas de máximo 7 columnas, los 5 días quedan en una fila intacta
    const rows = p7c6.chunkSpecialPeriodDays(formDates, 7);
    assert.strictEqual(rows.length, 1);
    assert.strictEqual(rows[0].length, 5);

    // Comprobar que los valores diarios no se alteran al validar y reconstruir
    const validation = p7c6.validateAndBuildSpecialPeriodPayload({
        form,
        houseId: semanaSanta.house_id,
        existingPeriods: [semanaSanta],
        editingId: semanaSanta.id
    });

    assert.strictEqual(validation.valid, true);
    assert.strictEqual(validation.payload.name, 'Semana Santa');
    assert.deepStrictEqual(validation.payload.daily_rates, semanaSanta.daily_rates);
    assert.strictEqual(validation.payload.price_per_night, 250);
    assert.strictEqual(validation.payload.min_stay, 9);
});

await asyncTest('P7-D6 Test 6: Comprobación de distribución responsive en ordenador y móvil (máximo 7 columnas)', async () => {
    // 1. Escritorio (>= 768px): siempre 7 columnas
    assert.strictEqual(p7c6.calculateResponsiveSpecialPeriodColumns(1440), 7);
    assert.strictEqual(p7c6.calculateResponsiveSpecialPeriodColumns(1024), 7);
    assert.strictEqual(p7c6.calculateResponsiveSpecialPeriodColumns(768), 7);

    // 2. Tablets y pantallas intermedias: 5-6 columnas
    assert.strictEqual(p7c6.calculateResponsiveSpecialPeriodColumns(700), 6);
    assert.strictEqual(p7c6.calculateResponsiveSpecialPeriodColumns(550), 5);

    // 3. Móviles: 3-4 columnas (máximo 7)
    assert.strictEqual(p7c6.calculateResponsiveSpecialPeriodColumns(420), 4);
    assert.strictEqual(p7c6.calculateResponsiveSpecialPeriodColumns(360), 3);

    // 4. Distribución de Navidad en móvil (pantalla de 390px -> 4 columnas)
    const dates = p7c6.generateSpecialPeriodDates('2027-12-20', '2028-01-02');
    const mobileRows = p7c6.chunkSpecialPeriodDays(dates, 4);
    assert.strictEqual(mobileRows.length, 4, '14 días a 4 por fila dan 4 filas (4 + 4 + 4 + 2)');
    assert.strictEqual(mobileRows[0].length, 4);
    assert.strictEqual(mobileRows[1].length, 4);
    assert.strictEqual(mobileRows[2].length, 4);
    assert.strictEqual(mobileRows[3].length, 2);
    assert.deepStrictEqual(mobileRows.flat(), dates);

    // 5. Garantía de límites de chunkSpecialPeriodDays: nunca excede 7 ni baja de 1
    const capped10 = p7c6.chunkSpecialPeriodDays(dates, 10);
    assert.strictEqual(capped10[0].length, 7, 'No puede superar el límite de 7 columnas');

    const capped0 = p7c6.chunkSpecialPeriodDays(dates, 0);
    assert.strictEqual(capped0[0].length, 1, 'No puede ser inferior a 1 columna');

    const defaultChunk = p7c6.chunkSpecialPeriodDays(dates);
    assert.strictEqual(defaultChunk[0].length, 7, 'Por defecto debe usar 7 columnas');
});

await asyncTest('P7-D6 Test 7: Distribución de tarjetas de periodos guardados (summary.days) en filas de máximo 7', async () => {
    // Simular summary.days de un periodo de 14 días (Navidad 20/12/2027 al 02/01/2028) con tarifas variables
    const dates = p7c6.generateSpecialPeriodDates('2027-12-20', '2028-01-02');
    const fakeDays = dates.map(d => ({
        dateStr: d,
        price: 250,
        min_stay: 6
    }));

    const savedRows = p7c6.chunkSpecialPeriodDays(fakeDays, 7);
    assert.strictEqual(savedRows.length, 2);
    assert.strictEqual(savedRows[0].length, 7);
    assert.strictEqual(savedRows[1].length, 7);
    assert.strictEqual(savedRows[0][0].dateStr, '2027-12-20');
    assert.strictEqual(savedRows[1][6].dateStr, '2028-01-02');
});


// ==========================================
// 12. FASE P7-E2A.1: PRUEBAS PARA FECHAS SIN TEMPORADA BASE
// ==========================================
test('P7-E2A.1 Test 1: Fechas 100% sin temporada (2026 puro) calculan suma diaria por Tarifa Maestra sin paquetes', () => {
    const house = { id: 'gredos', price_night: 180, price_weekly: 960, price_monthly: 2200 };
    const res = calculateStayPricing({
        houseId: 'gredos',
        checkIn: '2026-10-13',
        checkOut: '2026-10-16', // 3 noches
        house,
        pricingSeasons: [],
        calendarSettings: [],
        bookings: [],
        allowOutOfSeason: true
    });
    assert.strictEqual(res.isEligible, true);
    assert.strictEqual(res.isOutOfSeason, true);
    assert.strictEqual(res.nightsCount, 3);
    assert.strictEqual(res.totalPrice, 540); // 3 * 180 €
    assert.strictEqual(res.pricingMethod, 'out_of_season_daily');
    assert.strictEqual(res.breakdown.packagePrice, null);
    assert.strictEqual(res.minStayRequired, 2);
});

test('P7-E2A.1 Test 2: Fechas sin temporada respetan ajustes manuales en calendar_settings y suman diariamente', () => {
    const house = { id: 'gredos', price_night: 180, price_weekly: 960, price_monthly: 2200 };
    const calendarSettings = [
        { house_id: 'gredos', date: '2026-10-17', price_override: 202.5, min_stay: 2 },
        { house_id: 'gredos', date: '2026-10-18', price_override: 250, min_stay: 2 }
    ];
    const res = calculateStayPricing({
        houseId: 'gredos',
        checkIn: '2026-10-16', // 180 € (Tarifa Maestra)
        checkOut: '2026-10-19', // 3 noches en total
        house,
        pricingSeasons: [],
        calendarSettings,
        bookings: [],
        allowOutOfSeason: true
    });
    assert.strictEqual(res.isEligible, true);
    assert.strictEqual(res.isOutOfSeason, true);
    assert.strictEqual(res.nightsCount, 3);
    // 180 + 202.5 + 250 = 632.5 €
    assert.strictEqual(res.totalPrice, 632.5);
    assert.strictEqual(res.hasManualOverride, true);
    assert.strictEqual(res.pricingMethod, 'out_of_season_daily');
});

test('P7-E2A.1 Test 3: Estancia mixta (fecha con temporada + fecha sin temporada) calcula suma diaria y desactiva paquetes', () => {
    const house = { id: 'gredos', price_night: 180, price_weekly: 960, price_monthly: 2200 };
    const season = {
        id: 's_partial',
        house_id: 'gredos',
        start_date: '2027-01-01',
        end_date: '2027-01-15',
        price_weekday: 180,
        price_weekend: 202.5,
        min_stay: 2,
        price_weekly: 960,
        price_monthly: 2200
    };
    // Estancia del 14 al 17 de enero (2 noches en temporada, 1 noche fuera)
    const res = calculateStayPricing({
        houseId: 'gredos',
        checkIn: '2027-01-14',
        checkOut: '2027-01-17', // 3 noches: 14 (jueves, 180 en temp), 15 (viernes, 202.5 en temp), 16 (sábado, fuera: 180 maestra)
        house,
        pricingSeasons: [season],
        calendarSettings: [],
        bookings: [],
        allowOutOfSeason: true
    });
    assert.strictEqual(res.isEligible, true);
    assert.strictEqual(res.isOutOfSeason, true);
    assert.strictEqual(res.nightsCount, 3);
    assert.strictEqual(res.totalPrice, 562.5); // 180 + 202.5 + 180
    assert.strictEqual(res.pricingMethod, 'out_of_season_daily');
});

test('P7-E2A.1 Test 4: Fecha sin temporada con precio inválido o inexistente rechaza con INVALID_DAILY_PRICE', () => {
    // Sin casa y sin ajustes manuales
    const res = calculateStayPricing({
        houseId: 'gredos',
        checkIn: '2026-10-13',
        checkOut: '2026-10-15',
        house: null, // Sin precio maestro
        pricingSeasons: [],
        calendarSettings: [],
        bookings: [],
        allowOutOfSeason: true
    });
    assert.strictEqual(res.isEligible, false);
    assert.ok(res.reasons.includes('INVALID_DAILY_PRICE'));
    assert.strictEqual(res.totalPrice, null);
});

test('P7-E2A.1 Test 5: Fecha sin temporada con bloqueo manual rechaza con BLOCKED_DATES', () => {
    const house = { id: 'gredos', price_night: 180, price_weekly: 960, price_monthly: 2200 };
    const calendarSettings = [
        { house_id: 'gredos', date: '2026-10-14', is_blocked: true }
    ];
    const res = calculateStayPricing({
        houseId: 'gredos',
        checkIn: '2026-10-13',
        checkOut: '2026-10-16',
        house,
        pricingSeasons: [],
        calendarSettings,
        bookings: [],
        allowOutOfSeason: true
    });
    assert.strictEqual(res.isEligible, false);
    assert.ok(res.reasons.includes('BLOCKED_DATES'));
    assert.strictEqual(res.totalPrice, null);
});

test('P7-E2A.1 Test 6: Fecha sin temporada con estancia mínima no alcanzada rechaza con MIN_STAY_NOT_MET', () => {
    const house = { id: 'gredos', price_night: 180, price_weekly: 960, price_monthly: 2200 };
    const calendarSettings = [
        { house_id: 'gredos', date: '2026-10-13', min_stay: 4 }
    ];
    const res = calculateStayPricing({
        houseId: 'gredos',
        checkIn: '2026-10-13',
        checkOut: '2026-10-15', // 2 noches pero requiere 4
        house,
        pricingSeasons: [],
        calendarSettings,
        bookings: [],
        allowOutOfSeason: true
    });
    assert.strictEqual(res.isEligible, false);
    assert.ok(res.reasons.includes('MIN_STAY_NOT_MET'));
    assert.strictEqual(res.totalPrice, null);
});

test('P7-E2A.1 Test 7: Fecha sin temporada con solapamiento de reserva confirmada rechaza con OCCUPIED_DATES', () => {
    const house = { id: 'gredos', price_night: 180, price_weekly: 960, price_monthly: 2200 };
    const bookings = [
        { house_id: 'gredos', check_in: '2026-10-14', check_out: '2026-10-18' }
    ];
    const res = calculateStayPricing({
        houseId: 'gredos',
        checkIn: '2026-10-13',
        checkOut: '2026-10-16',
        house,
        pricingSeasons: [],
        calendarSettings: [],
        bookings,
        allowOutOfSeason: true
    });
    assert.strictEqual(res.isEligible, false);
    assert.ok(res.reasons.includes('OCCUPIED_DATES'));
    assert.strictEqual(res.totalPrice, null);
});


// ============================================================================
// P7-E3B — PRUEBAS DE INTEGRACIÓN DEL MOTOR COMERCIAL DEFINITIVO (REGLAS P7-E2C.7)
// ============================================================================

// House fixtures
const houseGredos2027 = { id: 'gredos', price_night: 180, price_weekly: 960, price_monthly: 2200 };
const houseValles2027 = { id: 'valles', price_night: 180, price_weekly: 960, price_monthly: 2200 };

const seasonGredos2027 = {
    id: 's-gredos-2027',
    house_id: 'gredos',
    start_date: '2027-02-01',
    end_date: '2028-01-31',
    price_weekday: 180,
    price_weekend: 202.5,
    price_weekly: 960,
    price_monthly: 2200,
    min_stay: 2
};

const seasonValles2027 = {
    id: 's-valles-2027',
    house_id: 'valles',
    start_date: '2027-02-01',
    end_date: '2028-01-31',
    price_weekday: 180,
    price_weekend: 202.5,
    price_weekly: 960,
    price_monthly: 2200,
    min_stay: 2
};

const seasonGredos2028 = {
    id: 's-gredos-2028',
    house_id: 'gredos',
    start_date: '2028-02-01',
    end_date: '2029-01-31',
    price_weekday: 180,
    price_weekend: 220,
    price_weekly: 900,
    price_monthly: 2800,
    min_stay: 2
};

// 1. Tramos ordinarios 2027 (1-5n diario, 6-27n semanal prorrateado, 28-35n mensual prorrateado)
test('P7-E3B: 5 noches en Gredos 2027 = suma diaria (900 €) sin paquetes ni suplementos', () => {
    const res = calculateStayPricing({
        houseId: 'gredos',
        checkIn: '2027-05-16',
        checkOut: '2027-05-21', // 5 noches (dom a jue a 180)
        house: houseGredos2027,
        pricingSeasons: [seasonGredos2027]
    });
    assert.strictEqual(res.isEligible, true);
    assert.strictEqual(res.nightsCount, 5);
    assert.strictEqual(res.totalPrice, 900);
    assert.strictEqual(res.pricingMethod, 'daily');
    assert.strictEqual(res.breakdown.supplements.length, 0);
});

test('P7-E3B: 6 noches en Gredos 2027 = 960 € (weekly_package)', () => {
    const res = calculateStayPricing({
        houseId: 'gredos',
        checkIn: '2027-06-01',
        checkOut: '2027-06-07', // 6 noches
        house: houseGredos2027,
        pricingSeasons: [seasonGredos2027]
    });
    assert.strictEqual(res.isEligible, true);
    assert.strictEqual(res.totalPrice, 960);
    assert.strictEqual(res.pricingMethod, 'weekly_package');
});

test('P7-E3B: 7 noches en Valles 2027 = 1.120 € ((960/6)*7 = weekly_prorated)', () => {
    const res = calculateStayPricing({
        houseId: 'valles',
        checkIn: '2027-06-01',
        checkOut: '2027-06-08', // 7 noches
        house: houseValles2027,
        pricingSeasons: [seasonValles2027]
    });
    assert.strictEqual(res.isEligible, true);
    assert.strictEqual(res.totalPrice, 1120);
    assert.strictEqual(res.pricingMethod, 'weekly_prorated');
});

test('P7-E3B: 14 noches en Gredos 2027 = 2.240 € ((960/6)*14 = weekly_prorated)', () => {
    const res = calculateStayPricing({
        houseId: 'gredos',
        checkIn: '2027-06-01',
        checkOut: '2027-06-15', // 14 noches
        house: houseGredos2027,
        pricingSeasons: [seasonGredos2027]
    });
    assert.strictEqual(res.isEligible, true);
    assert.strictEqual(res.totalPrice, 2240);
    assert.strictEqual(res.pricingMethod, 'weekly_prorated');
});

test('P7-E3B: 27 noches en Valles 2027 = 4.320 € ((960/6)*27 = weekly_prorated)', () => {
    const res = calculateStayPricing({
        houseId: 'valles',
        checkIn: '2027-06-01',
        checkOut: '2027-06-28', // 27 noches
        house: houseValles2027,
        pricingSeasons: [seasonValles2027]
    });
    assert.strictEqual(res.isEligible, true);
    assert.strictEqual(res.totalPrice, 4320);
    assert.strictEqual(res.pricingMethod, 'weekly_prorated');
});

test('P7-E3B: 28 noches en Gredos 2027 = 2.200 € (monthly_package)', () => {
    const res = calculateStayPricing({
        houseId: 'gredos',
        checkIn: '2027-06-01',
        checkOut: '2027-06-29', // 28 noches
        house: houseGredos2027,
        pricingSeasons: [seasonGredos2027]
    });
    assert.strictEqual(res.isEligible, true);
    assert.strictEqual(res.totalPrice, 2200);
    assert.strictEqual(res.pricingMethod, 'monthly_package');
});

test('P7-E3B: 29 noches en Valles 2027 = 2.278,57 € (2200 + 78.57 = monthly_prorated)', () => {
    const res = calculateStayPricing({
        houseId: 'valles',
        checkIn: '2027-06-01',
        checkOut: '2027-06-30', // 29 noches
        house: houseValles2027,
        pricingSeasons: [seasonValles2027]
    });
    assert.strictEqual(res.isEligible, true);
    assert.strictEqual(res.totalPrice, 2278.57);
    assert.strictEqual(res.pricingMethod, 'monthly_prorated');
});

test('P7-E3B: 35 noches en Gredos 2027 = 2.750 € (2200 + 7*78.57 = monthly_prorated)', () => {
    const res = calculateStayPricing({
        houseId: 'gredos',
        checkIn: '2027-06-01',
        checkOut: '2027-07-06', // 35 noches
        house: houseGredos2027,
        pricingSeasons: [seasonGredos2027]
    });
    assert.strictEqual(res.isEligible, true);
    assert.strictEqual(res.totalPrice, 2750);
    assert.strictEqual(res.pricingMethod, 'monthly_prorated');
});

// 2. Gredos 2028 (Semanal 900 €, Mensual 2.800 €)
test('P7-E3B: 7 noches en Gredos 2028 = 1.050 € ((900/6)*7 = weekly_prorated)', () => {
    const res = calculateStayPricing({
        houseId: 'gredos',
        checkIn: '2028-05-08',
        checkOut: '2028-05-15', // 7 noches
        pricingSeasons: [seasonGredos2028]
    });
    assert.strictEqual(res.isEligible, true);
    assert.strictEqual(res.totalPrice, 1050);
    assert.strictEqual(res.pricingMethod, 'weekly_prorated');
});

test('P7-E3B: 28 noches en Gredos 2028 = 2.800 € (monthly_package)', () => {
    const res = calculateStayPricing({
        houseId: 'gredos',
        checkIn: '2028-05-01',
        checkOut: '2028-05-29', // 28 noches
        pricingSeasons: [seasonGredos2028]
    });
    assert.strictEqual(res.isEligible, true);
    assert.strictEqual(res.totalPrice, 2800);
    assert.strictEqual(res.pricingMethod, 'monthly_package');
});

test('P7-E3B: 29 noches en Gredos 2028 = 2.900 € (2800 + 100 = monthly_prorated)', () => {
    const res = calculateStayPricing({
        houseId: 'gredos',
        checkIn: '2028-05-01',
        checkOut: '2028-05-30', // 29 noches
        pricingSeasons: [seasonGredos2028]
    });
    assert.strictEqual(res.isEligible, true);
    assert.strictEqual(res.totalPrice, 2900);
    assert.strictEqual(res.pricingMethod, 'monthly_prorated');
});

test('P7-E3B: 35 noches en Gredos 2028 = 3.500 € (2800 + 700 = monthly_prorated)', () => {
    const res = calculateStayPricing({
        houseId: 'gredos',
        checkIn: '2028-05-01',
        checkOut: '2028-06-05', // 35 noches
        pricingSeasons: [seasonGredos2028]
    });
    assert.strictEqual(res.isEligible, true);
    assert.strictEqual(res.totalPrice, 3500);
    assert.strictEqual(res.pricingMethod, 'monthly_prorated');
});

// 3. Cruces de Temporadas (Selección de paquete más alto)
test('P7-E3B: Cruce semanal 960€/1000€ (7n) selecciona máx 1000€ = 1.166,67 €', () => {
    const sA = { id: 'sA', house_id: 'gredos', start_date: '2027-05-01', end_date: '2027-05-15', price_weekly: 960, price_weekday: 180, price_weekend: 200, min_stay: 2 };
    const sB = { id: 'sB', house_id: 'gredos', start_date: '2027-05-16', end_date: '2027-05-31', price_weekly: 1000, price_weekday: 180, price_weekend: 200, min_stay: 2 };
    const res = calculateStayPricing({
        houseId: 'gredos',
        checkIn: '2027-05-12',
        checkOut: '2027-05-19', // 7 noches
        pricingSeasons: [sA, sB]
    });
    assert.strictEqual(res.isEligible, true);
    assert.strictEqual(res.totalPrice, 1166.67);
    assert.strictEqual(res.pricingMethod, 'weekly_prorated');
    assert.strictEqual(res.isCrossSeason, true);
});

test('P7-E3B: Cruce semanal invertido 1000€/960€ (7n) mantiene máx 1000€ = 1.166,67 €', () => {
    const sB_first = { id: 'sB', house_id: 'gredos', start_date: '2027-05-01', end_date: '2027-05-15', price_weekly: 1000, price_weekday: 180, price_weekend: 200, min_stay: 2 };
    const sA_second = { id: 'sA', house_id: 'gredos', start_date: '2027-05-16', end_date: '2027-05-31', price_weekly: 960, price_weekday: 180, price_weekend: 200, min_stay: 2 };
    const res = calculateStayPricing({
        houseId: 'gredos',
        checkIn: '2027-05-12',
        checkOut: '2027-05-19',
        pricingSeasons: [sB_first, sA_second]
    });
    assert.strictEqual(res.isEligible, true);
    assert.strictEqual(res.totalPrice, 1166.67);
});

test('P7-E3B: Cruce mensual 2200€/2800€ (28n) selecciona máx 2800€ = 2.800 €', () => {
    const sA_m = { id: 'sAm', house_id: 'gredos', start_date: '2027-05-01', end_date: '2027-05-20', price_monthly: 2200, price_weekday: 180, price_weekend: 200, min_stay: 2 };
    const sB_m = { id: 'sBm', house_id: 'gredos', start_date: '2027-05-21', end_date: '2027-06-30', price_monthly: 2800, price_weekday: 180, price_weekend: 200, min_stay: 2 };
    const res = calculateStayPricing({
        houseId: 'gredos',
        checkIn: '2027-05-05',
        checkOut: '2027-06-02', // 28 noches
        pricingSeasons: [sA_m, sB_m]
    });
    assert.strictEqual(res.isEligible, true);
    assert.strictEqual(res.totalPrice, 2800);
    assert.strictEqual(res.pricingMethod, 'monthly_package');
});

test('P7-E3B: Cruce real Gredos 2028 (28/01 a 04/02) semanal 7n máx(960,900) = 1.120 €', () => {
    const res = calculateStayPricing({
        houseId: 'gredos',
        checkIn: '2028-01-28',
        checkOut: '2028-02-04', // 7 noches
        pricingSeasons: [seasonGredos2027, seasonGredos2028]
    });
    assert.strictEqual(res.isEligible, true);
    assert.strictEqual(res.totalPrice, 1120);
    assert.strictEqual(res.pricingMethod, 'weekly_prorated');
});

// 4. Periodos Especiales y Suplementos Manuales
const spNavidadGredos = {
    id: 'sp-navidad-2027',
    house_id: 'gredos',
    name: 'Navidad 2027',
    start_date: '2027-12-20',
    end_date: '2028-01-02',
    price_per_night: 220,
    min_stay: 4
};

test('P7-E3B: Navidad 6n sin suplementos = 960 € (no se desactiva paquete)', () => {
    const res = calculateStayPricing({
        houseId: 'gredos',
        checkIn: '2027-12-20',
        checkOut: '2027-12-26', // 6 noches
        pricingSeasons: [seasonGredos2027],
        pricingSpecialPeriods: [spNavidadGredos],
        packageSupplements: []
    });
    assert.strictEqual(res.isEligible, true);
    assert.strictEqual(res.totalPrice, 960);
    assert.strictEqual(res.pricingMethod, 'weekly_package');
    assert.strictEqual(res.breakdown.supplements.length, 0);
});

test('P7-E3B: Navidad 6n con suplementos manuales = 1.240 € (960 + 280)', () => {
    const suppNavidad = [
        { house_id: 'gredos', date: '2027-12-24', name: 'Nochebuena', amount: 140, applies_to: 'both', is_active: true },
        { house_id: 'gredos', date: '2027-12-25', name: 'Navidad', amount: 140, applies_to: 'both', is_active: true }
    ];
    const res = calculateStayPricing({
        houseId: 'gredos',
        checkIn: '2027-12-20',
        checkOut: '2027-12-26',
        pricingSeasons: [seasonGredos2027],
        pricingSpecialPeriods: [spNavidadGredos],
        packageSupplements: suppNavidad
    });
    assert.strictEqual(res.isEligible, true);
    assert.strictEqual(res.totalPrice, 1240);
    assert.strictEqual(res.breakdown.supplements.length, 2);
    assert.strictEqual(res.breakdown.packageBreakdown.supplementTotal, 280);
});

const spFestivalValles = {
    id: 'sp-festival-valles',
    house_id: 'valles',
    name: 'Festival de Valles',
    start_date: '2027-07-02',
    end_date: '2027-07-04',
    price_per_night: 300,
    min_stay: 2
};

test('P7-E3B: Festival Valles estancia corta 2 noches = tarifa diaria 2x300 = 600 €', () => {
    const res = calculateStayPricing({
        houseId: 'valles',
        checkIn: '2027-07-02',
        checkOut: '2027-07-04', // 2 noches
        pricingSeasons: [seasonValles2027],
        pricingSpecialPeriods: [spFestivalValles]
    });
    assert.strictEqual(res.isEligible, true);
    assert.strictEqual(res.totalPrice, 600);
    assert.strictEqual(res.pricingMethod, 'daily');
});

test('P7-E3B: Festival Valles 6 noches sin suplementos = 960 € (aplica paquete)', () => {
    const res = calculateStayPricing({
        houseId: 'valles',
        checkIn: '2027-07-01',
        checkOut: '2027-07-07', // 6 noches
        pricingSeasons: [seasonValles2027],
        pricingSpecialPeriods: [spFestivalValles],
        packageSupplements: []
    });
    assert.strictEqual(res.isEligible, true);
    assert.strictEqual(res.totalPrice, 960);
    assert.strictEqual(res.pricingMethod, 'weekly_package');
});

test('P7-E3B: Festival Valles 14 noches sin suplementos = 2.240 € (semanal prorrateado)', () => {
    const res = calculateStayPricing({
        houseId: 'valles',
        checkIn: '2027-07-01',
        checkOut: '2027-07-15', // 14 noches
        pricingSeasons: [seasonValles2027],
        pricingSpecialPeriods: [spFestivalValles],
        packageSupplements: []
    });
    assert.strictEqual(res.isEligible, true);
    assert.strictEqual(res.totalPrice, 2240);
    assert.strictEqual(res.pricingMethod, 'weekly_prorated');
});

test('P7-E3B: Festival Valles 14 noches con suplementos = 2.440 € (2240 + 200)', () => {
    const suppFestival = [
        { house_id: 'valles', date: '2027-07-02', name: 'Suplemento Festival', amount: 100, applies_to: 'both', is_active: true },
        { house_id: 'valles', date: '2027-07-03', name: 'Suplemento Festival', amount: 100, applies_to: 'both', is_active: true }
    ];
    const res = calculateStayPricing({
        houseId: 'valles',
        checkIn: '2027-07-01',
        checkOut: '2027-07-15',
        pricingSeasons: [seasonValles2027],
        pricingSpecialPeriods: [spFestivalValles],
        packageSupplements: suppFestival
    });
    assert.strictEqual(res.isEligible, true);
    assert.strictEqual(res.totalPrice, 2440);
    assert.strictEqual(res.breakdown.supplements.length, 2);
});

// 5. Suplementos: alcance weekly/monthly, inactivos, checkOut y diario
test('P7-E3B: Suplemento weekly solo aplica en estancias semanales y monthly en mensuales', () => {
    const suppScope = [
        { house_id: 'gredos', date: '2027-06-05', name: 'Solo Semanal', amount: 100, applies_to: 'weekly', is_active: true },
        { house_id: 'gredos', date: '2027-06-06', name: 'Solo Mensual', amount: 200, applies_to: 'monthly', is_active: true }
    ];
    // 6 noches: solo aplica 'Solo Semanal'
    const resW = calculateStayPricing({
        houseId: 'gredos',
        checkIn: '2027-06-01',
        checkOut: '2027-06-07',
        pricingSeasons: [seasonGredos2027],
        packageSupplements: suppScope
    });
    assert.strictEqual(resW.totalPrice, 1060); // 960 + 100

    // 28 noches: solo aplica 'Solo Mensual'
    const resM = calculateStayPricing({
        houseId: 'gredos',
        checkIn: '2027-06-01',
        checkOut: '2027-06-29',
        pricingSeasons: [seasonGredos2027],
        packageSupplements: suppScope
    });
    assert.strictEqual(resM.totalPrice, 2400); // 2200 + 200
});

test('P7-E3B: Suplemento inactivo o en fecha de salida NO se cobra', () => {
    const suppSpecial = [
        { house_id: 'gredos', date: '2027-06-03', name: 'Inactivo', amount: 150, applies_to: 'both', is_active: false },
        { house_id: 'gredos', date: '2027-06-07', name: 'Día Salida', amount: 100, applies_to: 'both', is_active: true }
    ];
    const res = calculateStayPricing({
        houseId: 'gredos',
        checkIn: '2027-06-01',
        checkOut: '2027-06-07', // 6 noches (salida el 07)
        pricingSeasons: [seasonGredos2027],
        packageSupplements: suppSpecial
    });
    assert.strictEqual(res.totalPrice, 960);
    assert.strictEqual(res.breakdown.supplements.length, 0);
});

test('P7-E3B: Suplemento configurado NO se aplica a estancia de tarifa diaria (1-5n)', () => {
    const supp = [
        { house_id: 'gredos', date: '2027-06-02', name: 'Suplemento Paquete', amount: 80, applies_to: 'both', is_active: true }
    ];
    const res = calculateStayPricing({
        houseId: 'gredos',
        checkIn: '2027-06-01',
        checkOut: '2027-06-03', // 2 noches
        pricingSeasons: [seasonGredos2027],
        packageSupplements: supp
    });
    assert.strictEqual(res.totalPrice, 360); // 2 x 180
    assert.strictEqual(res.pricingMethod, 'daily');
    assert.strictEqual(res.breakdown.supplements.length, 0);
});

test('P7-E3B: Ajuste manual en calendar_settings no bloquea paquete en 6+ noches pero aplica en 2 noches', () => {
    const override = [{ house_id: 'gredos', date: '2027-02-09', price_override: 350, min_stay: 2, is_blocked: false }];
    // 2 noches: aplica override -> 180 + 350 = 530 €
    const res2n = calculateStayPricing({
        houseId: 'gredos',
        checkIn: '2027-02-08',
        checkOut: '2027-02-10',
        pricingSeasons: [seasonGredos2027],
        calendarSettings: override
    });
    assert.strictEqual(res2n.totalPrice, 530);
    assert.strictEqual(res2n.pricingMethod, 'daily');

    // 6 noches: no bloquea paquete semanal -> 960 €
    const res6n = calculateStayPricing({
        houseId: 'gredos',
        checkIn: '2027-02-08',
        checkOut: '2027-02-14',
        pricingSeasons: [seasonGredos2027],
        calendarSettings: override
    });
    assert.strictEqual(res6n.totalPrice, 960);
    assert.strictEqual(res6n.pricingMethod, 'weekly_package');
});


console.log(`\nAll ${testsPassed} tests passed successfully!\n`);

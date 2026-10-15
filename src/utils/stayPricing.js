/**
 * Pure calculator for stay eligibility and total pricing.
 * Reuses resolveEffectiveRate from pricingResolver.js without side effects.
 *
 * IMPORTANT ARCHITECTURAL NOTES ON AVAILABILITY & BOOKINGS:
 * 1. Booking Status Limitation:
 *    In the current codebase (AppContext.jsx, BookingForm.jsx, Calendar.jsx, public/reservas/app.js),
 *    the `bookings` table in Supabase does not persist a `status` column, and cancellations are
 *    performed via physical row deletion (`deleteBooking`). Consequently, this module does NOT
 *    invent filtering rules based on `b.status`; every valid booking record supplied in `bookings`
 *    for the target house (except `excludeBookingId`) is treated as an active reservation.
 * 2. In-Memory Evaluation Warning:
 *    Receiving `bookings = []` (or partial arrays) only evaluates the in-memory data provided by
 *    the caller and DOES NOT prove real database availability. Any future integration in forms or
 *    public engines MUST guarantee complete data loading and enforce server-side validation before
 *    confirming or persisting a booking.
 */
import { resolveEffectiveRate, parseValidPrice } from './pricingResolver.js';

const ISO_DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;
const ISO_TIMESTAMP_REGEX = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(?:Z|([+-])(\d{2}):?(\d{2}))?$/;
const MAX_STAY_NIGHTS = 365;

/**
 * Parses and validates an ISO YYYY-MM-DD string into a UTC Date.
 * Ensures the date is calendar-valid (rejects e.g. 2028-02-31).
 *
 * @param {string} dateStr
 * @returns {Date|null}
 */
export function parseISODateToUTC(dateStr) {
    if (typeof dateStr !== 'string' || !ISO_DATE_REGEX.test(dateStr)) return null;
    const [y, m, d] = dateStr.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    if (dt.getUTCFullYear() !== y || dt.getUTCMonth() + 1 !== m || dt.getUTCDate() !== d) {
        return null;
    }
    return dt;
}

/**
 * Safely validates and normalizes a booking date value (either 'YYYY-MM-DD'
 * or a valid ISO-8601 timestamp 'YYYY-MM-DDTHH:mm...') into a 'YYYY-MM-DD' calendar date.
 * Rejects arbitrary or malformed strings without blindly slicing.
 *
 * @param {string} val
 * @returns {string|null} 'YYYY-MM-DD' or null if invalid
 */
export function normalizeBookingDate(val) {
    if (typeof val !== 'string') return null;
    const trimmed = val.trim();

    if (ISO_DATE_REGEX.test(trimmed)) {
        return parseISODateToUTC(trimmed) ? trimmed : null;
    }

    const match = trimmed.match(ISO_TIMESTAMP_REGEX);
    if (!match) return null;

    const [, datePart, hh, mm, ss, , , offH, offM] = match;
    if (!parseISODateToUTC(datePart)) return null;

    const hours = Number(hh);
    const minutes = Number(mm);
    const seconds = ss !== undefined ? Number(ss) : 0;
    if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59 || seconds < 0 || seconds > 59) {
        return null;
    }

    if (offH !== undefined && offM !== undefined) {
        const offsetHours = Number(offH);
        const offsetMinutes = Number(offM);
        if (offsetHours < 0 || offsetHours > 23 || offsetMinutes < 0 || offsetMinutes > 59) {
            return null;
        }
    }

    return datePart;
}

/**
 * Formats a UTC Date to YYYY-MM-DD.
 *
 * @param {Date} dt
 * @returns {string}
 */
export function formatUTCDate(dt) {
    const y = dt.getUTCFullYear();
    const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
    const d = String(dt.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
}

/**
 * Generates all calendar night strings in the interval [checkIn, checkOut).
 * The checkOut date itself is excluded (it is the departure day).
 *
 * @param {string} checkIn - YYYY-MM-DD
 * @param {string} checkOut - YYYY-MM-DD
 * @returns {string[]|null} Array of date strings or null if invalid
 */
export function generateStayNights(checkIn, checkOut) {
    const startUTC = parseISODateToUTC(checkIn);
    const endUTC = parseISODateToUTC(checkOut);
    if (!startUTC || !endUTC) return null;

    if (startUTC.getTime() >= endUTC.getTime()) {
        return null;
    }

    const nights = [];
    const curr = new Date(startUTC.getTime());
    while (curr.getTime() < endUTC.getTime()) {
        nights.push(formatUTCDate(curr));
        curr.setUTCDate(curr.getUTCDate() + 1);
        if (nights.length > MAX_STAY_NIGHTS) {
            return null;
        }
    }
    return nights;
}

/**
 * Normalizes auxiliary collections so that records using either `house_id` (snake_case)
 * or `houseId` (camelCase) expose a consistent `house_id` property for both
 * stayPricing.js and pricingResolver.js without mutating caller objects.
 *
 * @param {Array} arr
 * @returns {Array}
 */
function normalizeHouseCollection(arr) {
    if (!Array.isArray(arr)) return [];
    return arr
        .filter(item => item && typeof item === 'object')
        .map(item => {
            const resolvedHouseId = item.house_id || item.houseId;
            if (!resolvedHouseId || item.house_id === resolvedHouseId) {
                return item;
            }
            return { ...item, house_id: resolvedHouseId };
        });
}

/**
 * Converts euros to integer cents.
 *
 * @param {number} euros
 * @returns {number}
 */
function toCents(euros) {
    return Math.round(Number(euros) * 100);
}

/**
 * Converts integer cents to euros rounded to 2 decimal places.
 *
 * @param {number} cents
 * @returns {number}
 */
function fromCents(cents) {
    return Math.round(cents) / 100;
}

/**
 * Pure calculator for stay pricing and eligibility.
 *
 * @param {Object} params
 * @param {string} params.houseId - 'gredos' | 'valles'
 * @param {string} params.checkIn - 'YYYY-MM-DD' (inclusive)
 * @param {string} params.checkOut - 'YYYY-MM-DD' (exclusive)
 * @param {Object|null} [params.house=null] - House master record
 * @param {Array} [params.calendarSettings=[]] - Array of calendar_settings
 * @param {Array} [params.pricingSeasons=[]] - Array of pricing_seasons
 * @param {Array} [params.pricingSpecialPeriods=[]] - Array of pricing_special_periods
 * @param {Array} [params.bookings=[]] - Existing bookings
 * @param {number} [params.defaultMinStay=2] - Fallback min stay
 * @param {string|number|null} [params.excludeBookingId=null] - Booking ID to exclude when editing an existing booking
 * @returns {{
 *   isEligible: boolean,
 *   reasons: string[],
 *   nightsCount: number,
 *   totalPrice: number|null,
 *   pricingMethod: 'daily'|'weekly_package'|'monthly_package'|'custom_mix'|'none',
 *   breakdown: {
 *     dailySum: number|null,
 *     packagePrice: number|null,
 *     packageBreakdown: Object|null,
 *     nights: Array<Object>
 *   },
 *   minStayRequired: number,
 *   isCrossSeason: boolean,
 *   hasSpecialPeriod: boolean,
 *   hasManualOverride: boolean
 * }}
 */
export function calculateStayPricing({
    houseId,
    checkIn,
    checkOut,
    house = null,
    calendarSettings = [],
    pricingSeasons = [],
    pricingSpecialPeriods = [],
    bookings = [],
    defaultMinStay = 2,
    excludeBookingId = null,
    allowOutOfSeason = false,
    packageSupplements = []
} = {}) {
    // 1. Initial defensive guards
    if (!houseId || typeof houseId !== 'string') {
        return {
            isEligible: false,
            reasons: ['MISSING_HOUSE_ID'],
            nightsCount: 0,
            totalPrice: null,
            pricingMethod: 'none',
            breakdown: { dailySum: null, packagePrice: null, packageBreakdown: null, nights: [] },
            minStayRequired: 0,
            isCrossSeason: false,
            hasSpecialPeriod: false,
            hasManualOverride: false
        };
    }

    const nights = generateStayNights(checkIn, checkOut);
    if (!nights || nights.length === 0) {
        return {
            isEligible: false,
            reasons: ['INVALID_DATE_RANGE'],
            nightsCount: 0,
            totalPrice: null,
            pricingMethod: 'none',
            breakdown: { dailySum: null, packagePrice: null, packageBreakdown: null, nights: [] },
            minStayRequired: 0,
            isCrossSeason: false,
            hasSpecialPeriod: false,
            hasManualOverride: false
        };
    }

    const safeCalendarSettings = normalizeHouseCollection(calendarSettings);
    const safePricingSeasons = normalizeHouseCollection(pricingSeasons);
    const safePricingSpecialPeriods = normalizeHouseCollection(pricingSpecialPeriods);
    const safeBookings = Array.isArray(bookings) ? bookings : [];

    // Ensure house object belongs to target houseId if an identifier is present
    const rawHouseObjId = house && typeof house === 'object'
        ? (house.id || house.house_id || house.houseId || null)
        : null;
    const safeHouse = (house && typeof house === 'object' && (!rawHouseObjId || rawHouseObjId === houseId))
        ? (house.id ? house : { ...house, id: rawHouseObjId || houseId })
        : null;

    const hasExcludeId = excludeBookingId !== null && excludeBookingId !== undefined && excludeBookingId !== '';

    const nightsCount = nights.length;
    const reasons = [];
    const nightsDetails = [];

    let maxMinStay = 0;
    let hasSpecialPeriod = false;
    let hasManualOverride = false;
    const seasonIds = new Set();
    let hasMissingSeason = false;
    let hasBlockedNight = false;
    let hasOccupiedNight = false;
    let hasInvalidPrice = false;

    let dailySumCents = 0;

    // 2. Evaluate every night in the interval [checkIn, checkOut)
    for (const dateStr of nights) {
        // A) Base season check: date must belong to a configured pricing_season for houseId
        const matchedSeason = safePricingSeasons.find(
            s => s.house_id === houseId && s.start_date <= dateStr && dateStr <= s.end_date
        );
        const hasSeason = Boolean(matchedSeason);
        if (hasSeason && matchedSeason.id) {
            seasonIds.add(matchedSeason.id);
        } else if (hasSeason) {
            seasonIds.add(`season-${matchedSeason.start_date}-${matchedSeason.end_date}`);
        } else {
            hasMissingSeason = true;
        }

        // B) Check calendar_settings for block
        const setting = safeCalendarSettings.find(
            s => s.house_id === houseId && s.date === dateStr
        );
        const isBlocked = Boolean(setting?.is_blocked === true);
        if (isBlocked) {
            hasBlockedNight = true;
        }

        // C) Check bookings occupancy: booking occupies night iff bIn <= dateStr < bOut
        const isOccupied = safeBookings.some(b => {
            if (!b || typeof b !== 'object') return false;
            if (hasExcludeId && b.id !== null && b.id !== undefined && String(b.id) === String(excludeBookingId)) {
                return false;
            }
            const bHouse = b.house_id || b.houseId;
            if (bHouse !== houseId) return false;

            const bInStr = normalizeBookingDate(b.check_in ?? b.checkIn);
            const bOutStr = normalizeBookingDate(b.check_out ?? b.checkOut);
            if (!bInStr || !bOutStr || bInStr >= bOutStr) return false;

            return bInStr <= dateStr && dateStr < bOutStr;
        });
        if (isOccupied) {
            hasOccupiedNight = true;
        }

        // D) Resolve effective daily rate via pricingResolver
        const effectiveRate = resolveEffectiveRate({
            dateStr,
            houseId,
            house: safeHouse,
            calendarSettings: safeCalendarSettings,
            pricingSeasons: safePricingSeasons,
            pricingSpecialPeriods: safePricingSpecialPeriods,
            defaultMinStay
        });

        if (effectiveRate.minStay > maxMinStay) {
            maxMinStay = effectiveRate.minStay;
        }

        if (effectiveRate.source === 'special') {
            hasSpecialPeriod = true;
        }
        if (effectiveRate.source === 'manual') {
            hasManualOverride = true;
        }

        // Check daily price validity
        const hasValidPrice = effectiveRate.price !== null && effectiveRate.price > 0;
        if (!hasValidPrice) {
            hasInvalidPrice = true;
        } else {
            dailySumCents += toCents(effectiveRate.price);
        }

        nightsDetails.push({
            date: dateStr,
            price: effectiveRate.price,
            minStay: effectiveRate.minStay,
            source: effectiveRate.source,
            label: effectiveRate.label,
            isBlocked,
            isOccupied,
            hasSeason,
            seasonId: matchedSeason?.id || null
        });
    }

    const isCrossSeason = seasonIds.size > 1;

    // 3. Collect eligibility failure reasons
    if (hasMissingSeason && !allowOutOfSeason) {
        reasons.push('OUT_OF_SEASON');
    }
    if (hasBlockedNight) {
        reasons.push('BLOCKED_DATES');
    }
    if (hasOccupiedNight) {
        reasons.push('OCCUPIED_DATES');
    }
    if (nightsCount < maxMinStay) {
        reasons.push('MIN_STAY_NOT_MET');
    }
    if (hasInvalidPrice) {
        reasons.push('INVALID_DAILY_PRICE');
    }

    const isEligible = reasons.length === 0;
    const hasIncompletePricing = (hasMissingSeason && !allowOutOfSeason) || hasInvalidPrice;

    // If not eligible, return diagnostic breakdown without pricing
    if (!isEligible) {
        return {
            isEligible: false,
            reasons,
            nightsCount,
            totalPrice: null,
            pricingMethod: 'none',
            breakdown: {
                dailySum: hasIncompletePricing ? null : fromCents(dailySumCents),
                packagePrice: null,
                packageBreakdown: null,
                nights: nightsDetails,
                supplements: []
            },
            minStayRequired: maxMinStay,
            isCrossSeason,
            hasSpecialPeriod,
            hasManualOverride
        };
    }

    // 4. Pricing calculation for eligible stays
    const dailySumEuros = fromCents(dailySumCents);

    // REGLAS DEFINITIVAS P7-E2C.7:
    // A) Fechas sin temporada configurada (con allowOutOfSeason=true): suma diaria orientativa
    if (hasMissingSeason) {
        return {
            isEligible: true,
            reasons: [],
            nightsCount,
            totalPrice: dailySumEuros,
            pricingMethod: 'out_of_season_daily',
            isOutOfSeason: true,
            breakdown: {
                dailySum: dailySumEuros,
                packagePrice: null,
                packageBreakdown: null,
                nights: nightsDetails,
                supplements: []
            },
            minStayRequired: maxMinStay,
            isCrossSeason,
            hasSpecialPeriod,
            hasManualOverride,
            packageEligibility: {
                canUsePackages: false,
                reason: 'OUT_OF_SEASON'
            }
        };
    }

    // B) Estancias de 1 a 5 noches: tarifas diarias
    if (nightsCount < 6) {
        return {
            isEligible: true,
            reasons: [],
            nightsCount,
            totalPrice: dailySumEuros,
            pricingMethod: 'daily',
            isOutOfSeason: false,
            breakdown: {
                dailySum: dailySumEuros,
                packagePrice: null,
                packageBreakdown: null,
                nights: nightsDetails,
                supplements: []
            },
            minStayRequired: maxMinStay,
            isCrossSeason,
            hasSpecialPeriod,
            hasManualOverride,
            packageEligibility: {
                canUsePackages: false,
                reason: 'MIN_PACKAGE_DURATION_6'
            }
        };
    }

    // C) Estancias de 6 o más noches: aplicación de paquetes comerciales
    // Identificar todas las temporadas que cubren la estancia
    const coveringSeasons = safePricingSeasons.filter(s => s && s.house_id === houseId && seasonIds.has(s.id));

    // Seleccionar el precio de paquete MÁS ALTO entre todas las temporadas que cubran las noches (P7-E2C.6 / P7-E2C.7)
    const weeklyPrices = coveringSeasons
        .map(s => parseValidPrice(s.price_weekly))
        .filter(p => p !== null && p > 0);
    const weeklyPrice = weeklyPrices.length > 0 ? Math.max(...weeklyPrices) : null;

    const monthlyPrices = coveringSeasons
        .map(s => parseValidPrice(s.price_monthly))
        .filter(p => p !== null && p > 0);
    const monthlyPrice = monthlyPrices.length > 0 ? Math.max(...monthlyPrices) : null;

    const hasRequiredPackagePrice = (nightsCount >= 6 && nightsCount <= 27 && weeklyPrice !== null) ||
                                  (nightsCount >= 28 && monthlyPrice !== null);

    // Si la temporada carece de tarifas de paquete, cobrar suma diaria
    if (!hasRequiredPackagePrice) {
        return {
            isEligible: true,
            reasons: [],
            nightsCount,
            totalPrice: dailySumEuros,
            pricingMethod: 'daily',
            isOutOfSeason: false,
            breakdown: {
                dailySum: dailySumEuros,
                packagePrice: null,
                packageBreakdown: null,
                nights: nightsDetails,
                supplements: []
            },
            minStayRequired: maxMinStay,
            isCrossSeason,
            hasSpecialPeriod,
            hasManualOverride,
            packageEligibility: {
                canUsePackages: false,
                reason: 'NO_PACKAGE_RATES'
            }
        };
    }

    // Fórmulas Comerciales Aprobadas:
    const weeklyCents = weeklyPrice ? toCents(weeklyPrice) : null;
    const monthlyCents = monthlyPrice ? toCents(monthlyPrice) : null;

    let packageType = null;
    let basePackageCents = 0;
    let method = 'weekly_package';
    let packageDesc = '';

    if (nightsCount >= 6 && nightsCount <= 27 && weeklyCents) {
        packageType = 'weekly';
        method = nightsCount === 6 ? 'weekly_package' : 'weekly_prorated';
        // (PRECIO_SEMANAL / 6) * NÚMERO_DE_NOCHES
        const weeklyDailyCentsExact = weeklyCents / 6;
        basePackageCents = Math.round(weeklyDailyCentsExact * nightsCount);
        packageDesc = `${nightsCount} noches (paquete semanal prorrateado: ${(fromCents(weeklyCents) / 6).toFixed(2)}€/noche)`;
    } else if (nightsCount === 28 && monthlyCents) {
        packageType = 'monthly';
        method = 'monthly_package';
        basePackageCents = monthlyCents;
        packageDesc = `Paquete mensual 28 noches: ${fromCents(monthlyCents)}€`;
    } else if (nightsCount > 28 && monthlyCents) {
        packageType = 'monthly';
        method = 'monthly_prorated';
        const extraNights = nightsCount - 28;
        const monthlyDailyCentsExact = monthlyCents / 28;
        const extraCents = Math.round(monthlyDailyCentsExact * extraNights);
        basePackageCents = monthlyCents + extraCents;
        packageDesc = `Paquete mensual 28 noches (${fromCents(monthlyCents)}€) + ${extraNights} noches extra a ${(fromCents(monthlyCents) / 28).toFixed(2)}€/noche`;
    }

    // Suplementos de paquete configurables
    let totalSupplementCents = 0;
    const appliedSupplements = [];

    const safePackageSupplements = Array.isArray(packageSupplements) ? packageSupplements : [];
    if (packageType && safePackageSupplements.length > 0) {
        for (const dateStr of nights) {
            const matchingSupps = safePackageSupplements.filter(s =>
                s &&
                s.house_id === houseId &&
                s.date === dateStr &&
                s.is_active !== false &&
                (s.applies_to === 'both' || s.applies_to === packageType)
            );

            for (const supp of matchingSupps) {
                const suppAmount = parseValidPrice(supp.amount);
                if (suppAmount !== null && suppAmount > 0) {
                    const sCents = toCents(suppAmount);
                    totalSupplementCents += sCents;
                    appliedSupplements.push({
                        date: dateStr,
                        name: supp.name || supp.concept || 'Suplemento especial',
                        amount: suppAmount,
                        applies_to: supp.applies_to || 'both'
                    });
                }
            }
        }
    }

    const finalTotalCents = basePackageCents + totalSupplementCents;
    const finalTotalEuros = fromCents(finalTotalCents);

    const packageBreakdown = {
        basePackagePrice: fromCents(basePackageCents),
        packageType,
        nights: nightsCount,
        weeklyPrice: weeklyPrice ? Number(weeklyPrice) : null,
        monthlyPrice: monthlyPrice ? Number(monthlyPrice) : null,
        isCrossSeason,
        coveringSeasons: coveringSeasons.map(s => ({ id: s.id, name: s.name, price_weekly: s.price_weekly, price_monthly: s.price_monthly })),
        supplementTotal: fromCents(totalSupplementCents),
        supplements: appliedSupplements,
        description: packageDesc + (isCrossSeason ? ` [Cruce de ${coveringSeasons.length} temporadas: precio máx ${packageType === 'weekly' ? weeklyPrice : monthlyPrice}€]` : '') + (totalSupplementCents > 0 ? ` + ${fromCents(totalSupplementCents)}€ suplementos` : '')
    };

    return {
        isEligible: true,
        reasons: [],
        nightsCount,
        totalPrice: finalTotalEuros,
        pricingMethod: method,
        isOutOfSeason: false,
        breakdown: {
            dailySum: dailySumEuros,
            packagePrice: finalTotalEuros,
            packageBreakdown,
            nights: nightsDetails,
            supplements: appliedSupplements
        },
        minStayRequired: maxMinStay,
        isCrossSeason,
        hasSpecialPeriod,
        hasManualOverride
    };
}

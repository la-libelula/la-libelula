/**
 * Helper to parse and validate a price value.
 * Valid price: finite number > 0.
 *
 * @param {number|string|null|undefined} val
 * @returns {number|null}
 */
export function parseValidPrice(val) {
    if (val === null || val === undefined || val === '' || typeof val === 'boolean') {
        return null;
    }
    const num = Number(val);
    if (!Number.isNaN(num) && Number.isFinite(num) && num > 0) {
        return num;
    }
    return null;
}

/**
 * Helper to parse and validate a min stay value.
 * Valid min stay: integer >= 1.
 *
 * @param {number|string|null|undefined} val
 * @returns {number|null}
 */
export function parseValidMinStay(val) {
    if (val === null || val === undefined || val === '' || typeof val === 'boolean') {
        return null;
    }
    const num = Number(val);
    if (!Number.isNaN(num) && Number.isInteger(num) && num >= 1) {
        return num;
    }
    return null;
}

/**
 * Helper to get the local day of week from YYYY-MM-DD.
 * 0 = Sunday, 1 = Monday, ..., 5 = Friday, 6 = Saturday.
 *
 * @param {string} dateStr
 * @returns {number}
 */
export function getDayOfWeek(dateStr) {
    if (!dateStr || typeof dateStr !== 'string') return -1;
    const parts = dateStr.split('-');
    if (parts.length !== 3) return -1;
    const [year, month, day] = parts.map(Number);
    if (Number.isNaN(year) || Number.isNaN(month) || Number.isNaN(day)) return -1;
    const localDate = new Date(year, month - 1, day);
    return localDate.getDay();
}

/**
 * Pure resolver of effective daily rates.
 * Calculates price, minStay, source, label, isBlocked, and hasOverride
 * according to strict hierarchy without side effects.
 *
 * @param {Object} params
 * @param {string} params.dateStr - YYYY-MM-DD
 * @param {string} params.houseId - House ID (e.g., 'gredos', 'valles')
 * @param {Object|null} [params.house] - House master record
 * @param {Array} [params.calendarSettings] - Array of calendar_settings records
 * @param {Array} [params.pricingSeasons] - Array of pricing_seasons records
 * @param {Array} [params.pricingSpecialPeriods] - Array of pricing_special_periods records
 * @param {number} [params.defaultMinStay=2] - Fallback min stay
 * @returns {{
 *   price: number|null,
 *   minStay: number,
 *   source: 'manual'|'special'|'season'|'master'|'none',
 *   label: string,
 *   isBlocked: boolean,
 *   hasOverride: boolean
 * }}
 */
export function resolveEffectiveRate({
    dateStr,
    houseId,
    house = null,
    calendarSettings = [],
    pricingSeasons = [],
    pricingSpecialPeriods = [],
    defaultMinStay = 2
}) {
    const safeCalendarSettings = Array.isArray(calendarSettings) ? calendarSettings : [];
    const safePricingSeasons = Array.isArray(pricingSeasons) ? pricingSeasons : [];
    const safePricingSpecialPeriods = Array.isArray(pricingSpecialPeriods) ? pricingSpecialPeriods : [];

    // 1. Locate calendar_settings for this house and date
    const setting = safeCalendarSettings.find(
        s => s && s.house_id === houseId && s.date === dateStr
    );
    const hasOverride = Boolean(setting);
    const isBlocked = Boolean(setting?.is_blocked === true);

    // 2. Locate special period for this house containing dateStr
    const specialPeriod = safePricingSpecialPeriods.find(
        p => p && p.house_id === houseId && p.start_date <= dateStr && dateStr <= p.end_date
    );

    // 3. Locate season for this house containing dateStr
    const season = safePricingSeasons.find(
        s => s && s.house_id === houseId && s.start_date <= dateStr && dateStr <= s.end_date
    );

    // --- PRICE RESOLUTION HIERARCHY ---
    let price = null;
    let source = 'none';
    let label = 'Sin tarifa';

    // Layer 1: Manual price override
    if (setting) {
        const manualPrice = parseValidPrice(setting.price_override);
        if (manualPrice !== null) {
            price = manualPrice;
            source = 'manual';
            label = 'Manual';
        }
    }

    // Helper: extract daily_rates entry for dateStr if specialPeriod defines a valid daily_rates map
    const specialDailyMap = (
        specialPeriod &&
        specialPeriod.daily_rates &&
        typeof specialPeriod.daily_rates === 'object' &&
        !Array.isArray(specialPeriod.daily_rates)
    )
        ? specialPeriod.daily_rates
        : (
            specialPeriod &&
            specialPeriod.dailyRates &&
            typeof specialPeriod.dailyRates === 'object' &&
            !Array.isArray(specialPeriod.dailyRates)
        )
            ? specialPeriod.dailyRates
            : null;

    const rawSpecialDailyEntry = (
        specialDailyMap &&
        Object.prototype.hasOwnProperty.call(specialDailyMap, dateStr)
    )
        ? specialDailyMap[dateStr]
        : null;

    const specialDailyEntry = (
        rawSpecialDailyEntry &&
        typeof rawSpecialDailyEntry === 'object' &&
        !Array.isArray(rawSpecialDailyEntry)
    )
        ? rawSpecialDailyEntry
        : null;

    // Layer 2: Special period
    // - If daily_rates[dateStr] is present with an explicit null price, inherit directly from lower layers (Season -> Master).
    // - If daily_rates[dateStr] is absent (or omits price), fall back to specialPeriod.price_per_night.
    if (price === null && specialPeriod) {
        const hasExplicitNullDailyPrice = Boolean(
            specialDailyEntry && (
                specialDailyEntry.price === null ||
                specialDailyEntry.price_per_night === null ||
                specialDailyEntry.pricePerNight === null
            )
        );

        let specialPrice = null;
        if (!hasExplicitNullDailyPrice) {
            const dailySpecialPrice = specialDailyEntry
                ? parseValidPrice(
                    specialDailyEntry.price ??
                    specialDailyEntry.price_per_night ??
                    specialDailyEntry.pricePerNight
                )
                : null;
            specialPrice = dailySpecialPrice !== null
                ? dailySpecialPrice
                : parseValidPrice(specialPeriod.price_per_night);
        }

        if (specialPrice !== null) {
            price = specialPrice;
            source = 'special';
            label = specialPeriod.name || 'Periodo Especial';
        }
    }

    // Layer 3: Season (weekday vs weekend)
    if (price === null && season) {
        const dayOfWeek = getDayOfWeek(dateStr);
        const isWeekend = dayOfWeek === 5 || dayOfWeek === 6;
        const rawSeasonPrice = isWeekend ? season.price_weekend : season.price_weekday;
        const seasonPrice = parseValidPrice(rawSeasonPrice);
        if (seasonPrice !== null) {
            price = seasonPrice;
            source = 'season';
            label = isWeekend ? 'Fin de sem.' : 'Laborable';
        }
    }

    // Layer 4: House master rate
    if (price === null && house && (!house.id || house.id === houseId)) {
        const masterPrice = parseValidPrice(house.price_night);
        if (masterPrice !== null) {
            price = masterPrice;
            source = 'master';
            label = 'Base';
        }
    }

    // Layer 5: Fallback if no valid price exists
    // (price remains null, source remains 'none', label remains 'Sin tarifa')

    // --- MIN STAY RESOLUTION HIERARCHY ---
    // A) Special period rule
    // - If daily_rates[dateStr] is present with an explicit null min_stay, inherit directly from lower layers (Season -> Default).
    // - If daily_rates[dateStr] is absent (or omits min_stay), fall back to specialPeriod.min_stay.
    let ruleMinStay = null;
    if (specialPeriod) {
        const hasExplicitNullDailyMinStay = Boolean(
            specialDailyEntry && (
                specialDailyEntry.min_stay === null ||
                specialDailyEntry.minStay === null
            )
        );

        if (!hasExplicitNullDailyMinStay) {
            const dailySpecialMinStay = specialDailyEntry
                ? parseValidMinStay(specialDailyEntry.min_stay ?? specialDailyEntry.minStay)
                : null;
            ruleMinStay = dailySpecialMinStay !== null
                ? dailySpecialMinStay
                : parseValidMinStay(specialPeriod.min_stay);
        }
    }
    // B) Season rule
    if (ruleMinStay === null && season) {
        ruleMinStay = parseValidMinStay(season.min_stay);
    }
    // C) Default rule
    if (ruleMinStay === null) {
        ruleMinStay = parseValidMinStay(defaultMinStay) ?? 2;
    }

    // Apply manual setting min_stay if valid (cannot lower ruleMinStay)
    let effectiveMinStay = ruleMinStay;
    if (setting) {
        const settingMinStay = parseValidMinStay(setting.min_stay);
        if (settingMinStay !== null) {
            effectiveMinStay = Math.max(ruleMinStay, settingMinStay);
        }
    }

    return {
        price,
        minStay: effectiveMinStay,
        source,
        label,
        isBlocked,
        hasOverride
    };
}

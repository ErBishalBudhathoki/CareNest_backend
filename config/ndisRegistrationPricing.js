/**
 * Differentiated pricing for organisations that are NOT NDIS-registered.
 *
 * Policy (owner directive, Dec 2026): from 1 Jan 2027 an unregistered
 * provider may not charge the NDIA price cap for participation / daily
 * living supports — it may charge at most cap × factor (factor = 1 +
 * pct/100). Certain categories are not permitted for unregistered
 * providers at all: invoice generation blocks them with a warning unless
 * the caller passes an explicit override (allowBlockedItems + reason).
 *
 * Category numbers are the PACE support-category numbers carried by
 * support_items.supportCategoryNumberPACE (e.g. 1 = Assistance with
 * Daily Life, 4 = Assistance with Social, Economic and Community
 * Participation, 15 = Improved Daily Living Skills).
 *
 * This is POLICY CONFIG: when NDIA publishes final figures or the owner
 * reclassifies a category, edit the lists here — no code path changes.
 */

const TABLE = [
  {
    effectiveFrom: '2027-01-01T00:00:00.000Z',
    modifiers: [
      {
        key: 'participation',
        pct: -20,
        factor: 0.8,
        categoryNumbers: ['4', '9'],
      },
      {
        key: 'dailyLiving',
        pct: -6,
        factor: 0.94,
        categoryNumbers: ['1', '15'],
      },
    ],
    blocked: [
      { key: 'SIL', categoryNumbers: ['8'] },
      { key: 'therapy_nursing', categoryNumbers: ['12'] },
      { key: 'home_and_yard', categoryNumbers: ['16', '6'] },
    ],
  },
];

/** The policy entry in force on `atDate`, or null before the first one. */
function resolveRegistrationPricing(atDate) {
  const when = atDate instanceof Date ? atDate : new Date(atDate);
  let active = null;
  for (const entry of TABLE) {
    if (new Date(entry.effectiveFrom) <= when) {
      if (!active || new Date(entry.effectiveFrom) > new Date(active.effectiveFrom)) {
        active = entry;
      }
    }
  }
  return active;
}

function findModifier(entry, categoryNumber) {
  if (!entry || categoryNumber == null) return null;
  const cat = String(categoryNumber).trim();
  return (
    entry.modifiers.find((m) => m.categoryNumbers.map(String).includes(cat)) ||
    null
  );
}

function findBlocked(entry, categoryNumber) {
  if (!entry || categoryNumber == null) return null;
  const cat = String(categoryNumber).trim();
  return (
    entry.blocked.find((b) => b.categoryNumbers.map(String).includes(cat)) ||
    null
  );
}

module.exports = { TABLE, resolveRegistrationPricing, findModifier, findBlocked };
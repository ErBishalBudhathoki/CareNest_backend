/**
 * High-intensity NDIS item predicate, mirrored from the client-side rule in
 * lib/app/features/pricing/viewmodels/scoped_pricing_editor.dart
 * (isHighIntensityPricingItem) so server-side validation agrees with the
 * picker's filter. Keep the three clauses in sync with the frontend.
 */
function isHighIntensityNdisItem(item) {
  if (!item || typeof item !== 'object') return false;
  const group = String(item.registrationGroupNumber || '').trim();
  const parts = String(item.itemNumber || item.number || '').split('_');
  const name = `${item.itemName || item.name || ''} ${item.registrationGroupName || ''}`;
  return (
    group === '0104' ||
    parts[2] === '0104' ||
    /high[\s-]+intensity/i.test(name)
  );
}

module.exports = { isHighIntensityNdisItem };
/**
 * Onboarding document type codes.
 *
 * The database stores canonical codes (see EmployeeDocument.type). The app's
 * upload screen historically sent human labels ("Passport / ID", "First Aid
 * Certificate", …), so this module accepts both and normalises to a code.
 */
const DOCUMENT_TYPE_CODES = [
  'passport',
  'drivers_license',
  'visa',
  'police_check',
  'qualifications',
  'wwcc',
  'ndis_screening',
  'first_aid',
  'other',
];

const LABEL_TO_CODE = {
  'passport / id': 'passport',
  'passport/id': 'passport',
  'passport': 'passport',
  'visa grant (if applicable)': 'visa',
  'visa grant': 'visa',
  'visa': 'visa',
  'police check': 'police_check',
  'police_check': 'police_check',
  'qualifications / certifications': 'qualifications',
  'qualifications/certifications': 'qualifications',
  'qualifications': 'qualifications',
  'wwcc (working with children check)': 'wwcc',
  'working with children check': 'wwcc',
  'wwcc': 'wwcc',
  'ndis worker screening': 'ndis_screening',
  'ndis_screening': 'ndis_screening',
  'first aid certificate': 'first_aid',
  'first aid': 'first_aid',
  'first_aid': 'first_aid',
  "driver's licence": 'drivers_license',
  "driver's license": 'drivers_license',
  'drivers licence': 'drivers_license',
  'drivers license': 'drivers_license',
  'drivers_license': 'drivers_license',
  'other': 'other',
};

/** Returns the canonical code for a code or label, or null when unknown. */
function normalizeDocumentType(raw) {
  const key = String(raw || '').trim().toLowerCase();
  if (!key) return null;
  if (DOCUMENT_TYPE_CODES.includes(key)) return key;
  return LABEL_TO_CODE[key] || null;
}

module.exports = { DOCUMENT_TYPE_CODES, normalizeDocumentType };

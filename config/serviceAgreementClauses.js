/**
 * Built-in starter clause library for custom SIL service agreements.
 *
 * Decision (2026-12-15): every AU state/territory gets an editable starter set
 * of agreement clauses. The clauses are a starting point for review and
 * editing per agreement, not legal advice. State-specific clauses cover
 * guardianship/administration and privacy legislation; national NDIS rules
 * (Code of Conduct, public-holiday rating, GST-free supports, short-notice
 * cancellation) are shared across states.
 *
 * See docs/SIL_SERVICE_AGREEMENT_RESEARCH.md §3 and §5.
 */

const AU_STATES = ['NSW', 'VIC', 'QLD', 'WA', 'SA', 'TAS', 'ACT', 'NT'];

const STATE_DETAILS = {
  NSW: {
    name: 'New South Wales',
    privacyAct: 'Privacy and Personal Information Protection Act 1998 (NSW)',
    guardianship:
      'NSW Trustee & Guardian (financial management and guardianship) and the NSW Public Guardian. Guardianship orders are made by the Guardianship Division of the NSW Civil and Administrative Tribunal (NCAT).',
  },
  VIC: {
    name: 'Victoria',
    privacyAct: 'Privacy and Data Protection Act 2014 (Vic)',
    guardianship:
      'Office of the Public Advocate (OPA) and the Victorian Civil and Administrative Tribunal (VCAT) Guardianship List.',
  },
  QLD: {
    name: 'Queensland',
    privacyAct: 'Information Privacy Act 2009 (Qld)',
    guardianship:
      'Office of the Public Guardian (Qld) and the Queensland Civil and Administrative Tribunal (QCAT) Guardianship and Administration List.',
  },
  WA: {
    name: 'Western Australia',
    privacyAct: 'Privacy Act 1988 (Cth) (no general state privacy Act)',
    guardianship:
      'Office of the Public Advocate (WA) and the State Administrative Tribunal (SAT) Guardianship and Administration Division.',
  },
  SA: {
    name: 'South Australia',
    privacyAct: 'Privacy Act 1988 (Cth) (no general state privacy Act)',
    guardianship:
      'Office of the Public Advocate (SA) and the South Australian Civil and Administrative Tribunal (SACAT) Guardianship and Administration jurisdiction.',
  },
  TAS: {
    name: 'Tasmania',
    privacyAct: 'Personal Information Protection Act 2004 (Tas)',
    guardianship:
      'Office of the Public Guardian (Tas) and the Guardianship and Administration Board (Tasmania).',
  },
  ACT: {
    name: 'Australian Capital Territory',
    privacyAct: 'Information Privacy Act 2014 (ACT)',
    guardianship:
      'ACT Public Trustee and Guardian and the ACT Civil and Administrative Tribunal (ACAT) Guardianship and Management of Property jurisdiction.',
  },
  NT: {
    name: 'Northern Territory',
    privacyAct: 'Information Act 2002 (NT) and Privacy Act 1988 (Cth)',
    guardianship:
      'Office of the Public Guardian (NT) and the Northern Territory Civil and Administrative Tribunal (NTCAT) Guardianship jurisdiction.',
  },
};

const DEFAULT_STATE = {
  name: 'Australia',
  privacyAct: 'Privacy Act 1988 (Cth)',
  guardianship:
    'the relevant state or territory guardianship and administration tribunal, and the relevant public guardian or public advocate office.',
};

const STATE_NAME_TO_CODE = Object.keys(STATE_DETAILS).reduce((map, code) => {
  map[code] = code;
  map[STATE_DETAILS[code].name.toUpperCase()] = code;
  map[`AU-${code}`] = code;
  return map;
}, {});

function normalizeState(state) {
  const raw = String(state || '').trim().toUpperCase();
  if (!raw) return null;
  if (STATE_NAME_TO_CODE[raw]) return STATE_NAME_TO_CODE[raw];
  const trimmed = raw.startsWith('AU-') ? raw.slice(3) : raw;
  return AU_STATES.includes(trimmed) ? trimmed : null;
}

/** Normalise stored clauses (plain objects) into `{key,title,body}` sections. */
function toSections(clauses) {
  return (clauses || []).map((clause) => ({
    key: clause.key || '',
    title: clause.title || '',
    body: clause.body || '',
  }));
}

function detailsForState(state) {
  const code = normalizeState(state);
  return code ? { code, ...STATE_DETAILS[code] } : { code: null, ...DEFAULT_STATE };
}

/** Fill {{placeholders}} from the participant/provider/period context. */
function renderBody(body, context = {}) {
  return String(body || '').replace(/\{\{\s*(\w+)\s*\}\}/g, (_, name) => {
    const value = context[name];
    if (value === undefined || value === null) return `{{${name}}}`;
    return String(value);
  });
}

function baseClauses(state) {
  const details = detailsForState(state);
  return [
    {
      key: 'parties',
      title: 'Parties',
      body:
        `This Service Agreement is between the provider ({{providerName}}) and one participant ({{participantName}}). ` +
        `Where a guardian or nominee ({{nomineeName}}) is appointed, that person is the only additional party and signs as the participant's representative. ` +
        `The agreement covers supported independent living and related supports in ${details.name}.`,
    },
    {
      key: 'supports_and_fees',
      title: 'Supports and fees',
      body:
        `The supports, support item numbers, hours, weekly patterns and unit prices are set out in the attached calculation schedule, which forms part of this agreement. ` +
        `NDIS support prices are GST-free (GST code P2); no GST is added to provider support fees. ` +
        `Where the participant or provider has an agreed client-specific or organisation price override, that override applies as recorded in the schedule. ` +
        `The 52-week annual projection is shown for reference; when an effective period is stated, weekly, period and annualised amounts follow the actual weeks and scheduled dates in that period. ` +
        `Board and lodging is a participant contribution and is shown alongside, not added to, provider support billing. ` +
        `Invoices are issued {{paymentFrequency}} for supports delivered.`,
    },
    {
      key: 'public_holidays',
      title: 'Public holidays',
      body:
        `A service scheduled on a public holiday is not cancelled, removed or replaced. If a scheduled support falls on a public holiday in ${details.name} (whether a weekday, Saturday or Sunday), ` +
        `that occurrence is billed at the NDIS Public Holiday support-item price for the equivalent support, subject to the same client or organisation price overrides and NDIS price caps. ` +
        `If the NDIS catalogue does not publish a Public Holiday support item for that support (for example a fixed-fee sleepover), the agreed fee for the support applies. ` +
        `Employee pay for work on a public holiday follows the SCHADS Award public-holiday rates.`,
    },
    {
      key: 'period_review',
      title: 'Term and review',
      body:
        `This agreement takes effect on {{effectiveFrom}} and continues until {{effectiveTo}} unless terminated earlier in writing. ` +
        `The provider will review the supports, risks, goals and fees with the participant (and their guardian or nominee) at least every quarter, and whenever the participant's NDIS plan or needs change. ` +
        `The calculation schedule states the effective period, the number of days and actual weeks covered, and the corresponding years of the agreement.`,
    },
    {
      key: 'cancellation',
      title: 'Cancellation and short-notice changes',
      body:
        `The participant and provider will give as much notice as practicable of any change or cancellation. ` +
        `Short-notice cancellation or no-access charges follow NDIS rules: up to 2 business days for NDIA-managed supports and up to 7 days for plan-managed and self-managed supports, ` +
        `where the provider cannot replace the support or redeploy the worker. A service cancelled at short notice may be claimed in accordance with the NDIS Pricing Arrangements and Price Limits.`,
    },
    {
      key: 'obligations',
      title: 'Rights, obligations and Code of Conduct',
      body:
        `The provider and its workers will comply with the NDIS Code of Conduct, the NDIS Practice Standards and all applicable work health and safety and employment laws. ` +
        `The participant has the right to be treated with dignity and respect, to make their own decisions where able, to privacy and confidentiality, and to raise concerns without disadvantage. ` +
        `Restrictive practices will not be used unless authorised under the NDIS Rules and this agreement. The participant agrees to provide accurate information and to treat workers with respect.`,
    },
    {
      key: 'privacy',
      title: 'Privacy and records',
      body:
        `The provider collects, uses and discloses personal information in accordance with the Privacy Act 1988 (Cth) and the ${details.privacyAct}. ` +
        `Information is used to deliver and coordinate supports, claim payment from the participant's NDIS plan manager or the NDIA, and meet legal obligations. ` +
        `The participant (or guardian or nominee) may ask to access or correct records, and may withdraw consent for a purpose that is not required by law or the NDIS Practice Standards.`,
    },
    {
      key: 'complaints',
      title: 'Feedback, complaints and disputes',
      body:
        `The provider has an open feedback and complaints process. A complaint may be made in writing or verbally, and will be acknowledged and resolved within a reasonable time. ` +
        `The participant (or guardian or nominee) may also contact the NDIS Quality and Safeguards Commission on 1800 035 544 or at ndiscommission.gov.au. ` +
        `If a dispute cannot be resolved, the parties agree to try mediation or advocacy support before taking further action.`,
    },
    {
      key: 'guardianship',
      title: 'Guardianship, advocacy and decision-making',
      body:
        `Where the participant has a guardian, administrator or nominee, that person's authority is recognised only to the extent of the order or endorsement (including any PACE endorsement). ` +
        `For this agreement and ${details.name}, appointments and decision-making support are governed through ${details.guardianship} ` +
        `The participant has the right to an independent advocate at any time.`,
    },
    {
      key: 'signatures',
      title: 'Signatures',
      body:
        `This agreement may be signed electronically or on paper. It is signed by the participant or their guardian or nominee, and on behalf of the provider by an authorised representative. ` +
        `Where the agreement was signed outside the Carenest app, the provider records the externally signed copy, attaches the signed PDF, and confirms in the app that it is signed; that confirmation is sufficient to activate the agreement. ` +
        `Each party consents to the electronic recording of signatures and dates.`,
    },
  ];
}

/**
 * Return the built-in starter set for a state/territory. Unknown or blank
 * states receive the national default set. Each clause is a plain object
 * `{ key, title, body }` that the agreement stores as an editable section.
 *
 * @param {string|null} state AU state/territory code (e.g. 'NSW' or 'AU-VIC')
 * @param {Object} [context] optional placeholder values
 */
function getStarterClauses(state, context = {}) {
  const details = detailsForState(state);
  return {
    state: details.code,
    stateName: details.name,
    clauses: baseClauses(state).map((clause) => ({
      key: clause.key,
      title: clause.title,
      body: renderBody(clause.body, context),
    })),
  };
}

/** List all supported state codes with display names. */
function listStateOptions() {
  return Object.entries(STATE_DETAILS).map(([code, details]) => ({
    code,
    name: details.name,
  }));
}

module.exports = {
  AU_STATES,
  STATE_DETAILS,
  normalizeState,
  renderBody,
  toSections,
  getStarterClauses,
  listStateOptions,
};

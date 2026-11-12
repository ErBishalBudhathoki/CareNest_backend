'use strict';

/**
 * Tenant scoping helpers for stored files.
 *
 * Private objects live in a bucket shared by every organisation (and by dev +
 * prod). Environment scoping alone (see utils/envScope) does not stop one
 * tenant from reading another tenant's receipt, certification or ID document:
 * the object key carries no ownership. New uploads therefore embed the owning
 * organisation as an `org/<organizationId>/` segment, and every private read
 * verifies that segment against the caller's validated memberships.
 */
const { KNOWN_SCOPES } = require('./envScope');

const ORG_SEGMENT = 'org';
const ORG_ID_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;

function normalizeKey(key) {
  return String(key == null ? '' : key)
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .replace(/\/{2,}/g, '/');
}

function splitEnvironmentScope(key) {
  const clean = normalizeKey(key);
  const segments = clean.split('/').filter((segment) => segment !== '');
  if (segments.length > 1 && KNOWN_SCOPES.includes(segments[0])) {
    return { environment: segments[0], segments: segments.slice(1) };
  }
  return { environment: null, segments };
}

/**
 * Insert `org/<organizationId>/` directly after the environment prefix.
 * `logos/` is intentionally excluded by callers: organisation logos are public
 * branding and the public handler only serves keys under `logos/`.
 */
function organizationScopedKey(key, organizationId) {
  const id = String(organizationId == null ? '' : organizationId).trim();
  if (!ORG_ID_PATTERN.test(id)) {
    throw new Error('Invalid organization id for file scope');
  }

  const { environment, segments } = splitEnvironmentScope(key);

  if (segments[0] === ORG_SEGMENT && segments.length > 1) {
    if (segments[1] !== id) {
      throw new Error('File key is already scoped to a different organization');
    }
    return environment ? `${environment}/${segments.join('/')}` : segments.join('/');
  }

  const scoped = [ORG_SEGMENT, id, ...segments].join('/');
  return environment ? `${environment}/${scoped}` : scoped;
}

/**
 * Return the organisation encoded in a key, or null for legacy/unscoped keys.
 */
function extractOrganizationScope(key) {
  const { segments } = splitEnvironmentScope(key);
  const index = segments.indexOf(ORG_SEGMENT);
  if (index === -1 || index + 1 >= segments.length) return null;
  const candidate = segments[index + 1];
  return ORG_ID_PATTERN.test(candidate) ? candidate : null;
}

/**
 * First meaningful path segment after the environment/org prefixes, used to
 * pick the collection that can prove ownership of a legacy key.
 */
function folderForKey(key) {
  const { segments } = splitEnvironmentScope(key);
  const start = segments[0] === ORG_SEGMENT ? 2 : 0;
  return segments[start] || '';
}

function basenameForKey(key) {
  const { segments } = splitEnvironmentScope(key);
  return segments.length ? segments[segments.length - 1] : '';
}

module.exports = {
  ORG_SEGMENT,
  normalizeKey,
  organizationScopedKey,
  extractOrganizationScope,
  folderForKey,
  basenameForKey,
};

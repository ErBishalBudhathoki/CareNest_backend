/**
 * Restores PII placeholders that the app moves out of request URLs.
 *
 * Emails in URL paths/queries end up in proxy and Cloud Run access logs.
 * The app replaces every email-like path segment with `~<index>` and every
 * email-like query value with `~`, and sends the originals in the
 * `X-Pii-Segments` header (base64url JSON: { path: [...], query: { name: value } }).
 * This middleware puts them back into `req.url` before Express matches routes,
 * so routes, validators and controllers are unchanged.
 *
 * The header only restores values the client would otherwise have put in the
 * URL — it cannot grant any additional access. Malformed headers are ignored
 * (the route validators then reject the placeholder as an invalid email).
 */

const HEADER = 'x-pii-segments';
const PLACEHOLDER_QUERY_VALUE = '~';
const PATH_PLACEHOLDER = /~(\d+)/g;

function looksLikeEmail(value) {
  return typeof value === 'string' && value.includes('@') && value.length <= 512;
}

function restorePiiSegments(req, res, next) {
  const raw = req.headers[HEADER];
  if (!raw) return next();
  // Never forward the header to downstream handlers or logs.
  delete req.headers[HEADER];

  let payload;
  try {
    const json = Buffer.from(String(raw), 'base64').toString('utf8');
    payload = JSON.parse(json);
  } catch (_) {
    return next();
  }
  if (!payload || typeof payload !== 'object') return next();

  try {
    const pathValues = Array.isArray(payload.path) ? payload.path : [];
    const queryValues =
      payload.query && typeof payload.query === 'object' ? payload.query : {};

    const queryStart = req.url.indexOf('?');
    let path = queryStart === -1 ? req.url : req.url.slice(0, queryStart);
    const query = queryStart === -1 ? '' : req.url.slice(queryStart + 1);

    let changed = false;
    path = path.replace(PATH_PLACEHOLDER, (match, indexRaw) => {
      const value = pathValues[Number(indexRaw)];
      if (!looksLikeEmail(value)) return match;
      changed = true;
      return encodeURIComponent(value);
    });

    let rebuiltQuery = query;
    if (query) {
      rebuiltQuery = query
        .split('&')
        .map((pair) => {
          const eq = pair.indexOf('=');
          if (eq === -1) return pair;
          const key = pair.slice(0, eq);
          const value = pair.slice(eq + 1);
          if (value !== PLACEHOLDER_QUERY_VALUE) return pair;
          let decodedKey;
          try {
            decodedKey = decodeURIComponent(key);
          } catch (_) {
            return pair;
          }
          const original = queryValues[decodedKey];
          if (!looksLikeEmail(original)) return pair;
          changed = true;
          return `${key}=${encodeURIComponent(original)}`;
        })
        .join('&');
    }

    if (changed) {
      req.url = rebuiltQuery ? `${path}?${rebuiltQuery}` : path;
      if (rebuiltQuery) {
        // Express's built-in query middleware has already parsed req.query
        // from the original URL (it is an own property on req), so re-parse
        // the restored query for handlers. qs matches Express's default
        // extended query parser.
        try {
          // eslint-disable-next-line global-require
          req.query = require('qs').parse(rebuiltQuery);
        } catch (_) {
          // Leave the parsed query untouched; validators will reject.
        }
      }
    }
  } catch (_) {
    // Leave the URL untouched; validators will reject the placeholder.
  }
  return next();
}

module.exports = restorePiiSegments;
module.exports.restorePiiSegments = restorePiiSegments;

export const SECURITY_HEADERS = Object.freeze({
  "content-security-policy":
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'",
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
});

export function applySecurityHeaders(headersOrResponse) {
  if (headersOrResponse?.setHeader) {
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
      headersOrResponse.setHeader(name, value);
    }
    return headersOrResponse;
  }
  return { ...SECURITY_HEADERS, ...(headersOrResponse ?? {}) };
}

export const setSecurityHeaders = applySecurityHeaders;

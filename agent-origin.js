// Canonical external origin for downloadable agent setup artifacts.
// Production must NEVER trust caller-supplied Host or X-Forwarded-Proto.
const labelPattern = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;
function isPublicDns(host) {
  if (typeof host !== 'string' || host.length > 253 || host.length < 4) return false;
  const lower = host.toLowerCase();
  if (lower.endsWith('.local') || lower.endsWith('.localhost') ||
      lower.endsWith('.test') || lower.endsWith('.example') ||
      lower.endsWith('.invalid') || lower === 'localhost' ||
      /^[0-9.]+$/.test(host)) return false;
  const labels = host.split('.');
  return labels.length >= 2 && labels.every(label => labelPattern.test(label));
}

export function resolveAgentOrigin(request, branding = {}) {
  // Any deployed runtime, including absent/staging/development NODE_ENV,
  // must use operator-owned SERVER_HOST over HTTPS. Host headers are untrusted.
  // Explicit same-PC lab: fixed loopback HTTPS origin; never derive from headers.
  if (process.env.LOCAL_PORTAL_SETUP === 'enabled' && process.env.SERVER_HOST === '127.0.0.1' &&
      process.env.LOCAL_LAB_AGENT_ORIGIN === 'https://127.0.0.1:3443' &&
      ['127.0.0.1', '::ffff:127.0.0.1', '::1'].includes(request?.socket?.remoteAddress)) {
    return { host: '127.0.0.1:3443', protocol: 'https' };
  }
  const production = process.env.NODE_ENV !== 'test';
  if (production) {
    const host = String(process.env.SERVER_HOST || '').trim();
    if (!isPublicDns(host)) return null;
    return { host, protocol: 'https' };
  }

  const host = String(request?.headers?.host || branding?.server_host || '').trim();
  // Test/dev may use loopback with a port. Never interpolate shell quoting,
  // CR/LF, embedded schemes or attacker-controlled redirects into scripts.
  if (!/^[A-Za-z0-9][A-Za-z0-9.-]*(?::[1-9][0-9]{0,4})?$/.test(host) ||
      host.includes('..') || host.length > 259) return null;
  const protocol = request?.protocol === 'https' ? 'https' : 'http';
  return { host, protocol };
}

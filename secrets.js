const SECRET_PATHS = [
  /(^|\/)\.env(\.(?!example$|sample$|template$)[^/]*)?$/i,
  /\.(pem|key|p12|pfx|keystore|jks|tfstate)(\.backup)?$/i,
  /(^|\/)id_(rsa|dsa|ecdsa|ed25519)$/,
  /(^|\/)(\.npmrc|\.netrc|\.pypirc|\.git-credentials|credentials|credentials\.json)$/i,
  /(^|\/)(service-account[^/]*|gha-creds-[^/]*)\.json$/i
];

const SECRET_VALUES = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----\r?\n[A-Za-z0-9+/]{20}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bgh[pousr]_[A-Za-z0-9]{36,}\b/,
  /\bgithub_pat_[A-Za-z0-9_]{60,}\b/,
  /\bsk-(ant-|or-v1-|proj-)?[A-Za-z0-9_-]{32,}\b/
];

const isSecretPath = path => SECRET_PATHS.some(p => p.test(path));

// knownSecrets are the credentials this run was given
const containsSecret = (text, knownSecrets = []) =>
  SECRET_VALUES.some(p => p.test(text)) || knownSecrets.some(s => s && s.length >= 8 && text.includes(s));

const redact = (text, knownSecrets = []) => {
  let out = String(text);
  for (const s of knownSecrets) if (s && s.length >= 8) out = out.split(s).join('***');
  for (const p of SECRET_VALUES) out = out.replace(new RegExp(p, 'g'), '***');
  return out;
};

// Command output may print secrets in forms of its own, e.g. a scanner's finding
const ASSIGNED = /((?:api[_-]?key|secret|token|passw(?:or)?d)["']?\s*[:=]\s*["']?)[^\s"',;]{8,}/gi;
const redactOutput = (text, knownSecrets) => redact(text, knownSecrets).replace(ASSIGNED, '$1***');

module.exports = { isSecretPath, containsSecret, redact, redactOutput };

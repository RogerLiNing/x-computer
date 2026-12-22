# Security Policy

## Supported Versions

| Version | Supported          |
| ------- | ------------------ |
| 0.1.x   | :white_check_mark: |

## Reporting a Vulnerability

We take security seriously. If you discover a security vulnerability, please report it responsibly.

### How to Report

1. **Do NOT** create a public GitHub issue for security vulnerabilities
2. Email security details to: [security@x-computer.dev](mailto:security@x-computer.dev)
3. Include:
   - Description of the vulnerability
   - Steps to reproduce
   - Potential impact
   - Suggested fix (if any)

### What to Expect

- We will acknowledge receipt within 48 hours
- We will investigate and provide an initial assessment within 7 days
- We will work with you to understand and resolve the issue
- We will credit you in the security advisory (unless you prefer anonymity)

### Scope

Security issues we're interested in:

- Authentication/authorization bypasses
- Remote code execution
- SQL injection
- Cross-site scripting (XSS)
- Cross-site request forgery (CSRF)
- Sensitive data exposure
- Container escape vulnerabilities

### Out of Scope

- Issues in dependencies (please report to the dependency maintainers)
- Issues requiring physical access to a user's device
- Social engineering attacks
- Denial of service attacks that require excessive resources

## Security Best Practices

When deploying X-Computer:

1. **Never commit secrets** — Use environment variables or `{env:VAR_NAME}` placeholders
2. **Enable container isolation** — Production **refuses to start** unless `container.enabled: true` (or `USE_CONTAINER_ISOLATION=true`); do not use `networkMode: host`
3. **Set `SHARE_SECRET` and credential keys** — Strong random `SHARE_SECRET`; set `SERVER_CREDENTIALS_KEY` for SSH credential encryption
4. **Configure `FRONTEND_URL`** — CORS allowlist; additional frontends can be listed in `FRONTEND_URLS`. Do not rely on open CORS
5. **Disable anonymous access** — Keep `auth.allowAnonymous` false in production
6. **Use HTTPS** — Always deploy behind HTTPS in production
7. **Keep updated** — Regularly update to the latest version
8. **Review audit logs** — Monitor the audit trail for suspicious activity

See [Security Status](docs/SECURITY_STATUS.md) for the current hardening checklist. Older “production ready” claims in archived docs may be outdated — trust this file and the code.

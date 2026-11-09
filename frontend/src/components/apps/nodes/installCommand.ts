/** The one-liner a person pastes on a server to install x-node and enroll it with this X. */
export function buildInstallCommand(origin: string, token: string, name: string, labels: string[]): string {
  const base = origin.replace(/\/+$/, '');
  const parts = [`curl -fsSL ${base}/downloads/x-node-install.sh | bash -s -- ${token}`, `--name ${shellQuote(name)}`];
  if (labels.length) parts.push(`--labels ${shellQuote(labels.join(','))}`);
  if (!/^https:\/\/x\.itoolcloud\.cn$/.test(base)) parts.push(`--server ${shellQuote(base)}`);
  return parts.join(' ');
}

function shellQuote(value: string): string {
  return /^[\w.,:@/-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`;
}

export function parseLabels(raw: string): string[] {
  return [...new Set(raw.split(/[,，\s]+/).map((label) => label.trim().toLowerCase()).filter(Boolean))];
}

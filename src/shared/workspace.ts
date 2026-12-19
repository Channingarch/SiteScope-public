export interface Project {
  id: string;
  name: string;
  url: string;
  createdAt: string;
}

export interface Workspace {
  projects: Project[];
  settings: { name: string };
}

export class ValidationError extends Error {}

export function normalizeWebsiteUrl(input: unknown): string {
  if (typeof input !== 'string' || input.length > 2048) {
    throw new ValidationError('Enter a website URL up to 2,048 characters.');
  }
  const value = input.trim();
  if (!value || /[\s\\]/u.test(value)) throw new ValidationError('Enter a valid website URL.');
  const scheme = /^[a-z][a-z\d+.-]*:/i.exec(value)?.[0];
  const bareHost = /^(?:[^:/?#]+\.[^:/?#]+|localhost):\d+(?:[/?#]|$)/i.test(value);
  if (value.startsWith('/') || (scheme && !bareHost && !/^https?:\/\/[^/]/i.test(value))) {
    throw new ValidationError('Use a website address or a full HTTP or HTTPS URL.');
  }
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(value) ? value : `https://${value}`);
  } catch {
    throw new ValidationError('Enter a valid website URL.');
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new ValidationError('Use an HTTP or HTTPS URL without credentials.');
  }
  url.hash = '';
  return url.href;
}

export function validateName(input: unknown): string {
  if (typeof input !== 'string' || !input.trim() || input.trim().length > 80) {
    throw new ValidationError('Enter a name between 1 and 80 characters.');
  }
  return input.trim();
}

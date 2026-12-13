import { Request } from 'express';

/**
 * The API's own address as the phone reached it, for links the in-app browser opens.
 * PUBLIC_API_URL overrides it (set it behind a proxy that does not send X-Forwarded-*).
 */
export function publicApiBase(request: Request): string {
  const configured = process.env.PUBLIC_API_URL?.trim().replace(/\/+$/, '');
  if (configured) return configured;
  const forwardedProto = String(request.headers['x-forwarded-proto'] ?? '').split(',')[0].trim();
  const forwardedHost = String(request.headers['x-forwarded-host'] ?? '').split(',')[0].trim();
  const proto = forwardedProto || request.protocol || 'http';
  const host = forwardedHost || request.get('host') || 'localhost';
  return `${proto}://${host}`;
}

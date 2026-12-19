// Private file storage on Cloudflare R2 (S3-compatible).
// Nothing in the bucket is public. Every upload and download uses a URL signed by
// the server that stops working after a few minutes.
import crypto from 'node:crypto';
import { AwsClient } from 'aws4fetch';
import { HttpError } from './http.js';

let mock = null; // used by the local test server only
export function setStorageMock(m) {
  mock = m;
}

function cfg() {
  const { R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET } = process.env;
  if (!R2_ACCOUNT_ID || !R2_ACCESS_KEY_ID || !R2_SECRET_ACCESS_KEY || !R2_BUCKET) {
    throw new HttpError(503, 'File storage is not connected yet.');
  }
  return {
    client: new AwsClient({
      accessKeyId: R2_ACCESS_KEY_ID,
      secretAccessKey: R2_SECRET_ACCESS_KEY,
      service: 's3',
      region: 'auto',
    }),
    base: `https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com/${R2_BUCKET}`,
  };
}

export function storageConfigured() {
  return Boolean(mock) || Boolean(process.env.R2_ACCOUNT_ID && process.env.R2_ACCESS_KEY_ID && process.env.R2_SECRET_ACCESS_KEY && process.env.R2_BUCKET);
}

const encKey = (key) => key.split('/').map(encodeURIComponent).join('/');

export function objectUrlUnsigned(key) {
  if (mock) return mock.unsignedUrl(key);
  return `${cfg().base}/${encKey(key)}`;
}

function contentDisposition(filename) {
  const ascii = filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, "'");
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

export async function signedGet(key, { expires = 600, filename, contentType } = {}) {
  if (mock) return mock.signedGet(key, { expires, filename, contentType });
  const { client, base } = cfg();
  const url = new URL(`${base}/${encKey(key)}`);
  url.searchParams.set('X-Amz-Expires', String(expires));
  if (filename) url.searchParams.set('response-content-disposition', contentDisposition(filename));
  if (contentType) url.searchParams.set('response-content-type', contentType);
  const signed = await client.sign(url.toString(), { method: 'GET', aws: { signQuery: true } });
  return signed.url;
}

export async function signedPut(key, { expires = 1800 } = {}) {
  if (mock) return mock.signedPut(key, { expires });
  const { client, base } = cfg();
  const url = new URL(`${base}/${encKey(key)}`);
  url.searchParams.set('X-Amz-Expires', String(expires));
  const signed = await client.sign(url.toString(), { method: 'PUT', aws: { signQuery: true } });
  return signed.url;
}

export async function headObject(key) {
  if (mock) return mock.head(key);
  const { client, base } = cfg();
  const res = await client.fetch(`${base}/${encKey(key)}`, { method: 'HEAD' });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Storage HEAD failed: ${res.status}`);
  return { size: Number(res.headers.get('content-length') || 0), contentType: res.headers.get('content-type') };
}

export async function deleteObject(key) {
  if (!key || key.startsWith('static:')) return;
  if (mock) return mock.del(key);
  const { client, base } = cfg();
  const res = await client.fetch(`${base}/${encKey(key)}`, { method: 'DELETE' });
  if (!res.ok && res.status !== 404) console.error('Storage delete failed', key, res.status);
}

export function newKey(prefix, ext) {
  return `${prefix}-${crypto.randomBytes(18).toString('base64url')}.${ext}`;
}

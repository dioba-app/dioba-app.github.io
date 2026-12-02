'use strict';
/*
 * A small S3 client (no packages): put, get, list and delete objects, signed with AWS Signature Version 4.
 * Works with any S3-compatible storage: Contabo Object Storage, Backblaze B2, Cloudflare R2, AWS S3, MinIO.
 * Uses path-style URLs: <endpoint>/<bucket>/<key>.
 */
const crypto = require('node:crypto');

const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');
const hmac = (key, data) => crypto.createHmac('sha256', key).update(data).digest();
// RFC 3986 encoding, as SigV4 wants it
const enc = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());

/**
 * Signs a request. Returns the headers to send (Authorization, x-amz-date, x-amz-content-sha256 and the extra ones).
 * opts: { method, host, path (already encoded), query: {k: v}, headers: {k: v}, payloadHash, accessKey, secretKey, region, date: Date }
 */
function sign(opts) {
  const amzDate = (opts.date || new Date()).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const day = amzDate.slice(0, 8);
  const headers = Object.assign({}, opts.headers || {}, { host: opts.host, 'x-amz-content-sha256': opts.payloadHash, 'x-amz-date': amzDate });
  const names = Object.keys(headers).map((k) => k.toLowerCase()).sort();
  const lower = {};
  for (const k of Object.keys(headers)) lower[k.toLowerCase()] = String(headers[k]).trim().replace(/\s+/g, ' ');
  const query = Object.keys(opts.query || {}).sort().map((k) => enc(k) + '=' + enc(String(opts.query[k]))).join('&');
  const canonical = [opts.method, opts.path, query, names.map((n) => n + ':' + lower[n] + '\n').join(''), names.join(';'), opts.payloadHash].join('\n');
  const scope = day + '/' + opts.region + '/s3/aws4_request';
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256(canonical)].join('\n');
  const key = hmac(hmac(hmac(hmac('AWS4' + opts.secretKey, day), opts.region), 's3'), 'aws4_request');
  const signature = crypto.createHmac('sha256', key).update(toSign).digest('hex');
  const out = {};
  for (const k of Object.keys(headers)) if (k !== 'host') out[k] = headers[k];
  out.Authorization = 'AWS4-HMAC-SHA256 Credential=' + opts.accessKey + '/' + scope + ', SignedHeaders=' + names.join(';') + ', Signature=' + signature;
  return out;
}

function client(cfg, fetchImpl = globalThis.fetch) {
  const endpoint = new URL(cfg.endpoint);
  const region = cfg.region || 'us-east-1';
  async function request(method, key, { query = {}, body = null } = {}) {
    const path = (endpoint.pathname.replace(/\/+$/, '') + '/' + enc(cfg.bucket) + (key ? '/' + key.split('/').map(enc).join('/') : '')) || '/';
    const payload = body || Buffer.alloc(0);
    const headers = sign({ method, host: endpoint.host, path, query, payloadHash: sha256(payload), accessKey: cfg.accessKey, secretKey: cfg.secretKey, region });
    const qs = Object.keys(query).sort().map((k) => enc(k) + '=' + enc(String(query[k]))).join('&');
    const res = await fetchImpl(endpoint.origin + path + (qs ? '?' + qs : ''), { method, headers, body: body || undefined });
    if (!res.ok) {
      const text = (await res.text().catch(() => '')).slice(0, 300);
      const code = (text.match(/<Code>([^<]+)<\/Code>/) || [])[1];
      throw new Error('Storage answered HTTP ' + res.status + (code ? ' (' + code + ')' : '') + ' to ' + method + ' ' + (key || cfg.bucket) + '.');
    }
    return res;
  }
  return {
    put: (key, body) => request('PUT', key, { body }),
    get: async (key) => Buffer.from(await (await request('GET', key)).arrayBuffer()),
    del: (key) => request('DELETE', key),
    /** Every key under a prefix (follows continuation tokens). */
    list: async (prefix) => {
      const keys = [];
      let token = null;
      for (let page = 0; page < 100; page++) {
        const query = { 'list-type': '2', prefix };
        if (token) query['continuation-token'] = token;
        const xml = await (await request('GET', '', { query })).text();
        for (const m of xml.matchAll(/<Key>([^<]+)<\/Key>/g)) keys.push(m[1].replace(/&amp;/g, '&'));
        const next = xml.match(/<NextContinuationToken>([^<]+)<\/NextContinuationToken>/);
        if (!/<IsTruncated>true<\/IsTruncated>/.test(xml) || !next) break;
        token = next[1];
      }
      return keys;
    }
  };
}

module.exports = { sign, client, sha256 };

'use strict';
/*
 * Encrypts Steam keys at rest with AES-256-GCM. The 32-byte master key lives in a file outside the
 * website and the database (default /etc/dioba-app/secret.key), readable only by root and the app.
 * Each ciphertext is bound to its studio, so a key copied to another studio's row won't decrypt.
 */
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_FILE = process.env.DIOBA_APP_SECRET_FILE || '/etc/dioba-app/secret.key';

function createSecretFile(file = DEFAULT_FILE) {
  if (fs.existsSync(file)) return false;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, crypto.randomBytes(32).toString('hex') + '\n', { mode: 0o600, flag: 'wx' });
  return true;
}

function loadSecret(file = DEFAULT_FILE) {
  const hex = fs.readFileSync(file, 'utf8').trim();
  if (!/^[0-9a-f]{64}$/i.test(hex)) throw new Error('The secret file is not a 32-byte hex key: ' + file);
  return Buffer.from(hex, 'hex');
}

function encrypt(secret, plaintext, context) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', secret, iv);
  c.setAAD(Buffer.from(String(context)));
  const ct = Buffer.concat([c.update(String(plaintext), 'utf8'), c.final()]);
  return 'v1:' + Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64');
}

function decrypt(secret, blob, context) {
  const s = String(blob || '');
  if (!s.startsWith('v1:')) throw new Error('Unknown key format');
  const raw = Buffer.from(s.slice(3), 'base64');
  const d = crypto.createDecipheriv('aes-256-gcm', secret, raw.subarray(0, 12));
  d.setAAD(Buffer.from(String(context)));
  d.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8');
}

module.exports = { DEFAULT_FILE, createSecretFile, loadSecret, encrypt, decrypt };

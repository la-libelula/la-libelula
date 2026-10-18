import crypto from 'crypto';

export const CODE_REGEX = /^[0-9*#]{4}$/;
export const ENCRYPTED_CODE_REGEX = /^[0-9a-fA-F]{24}:[0-9a-fA-F]{32}:[0-9a-fA-F]{8}$/;

/**
 * Obtiene y valida la clave de cifrado desde la variable de entorno KEYBOX_ENCRYPTION_KEY.
 * Requiere exactamente 64 caracteres hexadecimales (256 bits).
 * Permite inyectar overrideKey exclusivamente para testing controlado.
 */
export function getKeyboxEncryptionKey(overrideKey) {
  const key = overrideKey !== undefined ? overrideKey : process.env.KEYBOX_ENCRYPTION_KEY;
  if (!key || typeof key !== 'string' || !/^[0-9a-fA-F]{64}$/.test(key)) {
    throw new Error('KEYBOX_ENCRYPTION_KEY no está configurada o no tiene 64 caracteres hexadecimales (256 bits).');
  }
  return Buffer.from(key, 'hex');
}

/**
 * Cifra un código de 4 caracteres usando AES-256-GCM.
 * Genera un IV aleatorio de 12 bytes y obtiene un Auth Tag de 16 bytes.
 * Formato serializado: <iv_hex (24)>:<tag_hex (32)>:<cipher_hex (8)> (66 caracteres).
 */
export function encryptKeyboxCode(plainCode, keyBuffer) {
  if (typeof plainCode !== 'string' || !CODE_REGEX.test(plainCode)) {
    throw new Error('El código debe ser una cadena de texto de exactamente 4 caracteres válidos (0-9, * o #).');
  }
  if (!Buffer.isBuffer(keyBuffer) || keyBuffer.length !== 32) {
    throw new Error('Clave de cifrado inválida: debe ser un Buffer de 32 bytes.');
  }

  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', keyBuffer, iv);
  let encrypted = cipher.update(plainCode, 'utf8', 'hex');
  encrypted += cipher.final('hex');
  const tag = cipher.getAuthTag().toString('hex');

  return iv.toString('hex') + ':' + tag + ':' + encrypted;
}

/**
 * Descifra un código serializado usando AES-256-GCM y valida su autenticidad.
 * Si los datos o el tag han sido alterados, createDecipheriv/final lanza error de autenticación.
 */
export function decryptKeyboxCode(encryptedStr, keyBuffer) {
  if (typeof encryptedStr !== 'string' || !ENCRYPTED_CODE_REGEX.test(encryptedStr)) {
    throw new Error('Formato de código cifrado inválido.');
  }
  if (!Buffer.isBuffer(keyBuffer) || keyBuffer.length !== 32) {
    throw new Error('Clave de cifrado inválida: debe ser un Buffer de 32 bytes.');
  }

  const [ivHex, tagHex, cipherHex] = encryptedStr.split(':');
  const decipher = crypto.createDecipheriv('aes-256-gcm', keyBuffer, Buffer.from(ivHex, 'hex'));
  decipher.setAuthTag(Buffer.from(tagHex, 'hex'));

  let decrypted = decipher.update(cipherHex, 'hex', 'utf8');
  decrypted += decipher.final('utf8');

  if (!CODE_REGEX.test(decrypted)) {
    throw new Error('El código descifrado no cumple el formato esperado.');
  }

  return decrypted;
}

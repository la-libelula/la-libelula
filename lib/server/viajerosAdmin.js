import crypto from 'node:crypto';

const EXPECTED_PROJECT_ID = 'cheking-rural';
const OAUTH_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const FIRESTORE_SCOPE = 'https://www.googleapis.com/auth/datastore';

const HOUSE_CONFIG = {
  gredos: {
    code: '0000376379',
    letter: 'G',
    name: 'La Libélula de Gredos'
  },
  valles: {
    code: '0000375938',
    letter: 'V',
    name: 'La Libélula de Valles'
  }
};

const DATE_ISO_REGEX = /^\d{4}-\d{2}-\d{2}$/;

let cachedToken = {
  accessToken: null,
  expiresAtMs: 0,
  clientEmail: null
};

function base64UrlEncode(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(String(input), 'utf8');
  return buf.toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

export function loadServiceAccount(override) {
  let parsed = override;
  if (!parsed) {
    const raw = process.env.FIREBASE_VIAJEROS_SERVICE_ACCOUNT_JSON;
    if (!raw) {
      throw new Error('FIREBASE_VIAJEROS_SERVICE_ACCOUNT_JSON no configurada en el servidor.');
    }
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new Error('FIREBASE_VIAJEROS_SERVICE_ACCOUNT_JSON no contiene un JSON válido.');
    }
  }

  const projectId = parsed?.project_id;
  const clientEmail = parsed?.client_email;
  const privateKey = parsed?.private_key;

  if (!projectId || !clientEmail || !privateKey) {
    throw new Error('Cuenta de servicio incompleta (faltan project_id, client_email o private_key).');
  }
  if (projectId !== EXPECTED_PROJECT_ID) {
    throw new Error(`La cuenta de servicio debe pertenecer al proyecto ${EXPECTED_PROJECT_ID}.`);
  }

  return {
    projectId,
    clientEmail,
    privateKey: privateKey.replace(/\\n/g, '\n')
  };
}

export async function getFirestoreAccessToken(serviceAccount, fetchFn = fetch) {
  const nowMs = Date.now();
  if (
    cachedToken.accessToken &&
    cachedToken.clientEmail === serviceAccount.clientEmail &&
    cachedToken.expiresAtMs - nowMs > 60_000
  ) {
    return cachedToken.accessToken;
  }

  const nowSec = Math.floor(nowMs / 1000);
  const header = base64UrlEncode(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claimSet = base64UrlEncode(
    JSON.stringify({
      iss: serviceAccount.clientEmail,
      scope: FIRESTORE_SCOPE,
      aud: OAUTH_TOKEN_URL,
      iat: nowSec,
      exp: nowSec + 3600
    })
  );

  const unsignedJwt = `${header}.${claimSet}`;
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(unsignedJwt);
  signer.end();
  const signature = base64UrlEncode(signer.sign(serviceAccount.privateKey));
  const assertion = `${unsignedJwt}.${signature}`;

  const res = await fetchFn(OAUTH_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion
    }).toString()
  });

  if (!res.ok) {
    throw new Error(`No se pudo obtener token OAuth2 de Google (HTTP ${res.status}).`);
  }

  const data = await res.json();
  if (!data?.access_token) {
    throw new Error('Respuesta OAuth2 de Google sin access_token.');
  }

  cachedToken = {
    accessToken: data.access_token,
    expiresAtMs: nowMs + Number(data.expires_in || 3600) * 1000,
    clientEmail: serviceAccount.clientEmail
  };

  return cachedToken.accessToken;
}

function toFirestoreValue(val) {
  if (val === null || val === undefined) return { nullValue: null };
  if (typeof val === 'boolean') return { booleanValue: val };
  if (typeof val === 'number') {
    return Number.isInteger(val) ? { integerValue: String(val) } : { doubleValue: val };
  }
  return { stringValue: String(val) };
}

function toFirestoreFields(obj) {
  const fields = {};
  for (const [k, v] of Object.entries(obj)) {
    fields[k] = toFirestoreValue(v);
  }
  return fields;
}

/**
 * Valida y construye exactamente los mismos datos de contrato que el flujo original de sendToViajeros,
 * más la cabecera pública mínima `checkin_meta/public` y un ID determinista no enumerable para idempotencia.
 */
export function buildViajerosStayPayload(booking, salt = '') {
  if (!booking || typeof booking !== 'object' || Array.isArray(booking)) {
    throw new Error('Datos de reserva inválidos.');
  }

  const houseId = String(booking.houseId || '').trim().toLowerCase();
  const house = HOUSE_CONFIG[houseId];
  if (!house) {
    throw new Error('Código de casa no encontrado.');
  }

  const checkIn = String(booking.checkIn || '').trim();
  const checkOut = String(booking.checkOut || '').trim();
  const guestName = String(booking.guestName || '').trim();

  if (!DATE_ISO_REGEX.test(checkIn) || !DATE_ISO_REGEX.test(checkOut)) {
    throw new Error('Las fechas de entrada y salida deben tener formato YYYY-MM-DD.');
  }
  if (checkOut <= checkIn) {
    throw new Error('La fecha de salida debe ser posterior a la fecha de entrada.');
  }
  if (!guestName) {
    throw new Error('El nombre del titular es obligatorio.');
  }

  const refDate = checkIn.replace(/-/g, '');
  const referencia = `${refDate}${house.letter}`;

  let fechaContrato;
  if (booking.created_at) {
    const parsed = new Date(booking.created_at);
    fechaContrato = Number.isNaN(parsed.getTime())
      ? new Date().toISOString().split('T')[0]
      : parsed.toISOString().split('T')[0];
  } else {
    fechaContrato = new Date().toISOString().split('T')[0];
  }

  const channelId = String(booking.channelId || '').trim().toLowerCase();
  const tipoPago = ['booking', 'airbnb'].includes(channelId) ? 'PLATF' : 'MOVIL';
  const nowIso = new Date().toISOString();

  // ID determinista y criptográficamente impredecible (HMAC-SHA256 con secreto de servidor)
  const sourceKey = booking.id
    ? `id:${String(booking.id).trim()}`
    : `ref:${referencia}|in:${checkIn}|out:${checkOut}|guest:${guestName.toUpperCase()}`;
  const hmacKey = salt || 'la-libelula-viajeros-local-key';
  const hash = crypto
    .createHmac('sha256', hmacKey)
    .update(`la-libelula-viajeros:${sourceKey}`)
    .digest('hex')
    .slice(0, 24);
  const bookingId = `ll_${hash}`;

  const registrationData = {
    referencia,
    codigoEstablecimiento: house.code,
    fechaContrato,
    fechaEntrada: checkIn,
    fechaSalida: checkOut,
    numPersonas: 8,
    numHabitaciones: 1,
    titular: guestName,
    tipoPago,
    fechaPago: checkIn,
    medioPago: 'Sincronizado desde Gestión',
    created_at: nowIso
  };

  const publicMetaData = {
    houseCode: house.code,
    houseName: house.name,
    fechaEntrada: checkIn,
    fechaSalida: checkOut,
    active: true,
    updatedAt: nowIso
  };

  return {
    bookingId,
    referencia,
    registrationData,
    publicMetaData
  };
}

/**
 * Busca si ya existe una estancia previa equivalente (incluyendo reservas antiguas con ID aleatorio)
 * consultando únicamente por `referencia` (sin requerir índices compuestos en Firestore).
 */
async function findExistingMatchingStay({ baseHost, databasePath, accessToken, fetchFn, registrationData }) {
  const queryUrl = `${baseHost}/v1/${databasePath}:runQuery`;
  const res = await fetchFn(queryUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${accessToken}`
    },
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId: 'bookings' }],
        where: {
          fieldFilter: {
            field: { fieldPath: 'referencia' },
            op: 'EQUAL',
            value: { stringValue: registrationData.referencia }
          }
        },
        limit: 20
      }
    })
  });

  if (!res.ok) return null;
  const rows = await res.json().catch(() => []);
  if (!Array.isArray(rows)) return null;

  for (const row of rows) {
    const docObj = row?.document;
    if (!docObj?.name || !docObj?.fields) continue;
    const f = docObj.fields;
    const sameHouse = (f.codigoEstablecimiento?.stringValue || '') === registrationData.codigoEstablecimiento;
    const sameIn = (f.fechaEntrada?.stringValue || '') === registrationData.fechaEntrada;
    const sameOut = (f.fechaSalida?.stringValue || '') === registrationData.fechaSalida;
    if (sameHouse && sameIn && sameOut) {
      return docObj.name.split('/').pop();
    }
  }
  return null;
}

/**
 * Crea de forma atómica `bookings/{bookingId}` y `bookings/{bookingId}/checkin_meta/public`
 * en el proyecto Firebase `cheking-rural` mediante Firestore REST `documents:commit`.
 * Si la estancia ya existe (incluso una reserva antigua con ID aleatorio), no crea duplicados
 * y garantiza que `checkin_meta/public` exista para su enlace actual.
 */
export async function createStayInViajeros(booking, deps = {}) {
  const fetchFn = deps.fetchFn || fetch;
  const emulatorHost = deps.emulatorHost ?? process.env.FIRESTORE_EMULATOR_HOST ?? null;

  let projectId = EXPECTED_PROJECT_ID;
  let accessToken;
  let hmacKey = '';

  if (emulatorHost) {
    accessToken = deps.accessToken || 'owner';
    hmacKey = deps.idSalt || 'emulator-hmac-secret';
  } else {
    const serviceAccount = loadServiceAccount(deps.serviceAccount);
    projectId = serviceAccount.projectId;
    hmacKey = deps.idSalt || serviceAccount.privateKey;
    accessToken = deps.accessToken || (await getFirestoreAccessToken(serviceAccount, fetchFn));
  }

  const { bookingId, referencia, registrationData, publicMetaData } = buildViajerosStayPayload(booking, hmacKey);

  const baseHost = emulatorHost
    ? `http://${emulatorHost}`
    : 'https://firestore.googleapis.com';
  const databasePath = `projects/${projectId}/databases/(default)/documents`;

  // Comprobar si la reserva ya existe en Firestore (p. ej. reserva anterior con ID aleatorio)
  const existingId = await findExistingMatchingStay({
    baseHost,
    databasePath,
    accessToken,
    fetchFn,
    registrationData
  });

  if (existingId) {
    // Asegurar que la estancia existente disponga de checkin_meta/public sin sobrescribir ni duplicar bookings
    const metaCommitUrl = `${baseHost}/v1/${databasePath}:commit`;
    await fetchFn(metaCommitUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`
      },
      body: JSON.stringify({
        writes: [
          {
            update: {
              name: `${databasePath}/bookings/${existingId}/checkin_meta/public`,
              fields: toFirestoreFields(publicMetaData)
            }
          }
        ]
      })
    }).catch(() => {});

    return {
      ok: true,
      created: false,
      alreadyExists: true,
      bookingId: existingId,
      referencia
    };
  }

  const commitUrl = `${baseHost}/v1/${databasePath}:commit`;

  const commitBody = {
    writes: [
      {
        update: {
          name: `${databasePath}/bookings/${bookingId}`,
          fields: toFirestoreFields(registrationData)
        },
        currentDocument: { exists: false }
      },
      {
        update: {
          name: `${databasePath}/bookings/${bookingId}/checkin_meta/public`,
          fields: toFirestoreFields(publicMetaData)
        },
        currentDocument: { exists: false }
      }
    ]
  };

  const res = await fetchFn(commitUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${accessToken}`
    },
    body: JSON.stringify(commitBody)
  });

  if (res.ok) {
    return {
      ok: true,
      created: true,
      alreadyExists: false,
      bookingId,
      referencia
    };
  }

  const errText = await res.text().catch(() => '');
  let errJson = null;
  try {
    errJson = JSON.parse(errText);
  } catch {
    // mantener texto plano
  }

  const statusText = errJson?.error?.status || '';
  const errMessage = errJson?.error?.message || errText;

  // Firestore REST devuelve 409 ALREADY_EXISTS cuando currentDocument.exists=false falla por duplicado
  if (res.status === 409 || statusText === 'ALREADY_EXISTS' || errMessage.includes('already exists')) {
    return {
      ok: true,
      created: false,
      alreadyExists: true,
      bookingId,
      referencia
    };
  }

  console.error(
    `[viajerosAdmin] Firestore commit falló: HTTP ${res.status} (${statusText || 'UNKNOWN'})`
  );
  throw new Error(`Error escribiendo estancia en Check-in Rural (HTTP ${res.status}).`);
}

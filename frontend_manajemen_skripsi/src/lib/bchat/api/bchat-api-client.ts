/**
 * B-CHAT E2EE Protocol Layer — API Client (I-01)
 *
 * Implements typed API methods communicating with Laravel 11 backend:
 * - Device Registration & Step-up Authentication
 * - KeyPackage Batch Upload & Partner Fetch
 * - Room Discovery & Handshake Metadata
 * - Welcome Publication & Welcome ACK
 *
 * Security & Reliability Policies:
 * - Uses existing Sanctum session cookie credentials via `@/lib/axios`.
 * - Zero automatic retries on state-mutating requests.
 * - Zero leakage of passwords, private keys, or tokens in logs/errors.
 * - Standardized error transformation via `BchatApiError`.
 */

import axios from '@/lib/axios'
import { normalizeCanonicalUuid } from '@/lib/bchat/storage/bchat-storage-aad'
import { sanitizePublicApiErrorMessage } from './bchat-api-error-sanitizer'
import type {
    BchatSuccessResponse,
    BchatStepUpRequest,
    BchatStepUpResponseData,
    BchatRegistrationNonceRequest,
    BchatRegistrationNonceResponseData,
    BchatDeviceRegisterRequest,
    BchatDeviceRegisterResponseData,
    BchatDeviceRegisterWithReplacementRequest,
    BchatDeviceRevokeResponseData,
    BchatDeviceStatusQuery,
    BchatDeviceStatusData,
    BchatKeyPackageUploadRequest,
    BchatKeyPackageUploadResponseData,
    BchatKeyPackageStatusQuery,
    BchatKeyPackageStatusData,
    BchatRoomSummary,
    BchatRoomDetail,
    BchatPartnerKeyPackageResponseData,
    BchatWelcomePublishRequest,
    BchatWelcomePublishResponseData,
    BchatWelcomeChallengeResponseData,
    BchatWelcomeAckRequest,
    BchatWelcomeAckResponseData,
    BchatRoomSessionData,
    BchatCreateNextSessionRequest,
    BchatSessionWelcomePublishRequest,
    BchatSessionWelcomePublishResponseData,
    BchatSessionWelcomeChallengeResponseData,
    BchatSessionWelcomeAckRequest,
    BchatSendMessageRequest,
    BchatMessageData,
    BchatFetchMessagesQuery,
    BchatPublishCommitRequest,
    BchatPublishCommitResponseData,
    BchatCommitItem,
    BchatCommitAckRequest,
    BchatCommitAckResponseData,
    BchatDeviceKeyPackageResponseData,
    BchatMarkEvictionFallbackRequest,
    BchatMarkEvictionFallbackResponseData,
    BchatAbortCommitRequest,
    BchatAbortCommitResponseData,
    BchatSubmitReceiptsRequest,
    BchatSubmitReceiptsResponseData,
    BchatRoomReopenResponseData,
    BchatUploadSessionStatusData,
    BchatSecurityLogItem,
    BchatServiceStatusData,
} from './bchat-api-types'

function buildDeviceHeaders(deviceUuid?: string): Record<string, string> | undefined {
    if (!deviceUuid || typeof deviceUuid !== 'string' || deviceUuid.trim() === '') {
        return undefined
    }
    return {
        'X-Bchat-Device-Uuid': deviceUuid.trim().toLowerCase(),
    }
}

// -----------------------------------------------------------------------------
// STANDARDIZED B-CHAT API ERROR
// -----------------------------------------------------------------------------

export class BchatApiError extends Error {
    readonly isBchatApiError = true
    readonly status: number
    readonly errorCode?: string
    readonly errors?: Record<string, string[]>
    readonly retryAfterSeconds?: number

    constructor(
        message: string,
        status = 0,
        errorCode?: string,
        errors?: Record<string, string[]>,
        retryAfterSeconds?: number
    ) {
        super(message)
        this.name = 'BchatApiError'
        this.status = status
        this.errorCode = errorCode
        this.errors = errors
        this.retryAfterSeconds = retryAfterSeconds

        // Restore prototype chain for instanceof checks across transpile targets
        Object.setPrototypeOf(this, BchatApiError.prototype)
    }
}

/**
 * Transforms an Axios or unknown error into a structured `BchatApiError`.
 * Prevents leaking raw request payloads containing passwords or cryptographic material.
 */
export function parseBchatApiError(error: unknown): BchatApiError {
    if (error instanceof BchatApiError) {
        return error
    }

    if (error && typeof error === 'object' && 'response' in error) {
        const axiosErr = error as {
            response?: {
                status?: number
                headers?: Record<string, unknown>
                data?: {
                    status?: string
                    message?: string
                    error_code?: string
                    errors?: Record<string, string[]>
                }
            }
            message?: string
        }

        const httpStatus = axiosErr.response?.status ?? 0
        const resData = axiosErr.response?.data
        const rawHeaders = axiosErr.response?.headers
        let retryAfterSeconds: number | undefined
        if (rawHeaders && typeof rawHeaders === 'object') {
            const rawRetryAfter =
                rawHeaders['retry-after'] ??
                rawHeaders['Retry-After']
            if (rawRetryAfter !== undefined && rawRetryAfter !== null) {
                const parsed = Number.parseInt(String(rawRetryAfter).trim(), 10)
                if (Number.isFinite(parsed) && parsed > 0) {
                    retryAfterSeconds = parsed
                }
            }
        }
        const message = sanitizePublicApiErrorMessage(
            resData?.message || axiosErr.message,
            httpStatus,
            'Terjadi kesalahan pada permintaan API B-CHAT.'
        )
        const errorCode = resData?.error_code
        const errors = resData?.errors

        return new BchatApiError(message, httpStatus, errorCode, errors, retryAfterSeconds)
    }

    if (error instanceof Error) {
        return new BchatApiError(sanitizePublicApiErrorMessage(error.message, 0), 0)
    }

    return new BchatApiError('Terjadi kesalahan jaringan atau sistem internal.', 0)
}

// -----------------------------------------------------------------------------
// API CLIENT IMPLEMENTATION
// -----------------------------------------------------------------------------

/**
 * 1. Step-up password re-authentication for device registration.
 * Endpoint: POST /api/bchat/devices/step-up
 */
export async function stepUpDevice(
    payload: BchatStepUpRequest
): Promise<BchatSuccessResponse<BchatStepUpResponseData>> {
    try {
        const res = await axios.post<BchatSuccessResponse<BchatStepUpResponseData>>(
            '/api/bchat/devices/step-up',
            payload
        )
        return res.data
    } catch (err) {
        throw parseBchatApiError(err)
    }
}

/**
 * 2. Issue a single-use registration challenge nonce.
 * Endpoint: POST /api/bchat/devices/registration-nonce
 */
export async function issueRegistrationNonce(
    payload: BchatRegistrationNonceRequest
): Promise<BchatSuccessResponse<BchatRegistrationNonceResponseData>> {
    try {
        const res = await axios.post<
            BchatSuccessResponse<BchatRegistrationNonceResponseData>
        >(
            '/api/bchat/devices/registration-nonce',
            payload
        )
        return res.data
    } catch (err) {
        throw parseBchatApiError(err)
    }
}

/**
 * 3. Register a new device with Proof-of-Possession (PoP) signature.
 * Supports Replacement Protection fields (confirm_replacement, expected_active_device_uuid).
 * Endpoint: POST /api/bchat/devices/register
 */
export async function registerDevice(
    payload: BchatDeviceRegisterRequest | BchatDeviceRegisterWithReplacementRequest
): Promise<BchatSuccessResponse<BchatDeviceRegisterResponseData>> {
    try {
        const res = await axios.post<
            BchatSuccessResponse<BchatDeviceRegisterResponseData>
        >(
            '/api/bchat/devices/register',
            payload
        )
        return res.data
    } catch (err) {
        throw parseBchatApiError(err)
    }
}

/**
 * 3b. Get active device status for the authenticated user.
 * Optionally pass device_uuid to reconcile a staged key.
 * Endpoint: GET /api/bchat/devices/status
 */
export async function getDeviceStatus(
    query?: BchatDeviceStatusQuery
): Promise<BchatSuccessResponse<BchatDeviceStatusData>> {
    try {
        const res = await axios.get<BchatSuccessResponse<BchatDeviceStatusData>>(
            '/api/bchat/devices/status',
            { params: query }
        )
        return res.data
    } catch (err) {
        throw parseBchatApiError(err)
    }
}

/**
 * Endpoint: POST /api/bchat/devices/{deviceUuid}/revoke
 * Mencabut status aktif satu perangkat spesifik milik pengguna dengan verifikasi kata sandi akun (Tahap 1B).
 */
export async function revokeDevice(
    deviceUuid: string,
    options?: { reason?: string; password?: string; stepUpToken?: string } | string
): Promise<BchatSuccessResponse<BchatDeviceRevokeResponseData>> {
    try {
        const payload = typeof options === 'string'
            ? { reason: options }
            : {
                reason: options?.reason,
                password: options?.password,
                step_up_token: options?.stepUpToken,
            }
        const res = await axios.post<BchatSuccessResponse<BchatDeviceRevokeResponseData>>(
            `/api/bchat/devices/${encodeURIComponent(deviceUuid)}/revoke`,
            payload
        )
        return res.data
    } catch (err) {
        throw parseBchatApiError(err)
    }
}

/**
 * 4. Upload a batch of MLS KeyPackages for the active device.
 * Endpoint: POST /api/bchat/key-packages
 */
export async function uploadKeyPackages(
    payload: BchatKeyPackageUploadRequest
): Promise<BchatSuccessResponse<BchatKeyPackageUploadResponseData>> {
    try {
        const res = await axios.post<
            BchatSuccessResponse<BchatKeyPackageUploadResponseData>
        >(
            '/api/bchat/key-packages',
            payload
        )
        return res.data
    } catch (err) {
        throw parseBchatApiError(err)
    }
}

const SHA256_LOWERCASE_HEX_REGEX = /^[0-9a-f]{64}$/
const MAX_KEY_PACKAGE_STATUS_HASHES = 25

/**
 * 4b. Read-only KeyPackage availability & hash reconciliation status for an authenticated device.
 * Endpoint: GET /api/bchat/key-packages/status
 */
export async function getKeyPackageStatus(
    query: BchatKeyPackageStatusQuery
): Promise<BchatSuccessResponse<BchatKeyPackageStatusData>> {
    let cleanDeviceUuid: string
    try {
        cleanDeviceUuid = normalizeCanonicalUuid(query?.device_uuid, 'device_uuid')
    } catch (validationErr) {
        throw new BchatApiError(
            validationErr instanceof Error ? validationErr.message : 'Format device_uuid tidak valid.',
            422,
            'INVALID_DEVICE_UUID'
        )
    }

    let cleanHashes: string[] = []
    if (query?.hashes !== undefined) {
        if (!Array.isArray(query.hashes)) {
            throw new BchatApiError(
                'Parameter hashes harus berupa array string SHA-256 hex.',
                422,
                'INVALID_HASH_FORMAT'
            )
        }

        if (query.hashes.length > MAX_KEY_PACKAGE_STATUS_HASHES) {
            throw new BchatApiError(
                `Maksimal hanya dapat memeriksa ${MAX_KEY_PACKAGE_STATUS_HASHES} hash KeyPackage per permintaan.`,
                422,
                'HASH_COUNT_EXCEEDED'
            )
        }

        for (let i = 0; i < query.hashes.length; i++) {
            const hash = query.hashes[i]
            if (typeof hash !== 'string' || !SHA256_LOWERCASE_HEX_REGEX.test(hash)) {
                throw new BchatApiError(
                    `Hash pada indeks ${i} harus berupa 64 karakter lowercase hexadecimal.`,
                    422,
                    'INVALID_HASH_FORMAT'
                )
            }
        }

        cleanHashes = Array.from(new Set(query.hashes))
    }

    const headers = buildDeviceHeaders(cleanDeviceUuid)
    const params: { device_uuid: string; hashes?: string[] } =
        cleanHashes.length > 0
            ? { device_uuid: cleanDeviceUuid, hashes: cleanHashes }
            : { device_uuid: cleanDeviceUuid }

    try {
        const res = await axios.get<BchatSuccessResponse<BchatKeyPackageStatusData>>(
            '/api/bchat/key-packages/status',
            {
                params,
                ...(headers ? { headers } : {}),
            }
        )
        return res.data
    } catch (err) {
        throw parseBchatApiError(err)
    }
}

/**
 * 5. Discover authorized pairwise chat rooms.
 * Endpoint: GET /api/bchat/rooms
 */
export async function fetchRooms(deviceUuid?: string): Promise<
    BchatSuccessResponse<BchatRoomSummary[]>
> {
    try {
        const headers = buildDeviceHeaders(deviceUuid)
        const res = await axios.get<BchatSuccessResponse<BchatRoomSummary[]>>(
            '/api/bchat/rooms',
            headers ? { headers } : undefined
        )
        return res.data
    } catch (err) {
        throw parseBchatApiError(err)
    }
}

/**
 * 6. Get room detail metadata and handshake context.
 * Endpoint: GET /api/bchat/rooms/{roomUuid}
 */
export async function fetchRoomDetail(
    roomUuid: string,
    deviceUuid?: string
): Promise<BchatSuccessResponse<BchatRoomDetail>> {
    try {
        const headers = buildDeviceHeaders(deviceUuid)
        const res = await axios.get<BchatSuccessResponse<BchatRoomDetail>>(
            `/api/bchat/rooms/${encodeURIComponent(roomUuid)}`,
            headers ? { headers } : undefined
        )
        return res.data
    } catch (err) {
        throw parseBchatApiError(err)
    }
}

/**
 * 7. Fetch partner's oldest unconsumed KeyPackage.
 * Endpoint: GET /api/bchat/rooms/{roomUuid}/partner-key-package
 */
export async function fetchPartnerKeyPackage(
    roomUuid: string,
    deviceUuid?: string
): Promise<BchatSuccessResponse<BchatPartnerKeyPackageResponseData>> {
    try {
        const headers = buildDeviceHeaders(deviceUuid)
        const res = await axios.get<
            BchatSuccessResponse<BchatPartnerKeyPackageResponseData>
        >(
            `/api/bchat/rooms/${encodeURIComponent(roomUuid)}/partner-key-package`,
            headers ? { headers } : undefined
        )
        return res.data
    } catch (err) {
        throw parseBchatApiError(err)
    }
}

/**
 * 8. Publish MLS Welcome message (initiator).
 * Endpoint: POST /api/bchat/rooms/{roomUuid}/welcome
 */
export async function publishWelcome(
    roomUuid: string,
    payload: BchatWelcomePublishRequest,
    deviceUuid?: string
): Promise<BchatSuccessResponse<BchatWelcomePublishResponseData>> {
    try {
        const headers = buildDeviceHeaders(deviceUuid)
        const res = await axios.post<
            BchatSuccessResponse<BchatWelcomePublishResponseData>
        >(
            `/api/bchat/rooms/${encodeURIComponent(roomUuid)}/welcome`,
            payload,
            headers ? { headers } : undefined
        )
        return res.data
    } catch (err) {
        throw parseBchatApiError(err)
    }
}

/**
 * 9. Fetch active Welcome challenge or rotate in-place if expired.
 * Endpoint: POST /api/bchat/rooms/{roomUuid}/welcome-challenge
 */
export async function fetchOrRotateWelcomeChallenge(
    roomUuid: string,
    deviceUuid?: string
): Promise<BchatSuccessResponse<BchatWelcomeChallengeResponseData>> {
    try {
        const headers = buildDeviceHeaders(deviceUuid)
        const res = await axios.post<
            BchatSuccessResponse<BchatWelcomeChallengeResponseData>
        >(
            `/api/bchat/rooms/${encodeURIComponent(roomUuid)}/welcome-challenge`,
            {},
            headers ? { headers } : undefined
        )
        return res.data
    } catch (err) {
        throw parseBchatApiError(err)
    }
}

/**
 * 10. Submit Canonical Welcome ACK signature for room activation.
 * Endpoint: POST /api/bchat/rooms/{roomUuid}/welcome-ack
 */
export async function submitWelcomeAck(
    roomUuid: string,
    payload: BchatWelcomeAckRequest,
    deviceUuid?: string
): Promise<BchatSuccessResponse<BchatWelcomeAckResponseData>> {
    try {
        const headers = buildDeviceHeaders(deviceUuid)
        const res = await axios.post<
            BchatSuccessResponse<BchatWelcomeAckResponseData>
        >(
            `/api/bchat/rooms/${encodeURIComponent(roomUuid)}/welcome-ack`,
            payload,
            headers ? { headers } : undefined
        )
        return res.data
    } catch (err) {
        throw parseBchatApiError(err)
    }
}

/**
 * 10b. Create next E2EE room session generation (PENDING).
 * Endpoint: POST /api/bchat/rooms/{roomUuid}/sessions/next
 */
export async function createNextRoomSession(
    roomUuid: string,
    payload: BchatCreateNextSessionRequest = {},
    deviceUuid?: string
): Promise<BchatSuccessResponse<BchatRoomSessionData>> {
    try {
        const headers = buildDeviceHeaders(deviceUuid)
        const res = await axios.post<BchatSuccessResponse<BchatRoomSessionData>>(
            `/api/bchat/rooms/${encodeURIComponent(roomUuid)}/sessions/next`,
            payload,
            headers ? { headers } : undefined
        )
        return res.data
    } catch (err) {
        throw parseBchatApiError(err)
    }
}

/**
 * 10c. Fetch currently PENDING session generation for a room.
 * Endpoint: GET /api/bchat/rooms/{roomUuid}/sessions/pending
 */
export async function fetchPendingRoomSession(
    roomUuid: string,
    deviceUuid?: string
): Promise<BchatSuccessResponse<BchatRoomSessionData>> {
    try {
        const headers = buildDeviceHeaders(deviceUuid)
        const res = await axios.get<BchatSuccessResponse<BchatRoomSessionData>>(
            `/api/bchat/rooms/${encodeURIComponent(roomUuid)}/sessions/pending`,
            headers ? { headers } : undefined
        )
        return res.data
    } catch (err) {
        throw parseBchatApiError(err)
    }
}

/**
 * 10d. Publish MLS Welcome message for a PENDING session generation.
 * Endpoint: POST /api/bchat/rooms/{roomUuid}/sessions/{sessionUuid}/welcome
 */
export async function publishSessionWelcome(
    roomUuid: string,
    sessionUuid: string,
    payload: BchatSessionWelcomePublishRequest,
    deviceUuid?: string
): Promise<BchatSuccessResponse<BchatSessionWelcomePublishResponseData>> {
    try {
        const headers = buildDeviceHeaders(deviceUuid)
        const res = await axios.post<
            BchatSuccessResponse<BchatSessionWelcomePublishResponseData>
        >(
            `/api/bchat/rooms/${encodeURIComponent(roomUuid)}/sessions/${encodeURIComponent(sessionUuid)}/welcome`,
            payload,
            headers ? { headers } : undefined
        )
        return res.data
    } catch (err) {
        throw parseBchatApiError(err)
    }
}

/**
 * 10e. Fetch active Welcome challenge (rotating in-place if expired) for a PENDING session.
 * Endpoint: GET /api/bchat/rooms/{roomUuid}/sessions/{sessionUuid}/welcome-challenge
 */
export async function fetchSessionWelcomeChallenge(
    roomUuid: string,
    sessionUuid: string,
    deviceUuid?: string
): Promise<BchatSuccessResponse<BchatSessionWelcomeChallengeResponseData>> {
    try {
        const headers = buildDeviceHeaders(deviceUuid)
        const res = await axios.get<
            BchatSuccessResponse<BchatSessionWelcomeChallengeResponseData>
        >(
            `/api/bchat/rooms/${encodeURIComponent(roomUuid)}/sessions/${encodeURIComponent(sessionUuid)}/welcome-challenge`,
            headers ? { headers } : undefined
        )
        return res.data
    } catch (err) {
        throw parseBchatApiError(err)
    }
}

/**
 * 10f. Submit Canonical Welcome ACK signature to activate a PENDING session generation.
 * Endpoint: POST /api/bchat/rooms/{roomUuid}/sessions/{sessionUuid}/ack
 */
export async function submitSessionWelcomeAck(
    roomUuid: string,
    sessionUuid: string,
    payload: BchatSessionWelcomeAckRequest,
    deviceUuid?: string
): Promise<BchatSuccessResponse<BchatRoomSessionData>> {
    try {
        const headers = buildDeviceHeaders(deviceUuid)
        const res = await axios.post<BchatSuccessResponse<BchatRoomSessionData>>(
            `/api/bchat/rooms/${encodeURIComponent(roomUuid)}/sessions/${encodeURIComponent(sessionUuid)}/ack`,
            payload,
            headers ? { headers } : undefined
        )
        return res.data
    } catch (err) {
        throw parseBchatApiError(err)
    }
}

/**
 * 11. Send E2EE Application Message (Ciphertext)
 * Endpoint: POST /api/bchat/rooms/{roomUuid}/messages
 */
export async function sendMessage(
    roomUuid: string,
    payload: BchatSendMessageRequest,
    deviceUuid?: string
): Promise<BchatSuccessResponse<BchatMessageData>> {
    try {
        const headers = buildDeviceHeaders(deviceUuid)
        const res = await axios.post<BchatSuccessResponse<BchatMessageData>>(
            `/api/bchat/rooms/${encodeURIComponent(roomUuid)}/messages`,
            payload,
            headers ? { headers } : undefined
        )
        return res.data
    } catch (err) {
        throw parseBchatApiError(err)
    }
}

/**
 * 12. Fetch E2EE Application Messages (Ciphertext) with cursor pagination
 * Endpoint: GET /api/bchat/rooms/{roomUuid}/messages
 */
export async function fetchMessages(
    roomUuid: string,
    query?: BchatFetchMessagesQuery,
    deviceUuid?: string
): Promise<BchatSuccessResponse<BchatMessageData[]>> {
    try {
        const headers = buildDeviceHeaders(deviceUuid)
        const res = await axios.get<BchatSuccessResponse<BchatMessageData[]>>(
            `/api/bchat/rooms/${encodeURIComponent(roomUuid)}/messages`,
            {
                params: query,
                ...(headers ? { headers } : {}),
            }
        )
        return res.data
    } catch (err) {
        throw parseBchatApiError(err)
    }
}

// -----------------------------------------------------------------------------
// 15. COMMIT RELAY API (MULTI-DEVICE OPSI B)
// -----------------------------------------------------------------------------

export async function fetchDeviceKeyPackage(
    roomUuid: string,
    targetDeviceUuid: string,
    callerDeviceUuid?: string
): Promise<BchatSuccessResponse<BchatDeviceKeyPackageResponseData>> {
    const cleanRoomUuid = normalizeCanonicalUuid(roomUuid, 'roomUuid')
    const cleanTargetDeviceUuid = normalizeCanonicalUuid(targetDeviceUuid, 'targetDeviceUuid')
    const headers = buildDeviceHeaders(callerDeviceUuid)
    try {
        const res = await axios.get<BchatSuccessResponse<BchatDeviceKeyPackageResponseData>>(
            `/api/bchat/rooms/${cleanRoomUuid}/devices/${cleanTargetDeviceUuid}/key-package`,
            headers ? { headers } : undefined
        )
        return res.data
    } catch (err) {
        throw parseBchatApiError(err)
    }
}

export async function publishCommitRelay(
    roomUuid: string,
    payload: BchatPublishCommitRequest
): Promise<BchatSuccessResponse<BchatPublishCommitResponseData>> {
    const cleanRoomUuid = normalizeCanonicalUuid(roomUuid, 'roomUuid')
    try {
        const res = await axios.post<BchatSuccessResponse<BchatPublishCommitResponseData>>(
            `/api/bchat/rooms/${cleanRoomUuid}/commits`,
            payload,
            { headers: buildDeviceHeaders(payload.device_uuid) }
        )
        return res.data
    } catch (err) {
        throw parseBchatApiError(err)
    }
}

export async function fetchPendingCommits(
    roomUuid: string,
    deviceUuid: string,
    sinceEpoch?: number,
    includeActiveWelcome?: boolean
): Promise<BchatSuccessResponse<BchatCommitItem[]>> {
    const cleanRoomUuid = normalizeCanonicalUuid(roomUuid, 'roomUuid')
    const params = new URLSearchParams()
    params.set('device_uuid', deviceUuid)
    if (typeof sinceEpoch === 'number') {
        params.set('since_epoch', sinceEpoch.toString())
    }
    if (includeActiveWelcome) {
        params.set('include_active_welcome', 'true')
    }
    try {
        const res = await axios.get<BchatSuccessResponse<BchatCommitItem[]>>(
            `/api/bchat/rooms/${cleanRoomUuid}/commits?${params.toString()}`,
            { headers: buildDeviceHeaders(deviceUuid) }
        )
        return res.data
    } catch (err) {
        throw parseBchatApiError(err)
    }
}

export async function submitCommitAck(
    roomUuid: string,
    commitUuid: string,
    payload: BchatCommitAckRequest
): Promise<BchatSuccessResponse<BchatCommitAckResponseData>> {
    const cleanRoomUuid = normalizeCanonicalUuid(roomUuid, 'roomUuid')
    const cleanCommitUuid = normalizeCanonicalUuid(commitUuid, 'commitUuid')
    try {
        const res = await axios.post<BchatSuccessResponse<BchatCommitAckResponseData>>(
            `/api/bchat/rooms/${cleanRoomUuid}/commits/${cleanCommitUuid}/ack`,
            payload,
            { headers: buildDeviceHeaders(payload.device_uuid) }
        )
        return res.data
    } catch (err) {
        throw parseBchatApiError(err)
    }
}

export async function submitCommitWelcomeAck(
    roomUuid: string,
    commitUuid: string,
    payload: BchatCommitAckRequest
): Promise<BchatSuccessResponse<BchatCommitAckResponseData>> {
    const cleanRoomUuid = normalizeCanonicalUuid(roomUuid, 'roomUuid')
    const cleanCommitUuid = normalizeCanonicalUuid(commitUuid, 'commitUuid')
    try {
        const res = await axios.post<BchatSuccessResponse<BchatCommitAckResponseData>>(
            `/api/bchat/rooms/${cleanRoomUuid}/commits/${cleanCommitUuid}/welcome-ack`,
            payload,
            { headers: buildDeviceHeaders(payload.device_uuid) }
        )
        return res.data
    } catch (err) {
        throw parseBchatApiError(err)
    }
}

export async function markEvictionFallback(
    roomUuid: string,
    evictionUuid: string,
    payload: BchatMarkEvictionFallbackRequest
): Promise<BchatSuccessResponse<BchatMarkEvictionFallbackResponseData>> {
    const cleanRoomUuid = normalizeCanonicalUuid(roomUuid, 'roomUuid')
    const cleanEvictionUuid = normalizeCanonicalUuid(evictionUuid, 'evictionUuid')
    try {
        const res = await axios.post<BchatSuccessResponse<BchatMarkEvictionFallbackResponseData>>(
            `/api/bchat/rooms/${cleanRoomUuid}/evictions/${cleanEvictionUuid}/fallback-session`,
            payload,
            { headers: buildDeviceHeaders(payload.device_uuid) }
        )
        return res.data
    } catch (err) {
        throw parseBchatApiError(err)
    }
}

export async function abortPendingCommitRelay(
    roomUuid: string,
    commitUuid: string,
    payload: BchatAbortCommitRequest
): Promise<BchatSuccessResponse<BchatAbortCommitResponseData>> {
    const cleanRoomUuid = normalizeCanonicalUuid(roomUuid, 'roomUuid')
    const cleanCommitUuid = normalizeCanonicalUuid(commitUuid, 'commitUuid')
    try {
        const res = await axios.post<BchatSuccessResponse<BchatAbortCommitResponseData>>(
            `/api/bchat/rooms/${cleanRoomUuid}/commits/${cleanCommitUuid}/abort`,
            payload,
            { headers: buildDeviceHeaders(payload.device_uuid) }
        )
        return res.data
    } catch (err) {
        throw parseBchatApiError(err)
    }
}

export async function reopenArchivedRoom(
    roomUuid: string,
    deviceUuid: string
): Promise<BchatSuccessResponse<BchatRoomReopenResponseData>> {
    const cleanRoomUuid = normalizeCanonicalUuid(roomUuid, 'roomUuid')
    const headers = buildDeviceHeaders(deviceUuid)
    try {
        const res = await axios.post<BchatSuccessResponse<BchatRoomReopenResponseData>>(
            `/api/bchat/rooms/${cleanRoomUuid}/reopen`,
            {},
            headers ? { headers } : undefined
        )
        return res.data
    } catch (err) {
        throw parseBchatApiError(err)
    }
}

export async function submitMessageReceipts(
    roomUuid: string,
    payload: BchatSubmitReceiptsRequest,
    deviceUuid: string
): Promise<BchatSuccessResponse<BchatSubmitReceiptsResponseData>> {
    const cleanRoomUuid = normalizeCanonicalUuid(roomUuid, 'roomUuid')
    const headers = buildDeviceHeaders(deviceUuid)
    try {
        const res = await axios.post<BchatSuccessResponse<BchatSubmitReceiptsResponseData>>(
            `/api/bchat/rooms/${cleanRoomUuid}/receipts`,
            payload,
            headers ? { headers } : undefined
        )
        return res.data
    } catch (err) {
        throw parseBchatApiError(err)
    }
}

export async function fetchUploadSessionStatus(
    roomUuid: string,
    sessionUuid: string,
    deviceUuid: string
): Promise<BchatSuccessResponse<BchatUploadSessionStatusData>> {
    const cleanRoomUuid = normalizeCanonicalUuid(roomUuid, 'roomUuid')
    const cleanSessionUuid = normalizeCanonicalUuid(sessionUuid, 'sessionUuid')
    const headers = buildDeviceHeaders(deviceUuid)
    try {
        const res = await axios.get<BchatSuccessResponse<BchatUploadSessionStatusData>>(
            `/api/bchat/rooms/${cleanRoomUuid}/attachments/upload-session/${cleanSessionUuid}`,
            headers ? { headers } : undefined
        )
        return res.data
    } catch (err) {
        throw parseBchatApiError(err)
    }
}

export async function updateRoomMutePreference(
    roomUuid: string,
    duration: 'off' | '1h' | '8h' | '1w' | 'forever'
): Promise<BchatSuccessResponse<{ room_uuid: string; duration: string; is_permanent: boolean; muted_until: string | null }>> {
    const cleanRoomUuid = normalizeCanonicalUuid(roomUuid, 'roomUuid')
    try {
        const res = await axios.post(
            `/api/bchat/rooms/${cleanRoomUuid}/mute`,
            { duration }
        )
        return res.data
    } catch (err) {
        throw parseBchatApiError(err)
    }
}

export async function recordRoomExportLog(
    roomUuid: string,
    messageCount: number,
    deviceUuid: string
): Promise<BchatSuccessResponse<{ room_uuid: string; message_count: number; exported_at: string }>> {
    const cleanRoomUuid = normalizeCanonicalUuid(roomUuid, 'roomUuid')
    const headers = buildDeviceHeaders(deviceUuid)
    try {
        const res = await axios.post(
            `/api/bchat/rooms/${cleanRoomUuid}/export-logs`,
            { message_count: messageCount },
            headers ? { headers } : undefined
        )
        return res.data
    } catch (err) {
        throw parseBchatApiError(err)
    }
}

export async function fetchSecurityLogs(limit = 50): Promise<BchatSuccessResponse<BchatSecurityLogItem[]>> {
    try {
        const res = await axios.get<BchatSuccessResponse<BchatSecurityLogItem[]>>(
            '/api/bchat/security-logs',
            { params: { limit } }
        )
        return res.data
    } catch (err) {
        throw parseBchatApiError(err)
    }
}

export async function fetchBchatServiceStatus(): Promise<BchatSuccessResponse<BchatServiceStatusData>> {
    try {
        const res = await axios.get<BchatSuccessResponse<BchatServiceStatusData>>('/api/bchat/service-status')
        return res.data
    } catch (err) {
        throw parseBchatApiError(err)
    }
}

// -----------------------------------------------------------------------------
// UNIFIED CLIENT EXPORT
// -----------------------------------------------------------------------------

export const bchatApiClient = {
    stepUpDevice,
    issueRegistrationNonce,
    registerDevice,
    getDeviceStatus,
    revokeDevice,
    uploadKeyPackages,
    getKeyPackageStatus,
    fetchRooms,
    fetchRoomDetail,
    reopenArchivedRoom,
    fetchPartnerKeyPackage,
    fetchDeviceKeyPackage,
    publishWelcome,
    fetchOrRotateWelcomeChallenge,
    submitWelcomeAck,
    createNextRoomSession,
    fetchPendingRoomSession,
    publishSessionWelcome,
    fetchSessionWelcomeChallenge,
    submitSessionWelcomeAck,
    sendMessage,
    fetchMessages,
    submitMessageReceipts,
    fetchUploadSessionStatus,
    updateRoomMutePreference,
    recordRoomExportLog,
    fetchSecurityLogs,
    fetchBchatServiceStatus,
    publishCommitRelay,
    fetchPendingCommits,
    submitCommitAck,
    submitCommitWelcomeAck,
    markEvictionFallback,
    abortPendingCommitRelay,
}

export default bchatApiClient


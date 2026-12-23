/**
 * B-CHAT E2EE Protocol Layer — API Type Definitions (I-01)
 *
 * Strict TypeScript types for client-to-backend communication:
 * - Device Registration & Step-up Authentication Plane
 * - KeyPackage Deposit & Fetch Plane
 * - Room Discovery & Handshake State Plane
 * - Welcome Publication & Canonical Welcome ACK Handshake Plane
 *
 * Zero usage of `any`. Strictly aligned with Laravel 11 backend schemas.
 */

// -----------------------------------------------------------------------------
// 1. GENERIC API RESPONSE CONTRACTS
// -----------------------------------------------------------------------------

export interface BchatSuccessResponse<T> {
    status: 'success'
    message: string
    data: T
}

export interface BchatErrorResponse {
    status: 'error'
    message: string
    error_code?: string
    errors?: Record<string, string[]>
}

export type BchatApiResponse<T> = BchatSuccessResponse<T> | BchatErrorResponse

// -----------------------------------------------------------------------------
// 2. DEVICE STEP-UP AUTHENTICATION (POST /api/bchat/devices/step-up)
// -----------------------------------------------------------------------------

export interface BchatStepUpRequest {
    password: string
    device_uuid: string
}

export interface BchatStepUpResponseData {
    user_id: string
    step_up_token: string
    device_uuid: string
    action_scope: string
    expires_at: string
}

// -----------------------------------------------------------------------------
// 3. REGISTRATION NONCE ISSUANCE (POST /api/bchat/devices/registration-nonce)
// -----------------------------------------------------------------------------

export interface BchatRegistrationNonceRequest {
    step_up_token: string
    device_uuid: string
    public_key: string // 64-character lowercase hex (32-byte Ed25519)
}

export interface BchatRegistrationNonceResponseData {
    nonce_uuid: string
    registration_nonce: string // 64-character hex CSPRNG nonce
    device_uuid: string
    public_key_fingerprint: string // 64-character hex SHA-256 fingerprint
    issued_at: string
    expires_at: string
}

// -----------------------------------------------------------------------------
// 4. DEVICE REGISTRATION WITH POP (POST /api/bchat/devices/register)
// -----------------------------------------------------------------------------

export interface BchatDeviceRegisterRequest {
    nonce_uuid: string
    pop_payload: string // 242-character hex (121 bytes canonical PoP payload)
    pop_signature: string // 128-character hex (64 bytes detached Ed25519 signature)
    device_name?: string | null
}

export interface BchatDeviceRegisterResponseData {
    device_uuid: string
    device_name: string
    key_version: number
    status: string // e.g. 'ACTIVE'
    is_trusted?: boolean
    trusted_at?: string | null
    public_key: string // 64-character hex
    registered_at: string
    is_replacement: boolean
}

// -----------------------------------------------------------------------------
// 5. KEYPACKAGE DEPOSIT (POST /api/bchat/key-packages)
// -----------------------------------------------------------------------------

export interface BchatKeyPackageUploadItem {
    key_package_hash: string // 64-character lowercase hex (SHA-256)
    key_package_data: string // Canonical Base64-encoded binary KeyPackage (RFC 4648)
}

export interface BchatKeyPackageUploadRequest {
    device_uuid: string
    packages: BchatKeyPackageUploadItem[]
}

export interface BchatKeyPackageUploadResponseData {
    uploaded_count: number
    device_uuid: string
    active_pool_count: number
    remaining_active_packages: number
}

export interface BchatKeyPackageStatusQuery {
    device_uuid: string
    hashes?: string[]
}

export interface BchatKeyPackageMatchedHashItem {
    key_package_hash: string
    is_consumed: boolean
    created_at: string | null
}

export interface BchatKeyPackageStatusData {
    device_uuid: string
    device_status: string
    is_trusted: boolean
    total_count: number
    active_count: number
    consumed_count: number
    matched_hashes: BchatKeyPackageMatchedHashItem[]
}

// -----------------------------------------------------------------------------
// 6. ROOM DISCOVERY & SUMMARY (GET /api/bchat/rooms)
// -----------------------------------------------------------------------------

export type BchatRoomStatus =
    | 'PENDING_OFFICIAL_SK'
    | 'PENDING_WELCOME_ACK'
    | 'ACTIVE'
    | 'SUSPENDED'
    | 'TERMINATED'
    | 'ARCHIVED_READONLY'

export type BchatActionType =
    | 'NONE'
    | 'PUBLISH_WELCOME'
    | 'AWAIT_PARTNER_WELCOME'
    | 'FETCH_CHALLENGE_AND_ACK'
    | 'AWAIT_PARTNER_ACK'

export interface BchatActionHint {
    action_required: boolean
    action_type: BchatActionType
}

export interface BchatPartnerSummary {
    user_id?: number | null
    mahasiswa_id?: number | null
    nim?: string | null
    prodi?: string | null
    name: string
    role: string | null
    has_active_device: boolean
}

export interface BchatAssignmentSummary {
    penugasan_pembimbing_id?: number | null
    status_penugasan: string | null
    judul_skripsi: string
}

export interface BchatRoomSummary {
    room_uuid: string
    status: BchatRoomStatus | string
    tahap: string
    pembimbing_ke: number
    current_epoch: string // Formatted as decimal string from backend
    current_sequence?: number
    my_role: string | null
    is_active: boolean
    is_initiator: boolean
    partner: BchatPartnerSummary
    assignment: BchatAssignmentSummary
    action_hint: BchatActionHint
    unread_count?: number
    mute?: {
        is_permanent: boolean
        muted_until: string | null
    } | null
    last_message_at?: string | null
    created_at?: string | null
    updated_at?: string | null
}

// -----------------------------------------------------------------------------
// 7. ROOM DETAIL (GET /api/bchat/rooms/{roomUuid})
// -----------------------------------------------------------------------------

export interface BchatMyMembership {
    role: string | null
    is_initiator: boolean
    is_active: boolean
    joined_at_epoch: number
}

export interface BchatPartnerDetail {
    name: string
    role: string | null
    has_active_device: boolean
    has_key_package?: boolean
    is_active: boolean
}

export interface BchatAssignmentDetail {
    status_penugasan: string | null
    judul_skripsi: string
    tanggal_mulai?: string | null
}

export interface BchatHandshakeContext {
    has_active_challenge: boolean
    welcome_operation_uuid: string | null
    epoch: string | null
    expires_at?: string | null
    action_required: boolean
    action_type: BchatActionType
}

export interface BchatRoomCapabilities {
    can_send_messages: boolean
    can_read_messages: boolean
    can_handshake: boolean
    can_reopen?: boolean
}

export type BchatPendingSessionActionType =
    | 'NONE'
    | 'PUBLISH_SESSION_WELCOME'
    | 'AWAIT_PARTNER_SESSION_WELCOME'
    | 'FETCH_SESSION_CHALLENGE_AND_ACK'
    | 'AWAIT_PARTNER_SESSION_ACK'

export interface BchatRoomActiveSessionInfo {
    session_uuid: string
    generation_number: number
    status: string
    start_sequence: number
    current_sequence: number
}

export interface BchatRoomPendingSessionInfo {
    session_uuid: string
    generation_number: number
    status: string
    start_sequence: number
    current_sequence: number
    created_by_user_id: number | null
    has_active_challenge: boolean
    welcome_operation_uuid: string | null
    recipient_device_uuid: string | null
    expires_at: string | null
    action_required: boolean
    action_type: BchatPendingSessionActionType
}

export type BchatDeviceEvictionMode =
    | 'PENDING_REMOVE_COMMIT'
    | 'COMMIT_PENDING_ACKS'
    | 'FALLBACK_SESSION_REQUIRED'
    | 'REQUIRES_DEVICE_ONBOARDING'
    | 'EVICTED_BY_REMOVE_COMMIT'
    | 'SUPERSEDED_BY_NEW_SESSION'

export interface BchatPendingEvictionItem {
    eviction_uuid: string
    target_device_uuid: string | null
    target_user_id: number
    resolution_mode: BchatDeviceEvictionMode | string
    fallback_reason: string | null
    removed_leaf_index: number | null
    created_at: string | null
}

export interface BchatEvictionGate {
    has_blocking_eviction: boolean
    blocking_mode: BchatDeviceEvictionMode | string | null
    fallback_required: boolean
    requires_device_onboarding: boolean
}

export interface BchatRoomDetail {
    room_uuid: string
    status: BchatRoomStatus | string
    tahap: string
    pembimbing_ke: number
    current_epoch: string
    group_id_hash: string | null
    my_membership: BchatMyMembership
    partner: BchatPartnerDetail
    assignment: BchatAssignmentDetail
    action_hint: BchatActionHint
    handshake_context: BchatHandshakeContext
    capabilities: BchatRoomCapabilities
    active_session?: BchatRoomActiveSessionInfo | null
    pending_session?: BchatRoomPendingSessionInfo | null
    pending_evictions?: BchatPendingEvictionItem[]
    eviction_gate?: BchatEvictionGate
    created_at?: string | null
    updated_at?: string | null
}

// -----------------------------------------------------------------------------
// 7b. MULTI-GENERATION ROOM SESSION API CONTRACTS (/sessions/*)
// -----------------------------------------------------------------------------

export interface BchatRoomSessionData {
    session_uuid: string
    room_uuid: string
    generation_number: number
    status: 'PENDING' | 'ACTIVE' | 'ARCHIVED' | 'FAILED' | string
    group_id_hash: string | null
    start_epoch: number
    end_epoch: number | null
    start_sequence: number
    end_sequence: number | null
    current_sequence: number
    created_by_user_id: number | null
    activated_at: string | null
    archived_at: string | null
    failed_at: string | null
    failure_reason: string | null
    created_at: string | null
    updated_at: string | null
}

export interface BchatCreateNextSessionRequest {
    group_id_hash?: string | null
}

export interface BchatSessionWelcomePublishRequest {
    recipient_device_uuid: string
    key_package_hash: string
    group_id_hash?: string | null
    welcome_message: string
}

export interface BchatSessionWelcomePublishResponseData {
    session_uuid: string
    welcome_operation_uuid: string
    challenge_uuid: string
    expires_at: string | null
}

export interface BchatSessionWelcomeChallengeResponseData {
    welcome_operation_uuid: string
    session_uuid: string
    room_uuid: string
    recipient_device_uuid?: string | null
    welcome_message: string
    group_id_hash: string
    epoch: string
    challenge_uuid: string
    challenge_nonce: string
    challenge_generation: number
    expires_at: string | null
    ttl_remaining_seconds: number
}

export interface BchatSessionWelcomeAckRequest {
    challenge_uuid: string
    signature: string
}

// -----------------------------------------------------------------------------
// 8. PARTNER KEYPACKAGE FETCH (GET /api/bchat/rooms/{roomUuid}/partner-key-package)
// -----------------------------------------------------------------------------

export interface BchatPartnerKeyPackageResponseData {
    recipient_user_id: string
    recipient_device_uuid: string
    key_package_hash: string // 64-character lowercase hex
    key_package_data: string // Canonical Base64-encoded binary KeyPackage
}

// -----------------------------------------------------------------------------
// 9. WELCOME PUBLICATION (POST /api/bchat/rooms/{roomUuid}/welcome)
// -----------------------------------------------------------------------------

export interface BchatWelcomePublishRequest {
    recipient_device_uuid: string
    key_package_hash: string // 64-character hex
    group_id_hash: string // 64-character hex
    epoch: 1 | '1' // First welcome is strictly epoch 1
    welcome_message: string // Canonical Base64-encoded encrypted MLS Welcome message
}

export interface BchatWelcomePublishResponseData {
    status: string // 'success'
    welcome_operation_uuid: string
    room_uuid: string
    recipient_user_id: string
    recipient_device_uuid: string
    epoch: string // '1'
    challenge_generation: number
    created_at: string
}

// -----------------------------------------------------------------------------
// 10. WELCOME CHALLENGE (POST /api/bchat/rooms/{roomUuid}/welcome-challenge)
// -----------------------------------------------------------------------------

export interface BchatWelcomeChallengeResponseData {
    status: string // 'success'
    welcome_operation_uuid: string
    room_uuid: string
    welcome_message: string // Canonical Base64-encoded encrypted MLS Welcome message
    group_id_hash: string
    epoch: string
    challenge_uuid: string
    challenge_nonce: string // 64-character hex
    challenge_generation: number
    expires_at: string
    ttl_remaining_seconds: number
}

// -----------------------------------------------------------------------------
// 11. WELCOME ACK (POST /api/bchat/rooms/{roomUuid}/welcome-ack)
// -----------------------------------------------------------------------------

export interface BchatWelcomeAckRequest {
    challenge_uuid: string
    signature: string // 88-character canonical Base64 detached Ed25519 signature
}

export interface BchatWelcomeAckResponseData {
    status: string // 'success'
    room_status: string // 'ACTIVE'
    current_epoch: string // '1'
    activated_at: string
    room_uuid: string
    welcome_operation_uuid: string
    challenge_uuid: string
    ack_payload_hash: string
}

// -----------------------------------------------------------------------------
// 12. APPLICATION MESSAGE TRANSPORT (POST & GET /api/bchat/rooms/{roomUuid}/messages)
// -----------------------------------------------------------------------------

export interface BchatSendMessageRequest {
    message_uuid: string // UUID v4 format
    epoch: number // Integer >= 1
    generation: number // Integer >= 0
    content_type: number // 1: TEXT, 2: ATTACHMENT_MANIFEST, 3: CONTROL_RECEIPT
    ciphertext_payload: string // Canonical Base64 encoded binary MLS ciphertext
    payload_hash_sha256: string // 64-character lowercase hex SHA-256 of raw ciphertext
    client_sent_at: string // ISO-8601 date string
    attachment_uuids?: string[] // Wajib minimal 1 UUID v4 saat content_type === 2 (ATTACHMENT_MANIFEST)
    control_action?: 'EDIT' | 'DELETE'
    target_message_uuid?: string
    reply_to_message_uuid?: string
}

export interface BchatMessageData {
    server_sequence: number
    message_uuid: string
    sender_id: number
    epoch: number
    generation: number
    content_type: number
    ciphertext_payload: string
    payload_hash_sha256: string
    session_uuid?: string | null
    session_generation?: number | null
    delivery_status?: 'SENT' | 'DELIVERED' | 'READ'
    reply_to_message_uuid?: string | null
    edited_at?: string | null
    deleted_at?: string | null
    client_sent_at: string | null
    created_at: string | null
}

export type BchatSendMessageResponse = BchatSuccessResponse<BchatMessageData>

export interface BchatFetchMessagesQuery {
    after_sequence?: number
    before_sequence?: number
    limit?: number
    session_uuid?: string
    generation_number?: number
}

export interface BchatSubmitReceiptsRequest {
    status: 'DELIVERED' | 'READ'
    up_to_sequence?: number
    message_uuids?: string[]
}

export interface BchatSubmitReceiptsResponseData {
    room_uuid: string
    status: 'DELIVERED' | 'READ'
    up_to_sequence: number
    recorded_rows: number
}

export interface BchatRoomReopenResponseData {
    room_uuid: string
    status: string
}

export interface BchatUploadSessionStatusData {
    session_uuid: string
    attachment_uuid: string | null
    room_uuid: string
    status: string
    total_chunks: number
    uploaded_chunk_indices: number[]
    is_expired: boolean
    expires_at: string | null
}

export interface BchatSecurityLogItem {
    source: string
    event_type: string
    device_uuid: string | null
    summary: string
    metadata: Record<string, string | number | boolean | null> | null
    occurred_at: string | null
}

export interface BchatServiceStatusData {
    service_status: 'NORMAL' | 'MAINTENANCE' | 'DEGRADED'
    database_ok: boolean
    checked_at: string
}

export type BchatFetchMessagesResponse = BchatSuccessResponse<BchatMessageData[]>

// -----------------------------------------------------------------------------
// 13. DEVICE STATUS (GET /api/bchat/devices/status) — Tahap A
// -----------------------------------------------------------------------------

export interface BchatDeviceStatusQuery {
    device_uuid?: string
}

export interface BchatActiveDeviceInfo {
    device_uuid: string
    device_name: string
    status: string        // 'ACTIVE' | 'REVOKED'
    is_trusted?: boolean
    trusted_at?: string | null
    key_version: number
    registered_at: string
    revoked_at?: string | null
    revocation_reason?: string | null
    public_key?: string
}

export interface BchatQueriedDeviceInfo {
    device_uuid: string
    is_active: boolean    // true jika UUID yang di-query sudah ACTIVE di backend
}

export interface BchatDeviceStatusData {
    has_active_device: boolean
    has_trusted_device?: boolean
    active_device: BchatActiveDeviceInfo | null
    active_devices?: BchatActiveDeviceInfo[]
    revoked_devices?: BchatActiveDeviceInfo[]
    queried_device: BchatQueriedDeviceInfo | null
}

// -----------------------------------------------------------------------------
// 14. DEVICE REGISTER WITH MULTI-DEVICE & REPLACEMENT PROTECTION
// -----------------------------------------------------------------------------

export interface BchatDeviceRegisterWithReplacementRequest extends BchatDeviceRegisterRequest {
    registration_mode?: 'ADD_DEVICE' | 'MANAGED_REPLACEMENT'
    confirm_replacement?: boolean
    expected_active_device_uuid?: string
}

export interface BchatDeviceEvictionSummary {
    eviction_uuid: string
    room_uuid: string
    session_uuid: string
    target_device_uuid: string
    resolution_mode: BchatDeviceEvictionMode | string
    fallback_reason: string | null
    recorded_at?: string
}

export interface BchatDeviceRevokeResponseData {
    device_uuid: string
    device_name: string
    status: string
    revocation_reason: string
    revoked_at: string
    evictions?: BchatDeviceEvictionSummary[]
}

// -----------------------------------------------------------------------------
// 15. TRUSTED DEVICE PAIRING (Tahap 2A)
// -----------------------------------------------------------------------------

export interface BchatPairingQrPayload {
    v: number
    type: string
    pairing_uuid: string
    pairing_code: string
    user_id: number
    target_uuid: string
    target_name: string
    fingerprint: string
    expires_at: string
}

export interface BchatPairingRequestData {
    pairing_uuid: string
    pairing_code: string
    target_device_uuid: string
    target_device_name: string
    target_public_key_fingerprint: string
    challenge_nonce: string
    expires_at: string
    expires_in_seconds: number
    qr_payload: BchatPairingQrPayload
}

export interface BchatPairingTargetDeviceSummary {
    device_uuid: string
    device_name: string
    public_key_fingerprint: string
    is_trusted: boolean
}

export interface BchatPairingApproverSummary {
    device_uuid: string
    device_name: string
}

export type BchatPairingStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'EXPIRED' | 'CANCELED'

export interface BchatPairingStatusData {
    pairing_uuid: string
    pairing_code: string
    status: BchatPairingStatus
    target_device: BchatPairingTargetDeviceSummary
    approver_device: BchatPairingApproverSummary | null
    approved_at?: string | null
    rejected_at?: string | null
    rejection_reason?: string | null
    expires_at: string
    is_expired: boolean
}

export interface BchatPairingLookupData {
    pairing_uuid: string
    pairing_code: string
    target_device_uuid: string
    target_device_name: string
    target_public_key_fingerprint: string
    challenge_nonce: string
    expires_at: string
}

export interface BchatPairingApprovalResultData {
    pairing_uuid: string
    status: 'APPROVED'
    target_device_uuid: string
    approver_device_uuid: string
    approved_at: string
}

// -----------------------------------------------------------------------------
// 15. COMMIT RELAY (MULTI-DEVICE OPSI B)
// -----------------------------------------------------------------------------

export interface BchatPublishCommitRequest {
    device_uuid: string
    commit_type?: 'ADD' | 'REMOVE'
    from_epoch: number
    to_epoch: number
    commit_wire_base64: string
    added_device_uuid?: string
    removed_device_uuid?: string
    removed_leaf_index?: number
    key_package_hash?: string
    welcome_wire_base64?: string
    commit_uuid?: string
    sender_ack_signature?: string
}

export interface BchatPublishCommitResponseData {
    commit_uuid: string
    room_uuid: string
    commit_type?: 'ADD' | 'REMOVE'
    from_epoch: string
    to_epoch: string
    commit_hash: string
    status: 'PENDING_ACKS' | 'ACTIVE' | 'ABORTED' | 'SUPERSEDED'
    added_device_uuid?: string | null
    removed_device_uuid?: string | null
    removed_leaf_index?: number | null
    welcome_operation_uuid?: string | null
    created_at?: string | null
}

export interface BchatCommitItem {
    commit_uuid: string
    session_uuid?: string | null
    commit_type?: 'ADD' | 'REMOVE'
    from_epoch: string
    to_epoch: string
    commit_wire_base64: string
    welcome_wire_base64?: string | null
    key_package_hash?: string | null
    commit_hash: string
    status: 'PENDING_ACKS' | 'ACTIVE' | 'ABORTED' | 'SUPERSEDED'
    sender_device_uuid?: string | null
    added_device_uuid?: string | null
    removed_device_uuid?: string | null
    removed_leaf_index?: number | null
    welcome_operation_uuid?: string | null
    created_at?: string | null
}

export interface BchatCommitAckRequest {
    device_uuid: string
    acked_epoch: number
    signature: string
    removed_device_uuid?: string | null
    removal_verified?: boolean
}

export interface BchatMarkEvictionFallbackRequest {
    device_uuid: string
    reason?: string
}

export interface BchatMarkEvictionFallbackResponseData {
    eviction_uuid: string
    resolution_mode: BchatDeviceEvictionMode | string
    fallback_reason: string | null
}

export interface BchatCommitAckResponseData {
    success: boolean
    is_replayed?: boolean
    status: 'PENDING_ACKS' | 'ACTIVE'
    is_complete: boolean
    message: string
}

export interface BchatDeviceKeyPackageResponseData {
    device_uuid: string
    user_id: string
    key_package_hash: string
    key_package_data: string
}

export interface BchatAbortCommitRequest {
    device_uuid: string
    reason?: string
}

export interface BchatAbortCommitResponseData {
    commit_uuid: string
    room_uuid: string
    status: string
    updated_at?: string | null
}




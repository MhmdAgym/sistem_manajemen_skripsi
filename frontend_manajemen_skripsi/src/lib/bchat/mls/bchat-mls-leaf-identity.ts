/**
 * B-CHAT E2EE — MLS Leaf Identity (0xff01) & Remove Commit Pure Engine
 *
 * Menyediakan primitif deterministik dan murni (berbagi antara MLS Worker & unit test)
 * untuk:
 * 1. Menanamkan dan mengekstrak custom LeafNode extension 0xff01 berisi canonical device_uuid (UTF-8)
 *    serta deklarasi capabilities.extensions agar lulus validateLeafNodeCommon (ts-mls).
 * 2. Memetakan target device_uuid -> LeafIndex secara fail-closed (menolak tebakan LeafIndex / email).
 * 3. Membentuk Remove Commit proposal-only (createRemoveCommitFromState).
 * 4. Memverifikasi incoming Remove Commit terhadap target leaf dan mendeteksi removedFromGroup.
 */

import {
  getOwnLeafNode,
  type ClientState,
} from '../../../../node_modules/ts-mls/dist/src/clientState.js';
import { createCommit } from '../../../../node_modules/ts-mls/dist/src/createCommit.js';
import { defaultCapabilities } from '../../../../node_modules/ts-mls/dist/src/defaultCapabilities.js';
import { defaultProposalTypes } from '../../../../node_modules/ts-mls/dist/src/defaultProposalType.js';
import { decode } from '../../../../node_modules/ts-mls/dist/src/codec/tlsDecoder.js';
import {
  makeCustomExtension,
  type CustomExtension,
  type LeafNodeExtension,
} from '../../../../node_modules/ts-mls/dist/src/extension.js';
import { keyPackageDecoder, type KeyPackage } from '../../../../node_modules/ts-mls/dist/src/keyPackage.js';
import type { Capabilities } from '../../../../node_modules/ts-mls/dist/src/capabilities.js';
import type { LeafNode } from '../../../../node_modules/ts-mls/dist/src/leafNode.js';
import type { MlsContext } from '../../../../node_modules/ts-mls/dist/src/mlsContext.js';
import type { MlsFramedMessage } from '../../../../node_modules/ts-mls/dist/src/message.js';
import { nodeTypes } from '../../../../node_modules/ts-mls/dist/src/nodeType.js';
import { findLeafIndex } from '../../../../node_modules/ts-mls/dist/src/ratchetTree.js';
import { processMessage } from '../../../../node_modules/ts-mls/dist/src/processMessages.js';
import type { IncomingMessageAction } from '../../../../node_modules/ts-mls/dist/src/incomingMessageAction.js';
import type { Proposal } from '../../../../node_modules/ts-mls/dist/src/proposal.js';

/** Custom MLS LeafNode Extension Type untuk identitas device kanonik (private-use range >= 0xff00). */
export const BCHAT_DEVICE_UUID_EXTENSION_TYPE = 0xff01;

const CANONICAL_UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const UTF8_STRICT_DECODER = new TextDecoder('utf-8', { fatal: true });
const UTF8_ENCODER = new TextEncoder();

export type LeafMappingErrorCode =
  | 'LEAF_EXTENSION_UNAVAILABLE'
  | 'AMBIGUOUS_LEAF_MAPPING'
  | 'TARGET_NOT_IN_TREE'
  | 'CANNOT_REMOVE_SELF'
  | 'GROUP_NOT_ACTIVE';

export class MlsRemoveLeafError extends Error {
  public readonly code: LeafMappingErrorCode | 'WELCOME_UNEXPECTED_FOR_REMOVE' | 'REMOVE_COMMIT_TARGET_MISMATCH';

  constructor(
    code: LeafMappingErrorCode | 'WELCOME_UNEXPECTED_FOR_REMOVE' | 'REMOVE_COMMIT_TARGET_MISMATCH',
    message: string
  ) {
    super(message);
    this.name = code;
    this.code = code;
  }
}

export function normalizeCanonicalDeviceUuid(rawUuid: string): string {
  const clean = typeof rawUuid === 'string' ? rawUuid.trim().toLowerCase() : '';
  if (!CANONICAL_UUID_REGEX.test(clean)) {
    throw new Error(`Format device UUID tidak valid: '${rawUuid}'.`);
  }
  return clean;
}

function areBytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < a.byteLength; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/**
 * Membangun custom LeafNode extension 0xff01 yang menyimpan canonical UTF-8 device_uuid.
 */
export function createDeviceUuidExtension(deviceUuid: string): CustomExtension {
  const canonical = normalizeCanonicalDeviceUuid(deviceUuid);
  return makeCustomExtension({
    extensionType: BCHAT_DEVICE_UUID_EXTENSION_TYPE,
    extensionData: UTF8_ENCODER.encode(canonical),
  });
}

/**
 * Mengembalikan defaultCapabilities() dengan deklarasi 0xff01 pada capabilities.extensions
 * agar memenuhi validasi RFC 9420 / ts-mls validateLeafNodeCommon().
 */
export function createCapabilitiesWithDeviceUuidExtension(): Capabilities {
  const base = defaultCapabilities();
  const extensions = base.extensions.includes(BCHAT_DEVICE_UUID_EXTENSION_TYPE)
    ? [...base.extensions]
    : [...base.extensions, BCHAT_DEVICE_UUID_EXTENSION_TYPE];
  return {
    ...base,
    extensions,
  };
}

/**
 * Mengekstrak canonical device_uuid dari daftar LeafNodeExtension (0xff01).
 * Mengembalikan null bila tidak ditemukan, format corrupt, atau terdapat duplikasi nilai berbeda.
 */
export function extractDeviceUuidFromExtensions(
  extensions: readonly { extensionType: number; extensionData?: Uint8Array }[] | undefined
): string | null {
  if (!extensions || extensions.length === 0) {
    return null;
  }

  const found = new Set<string>();
  for (const ext of extensions) {
    if (!ext || ext.extensionType !== BCHAT_DEVICE_UUID_EXTENSION_TYPE) {
      continue;
    }
    if (!(ext.extensionData instanceof Uint8Array) || ext.extensionData.byteLength === 0) {
      return null;
    }
    try {
      const decoded = UTF8_STRICT_DECODER.decode(ext.extensionData).trim().toLowerCase();
      if (!CANONICAL_UUID_REGEX.test(decoded)) {
        return null;
      }
      found.add(decoded);
    } catch {
      return null;
    }
  }

  if (found.size !== 1) {
    return null;
  }

  return Array.from(found)[0];
}

export function extractDeviceUuidFromLeafNode(leaf: LeafNode | undefined): string | null {
  if (!leaf) return null;
  return extractDeviceUuidFromExtensions(leaf.extensions as LeafNodeExtension[] | undefined);
}

export function extractDeviceUuidFromKeyPackage(kp: KeyPackage | undefined): string | null {
  if (!kp?.leafNode) return null;
  return extractDeviceUuidFromLeafNode(kp.leafNode);
}

export interface RatchetTreeLeafEntry {
  leafIndex: number;
  deviceUuid: string | null;
  leaf: LeafNode;
}

/**
 * Menghitung daftar leaf aktif (non-blank) beserta LeafIndex RFC 9420 yang presisi
 * langsung dari slot genap state.ratchetTree.
 */
export function listRatchetTreeLeafEntries(state: ClientState): RatchetTreeLeafEntry[] {
  const entries: RatchetTreeLeafEntry[] = [];
  const tree = state.ratchetTree;

  for (let nodeIndex = 0; nodeIndex < tree.length; nodeIndex += 2) {
    const node = tree[nodeIndex];
    if (!node || node.nodeType !== nodeTypes.leaf) {
      continue;
    }
    entries.push({
      leafIndex: nodeIndex / 2,
      deviceUuid: extractDeviceUuidFromLeafNode(node.leaf),
      leaf: node.leaf,
    });
  }

  return entries;
}

export interface VerifiedLegacyKeyPackageHint {
  deviceUuid: string;
  publicKeyPackageBytes: Uint8Array;
}

export type ResolveTargetLeafResult =
  | {
      ok: true;
      leafIndex: number;
      source: 'leaf_extension' | 'verified_key_package';
    }
  | {
      ok: false;
      code: Exclude<LeafMappingErrorCode, 'CANNOT_REMOVE_SELF' | 'GROUP_NOT_ACTIVE'>;
      reason: string;
    };

/**
 * Memetakan target device_uuid ke LeafIndex secara fail-closed:
 * 1. Utamakan LeafNode extension 0xff01 pada seluruh leaf aktif tree.
 * 2. Bila semua leaf memiliki 0xff01 dan tidak ada yang cocok -> TARGET_NOT_IN_TREE.
 * 3. Untuk sesi legacy tanpa 0xff01, izinkan pencocokan HANYA jika signaturePublicKey
 *    KeyPackage publik yang terikat secara eksplisit ke targetDeviceUuid cocok 1-ke-1 secara unik.
 *    Tidak pernah menebak LeafIndex atau memakai credential/email.
 */
export function resolveTargetLeafForDevice(params: {
  state: ClientState;
  targetDeviceUuid: string;
  verifiedLegacyKeyPackages?: VerifiedLegacyKeyPackageHint[];
}): ResolveTargetLeafResult {
  const targetUuid = normalizeCanonicalDeviceUuid(params.targetDeviceUuid);
  const entries = listRatchetTreeLeafEntries(params.state);

  const extensionMatches = entries.filter((entry) => entry.deviceUuid === targetUuid);
  if (extensionMatches.length === 1) {
    return {
      ok: true,
      leafIndex: extensionMatches[0].leafIndex,
      source: 'leaf_extension',
    };
  }
  if (extensionMatches.length > 1) {
    return {
      ok: false,
      code: 'AMBIGUOUS_LEAF_MAPPING',
      reason: `Terdapat ${extensionMatches.length} leaf dengan extension 0xff01 yang sama untuk perangkat [${targetUuid}].`,
    };
  }

  const leavesWithoutExtension = entries.filter((entry) => entry.deviceUuid === null);
  if (leavesWithoutExtension.length === 0) {
    return {
      ok: false,
      code: 'TARGET_NOT_IN_TREE',
      reason: `Perangkat [${targetUuid}] tidak ditemukan pada RatchetTree MLS saat ini.`,
    };
  }

  // Jalur verifikasi legacy terstruktur menggunakan KeyPackage terverifikasi (bukan email / indeks historis)
  const hints = params.verifiedLegacyKeyPackages ?? [];
  if (hints.length > 0) {
    const targetSignatures: Uint8Array[] = [];
    for (const hint of hints) {
      let hintUuid: string;
      try {
        hintUuid = normalizeCanonicalDeviceUuid(hint.deviceUuid);
      } catch {
        continue;
      }
      if (hintUuid !== targetUuid) continue;
      const decodedKp = decode(keyPackageDecoder, hint.publicKeyPackageBytes);
      if (decodedKp?.leafNode?.signaturePublicKey instanceof Uint8Array) {
        targetSignatures.push(decodedKp.leafNode.signaturePublicKey);
      }
    }

    if (targetSignatures.length > 0) {
      const matchedLeaves = leavesWithoutExtension.filter((entry) =>
        targetSignatures.some((sig) => areBytesEqual(entry.leaf.signaturePublicKey, sig))
      );

      // Pastikan signature juga unik di antara seluruh leaf aktif
      if (matchedLeaves.length === 1) {
        const sig = matchedLeaves[0].leaf.signaturePublicKey;
        const globalMatches = entries.filter((e) => areBytesEqual(e.leaf.signaturePublicKey, sig));
        if (globalMatches.length === 1) {
          return {
            ok: true,
            leafIndex: matchedLeaves[0].leafIndex,
            source: 'verified_key_package',
          };
        }
        return {
          ok: false,
          code: 'AMBIGUOUS_LEAF_MAPPING',
          reason: `Pemetaan legacy KeyPackage untuk perangkat [${targetUuid}] bersifat ambigu pada RatchetTree.`,
        };
      }

      if (matchedLeaves.length > 1) {
        return {
          ok: false,
          code: 'AMBIGUOUS_LEAF_MAPPING',
          reason: `Lebih dari satu leaf legacy cocok dengan KeyPackage perangkat [${targetUuid}].`,
        };
      }
    }
  }

  return {
    ok: false,
    code: 'LEAF_EXTENSION_UNAVAILABLE',
    reason: `Leaf untuk perangkat [${targetUuid}] tidak memiliki extension identitas 0xff01 dan tidak memiliki pemetaan KeyPackage terverifikasi yang deterministik.`,
  };
}

export interface CreateRemoveCommitOutput {
  newState: ClientState;
  commit: MlsFramedMessage;
  removedLeafIndex: number;
  mappingSource: 'leaf_extension' | 'verified_key_package';
}

/**
 * Membentuk Remove Commit RFC 9420 yang ketat (strictly proposal-only remove, tanpa Welcome).
 */
export async function createRemoveCommitFromState(params: {
  context: MlsContext;
  state: ClientState;
  targetDeviceUuid: string;
  verifiedLegacyKeyPackages?: VerifiedLegacyKeyPackageHint[];
}): Promise<CreateRemoveCommitOutput> {
  if (params.state.groupActiveState.kind !== 'active') {
    throw new MlsRemoveLeafError(
      'GROUP_NOT_ACTIVE',
      `Operasi Remove Commit ditolak karena groupActiveState bernilai '${params.state.groupActiveState.kind}'.`
    );
  }

  const targetUuid = normalizeCanonicalDeviceUuid(params.targetDeviceUuid);
  const resolved = resolveTargetLeafForDevice({
    state: params.state,
    targetDeviceUuid: targetUuid,
    verifiedLegacyKeyPackages: params.verifiedLegacyKeyPackages,
  });

  if (resolved.ok === false) {
    throw new MlsRemoveLeafError(resolved.code, resolved.reason);
  }

  const ownLeaf = getOwnLeafNode(params.state);
  const ownLeafIndex = findLeafIndex(params.state.ratchetTree, ownLeaf);
  if (ownLeafIndex !== undefined && ownLeafIndex === resolved.leafIndex) {
    throw new MlsRemoveLeafError(
      'CANNOT_REMOVE_SELF',
      `Perangkat lokal tidak dapat membentuk Remove Commit terhadap leaf miliknya sendiri (leafIndex=${resolved.leafIndex}).`
    );
  }

  const removeProposal: Proposal = {
    proposalType: defaultProposalTypes.remove,
    remove: {
      removed: resolved.leafIndex,
    },
  };

  const commitResult = await createCommit({
    context: params.context,
    state: params.state,
    extraProposals: [removeProposal],
    ratchetTreeExtension: true,
  });

  if (commitResult.welcome !== undefined) {
    throw new MlsRemoveLeafError(
      'WELCOME_UNEXPECTED_FOR_REMOVE',
      'Remove Commit tidak boleh menghasilkan pesan Welcome.'
    );
  }

  return {
    newState: commitResult.newState,
    commit: commitResult.commit,
    removedLeafIndex: resolved.leafIndex,
    mappingSource: resolved.source,
  };
}

export interface ProcessCommitVerificationParams {
  context: MlsContext;
  state: ClientState;
  message: MlsFramedMessage;
  expectedCommitType?: 'ADD' | 'REMOVE';
  expectedRemovedDeviceUuid?: string | null;
  expectedRemovedLeafIndex?: number | null;
  verifiedLegacyKeyPackages?: VerifiedLegacyKeyPackageHint[];
}

export interface ProcessCommitVerificationResult {
  newState: ClientState;
  actionTaken: IncomingMessageAction;
  selfRemoved: boolean;
  groupActiveStateKind: ClientState['groupActiveState']['kind'];
  removalVerified: boolean;
  removedLeafIndex: number | null;
}

/**
 * Memproses pesan Commit masuk menggunakan ts-mls processMessage() serta memverifikasi
 * secara ketat target leaf pada Remove Commit dan status groupActiveState === 'removedFromGroup'.
 */
export async function processCommitWithRemovalVerification(
  params: ProcessCommitVerificationParams
): Promise<ProcessCommitVerificationResult> {
  const expectedType = params.expectedCommitType ?? 'ADD';
  const expectedRemovedUuid = params.expectedRemovedDeviceUuid
    ? normalizeCanonicalDeviceUuid(params.expectedRemovedDeviceUuid)
    : null;

  let observedRemoveLeafIndex: number | null = null;
  let commitVerificationError: string | null = null;

  const recvResult = await processMessage({
    context: params.context,
    state: params.state,
    message: params.message as any,
    callback: (incoming) => {
      if (incoming.kind !== 'commit') {
        commitVerificationError = `Pesan yang diterima bertipe '${incoming.kind}', bukan 'commit'.`;
        return 'reject';
      }

      if (expectedType === 'REMOVE') {
        const removeProposals = incoming.proposals.filter(
          (p) => p.proposal.proposalType === defaultProposalTypes.remove
        );
        if (removeProposals.length !== 1 || incoming.proposals.length !== 1) {
          commitVerificationError = `Remove Commit wajib memuat tepat 1 Remove Proposal (ditemukan total ${incoming.proposals.length} proposal, ${removeProposals.length} remove).`;
          return 'reject';
        }

        const removeProp = removeProposals[0].proposal as Extract<
          Proposal,
          { proposalType: typeof defaultProposalTypes.remove }
        >;
        const targetLeafIdx = removeProp.remove.removed;
        observedRemoveLeafIndex = targetLeafIdx;

        if (
          typeof params.expectedRemovedLeafIndex === 'number' &&
          targetLeafIdx !== params.expectedRemovedLeafIndex
        ) {
          commitVerificationError = `LeafIndex pada Remove Commit (${targetLeafIdx}) tidak sesuai dengan expectedRemovedLeafIndex (${params.expectedRemovedLeafIndex}).`;
          return 'reject';
        }

        const preCommitNode = params.state.ratchetTree[targetLeafIdx * 2];
        if (!preCommitNode || preCommitNode.nodeType !== nodeTypes.leaf) {
          commitVerificationError = `Slot leafIndex=${targetLeafIdx} sudah kosong sebelum Remove Commit diproses.`;
          return 'reject';
        }

        if (expectedRemovedUuid) {
          const leafUuid = extractDeviceUuidFromLeafNode(preCommitNode.leaf);
          if (leafUuid !== null && leafUuid !== expectedRemovedUuid) {
            commitVerificationError = `Remove Commit menargetkan device '${leafUuid}' (leafIndex=${targetLeafIdx}), bukan '${expectedRemovedUuid}'.`;
            return 'reject';
          }

          if (leafUuid === null) {
            // Verifikasi apakah tree punya pemetaan lain untuk expectedRemovedUuid (mismatch) atau legacy terverifikasi
            const resolved = resolveTargetLeafForDevice({
              state: params.state,
              targetDeviceUuid: expectedRemovedUuid,
              verifiedLegacyKeyPackages: params.verifiedLegacyKeyPackages,
            });
            if (resolved.ok && resolved.leafIndex !== targetLeafIdx) {
              commitVerificationError = `Remove Commit menargetkan leafIndex=${targetLeafIdx}, padahal '${expectedRemovedUuid}' berada pada leafIndex=${resolved.leafIndex}.`;
              return 'reject';
            }
          }
        }
      }

      return 'accept';
    },
  });

  if (commitVerificationError) {
    throw new MlsRemoveLeafError('REMOVE_COMMIT_TARGET_MISMATCH', commitVerificationError);
  }

  if (recvResult.kind !== 'newState') {
    throw new Error(
      `PROCESS_COMMIT: Hasil pemrosesan bukan newState (kind: ${(recvResult as any).kind}).`
    );
  }

  const newState = recvResult.newState;
  const groupActiveStateKind = newState.groupActiveState.kind;
  const selfRemoved = groupActiveStateKind === 'removedFromGroup';

  let removalVerified = expectedType !== 'REMOVE';
  if (expectedType === 'REMOVE') {
    if (selfRemoved) {
      removalVerified = true;
    } else if (observedRemoveLeafIndex !== null) {
      const postNode = newState.ratchetTree[observedRemoveLeafIndex * 2];
      const slotBlanked = postNode === undefined;
      const residualMatch = expectedRemovedUuid
        ? listRatchetTreeLeafEntries(newState).some((e) => e.deviceUuid === expectedRemovedUuid)
        : false;
      removalVerified = slotBlanked && !residualMatch;
    }
  }

  return {
    newState,
    actionTaken: recvResult.actionTaken,
    selfRemoved,
    groupActiveStateKind,
    removalVerified,
    removedLeafIndex: observedRemoveLeafIndex,
  };
}

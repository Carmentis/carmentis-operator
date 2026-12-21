import { ConflictException, Injectable, Logger } from '@nestjs/common';
import { Hash, Microblock, Provider } from '@cmts-dev/carmentis-sdk-core';
import { In, LessThan } from 'typeorm';
import { MicroblockEntity } from '../entities/MicroblockEntity';
import { MicroblockAttemptEntity } from '../entities/MicroblockAttemptEntity';
import { WalletEntity } from '../entities/WalletEntity';
import { MicroblockUtils } from '../utils/MicroblockUtils';
import { VbUtils } from '../utils/VbUtils';
import {
	ACTIVE_MICROBLOCK_STATUSES,
	AttemptErrorKind,
	AttemptOutcome,
	AttemptTrigger,
	MicroblockChain,
	MicroblockOrigin,
	MicroblockStatus,
	PUBLISHED_MICROBLOCK_STATUSES,
} from '../types/microblock';

/** Longest error message kept. */
const MAX_ERROR_LENGTH = 1000;

/** Failures that say nothing about the microblock itself: the node was not reached, or did not answer. */
const TRANSIENT_ERROR = /ECONN|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|EPIPE|socket|fetch failed|network|timed? ?out|\b50[234]\b|unavailable/i;

export interface PublicationContext {
	wallet: WalletEntity;
	/** Virtual blockchain of the microblock; for a genesis microblock, its own hash. */
	vbId: Hash;
	chain: MicroblockChain;
	origin: MicroblockOrigin;
	trigger: AttemptTrigger;
	organizationId?: string | null;
	applicationId?: string | null;
	anchorRequestId?: string | null;
}

/** What a microblock needs to take its place on a virtual blockchain. */
export interface PlacementRequest {
	vbId: string;
	height: number;
}

/**
 * Journal of the microblocks the operator publishes: every publication goes through here, so that
 * what was published or failed, and every attempt, can be seen.
 *
 * The journal never changes the outcome of a publication: the error of the provider is thrown as
 * is, and a failure to write the journal is logged and ignored.
 */
@Injectable()
export class MicroblockJournalService {
	private readonly logger = new Logger(MicroblockJournalService.name);

	/**
	 * Publishes a sealed microblock with the provider, recording the attempt.
	 *
	 * @returns What the provider returns.
	 */
	async publish(provider: Provider, mb: Microblock, context: PublicationContext): Promise<Hash> {
		const attempt = await this.begin(mb, context);
		try {
			const hash = await provider.publishMicroblock(mb);
			await this.finish(attempt, undefined);
			return hash;
		} catch (error) {
			await this.finish(attempt, error);
			throw error;
		}
	}

	/** Links the microblocks published for an anchor request to it (the request may be created after the publication). */
	async linkAnchorRequest(wallet: WalletEntity, mb: Microblock, anchorRequestId: string): Promise<void> {
		try {
			await MicroblockEntity.update({ walletId: wallet.id, hash: mb.getHash().encode() }, { anchorRequestId });
		} catch (error) {
			this.logger.warn(`Cannot link microblock ${mb.getHash().encode()} to anchor request ${anchorRequestId}: ${describe(error)}`);
		}
	}

	/**
	 * Whether a microblock can take its place on a virtual blockchain, for the deferred publication:
	 *
	 * - no other microblock of the same height may be published or on its way;
	 * - every previous microblock of the operator on this virtual blockchain must be published.
	 *
	 * The synchronous publications do not apply it: the node is the judge there, and its answer
	 * must stay the one the callers already get.
	 *
	 * @throws ConflictException If the microblock cannot be queued.
	 */
	async assertCanBeQueued({ vbId, height }: PlacementRequest, exceptHash?: string): Promise<void> {
		const normalizedVbId = VbUtils.normalizeVbId(vbId);
		const sameHeight = (await MicroblockEntity.find({
			where: { vbId: normalizedVbId, height, status: In(ACTIVE_MICROBLOCK_STATUSES) },
			select: { id: true, hash: true },
		})).filter(other => other.hash !== exceptHash);
		if (sameHeight.length > 0) {
			throw new ConflictException(`A microblock at height ${height} of this virtual blockchain is already published or being published`);
		}
		const previous = await MicroblockEntity.find({
			where: { vbId: normalizedVbId, height: LessThan(height) },
			select: { id: true, hash: true, height: true, status: true },
		});
		const unpublished = previous.filter(other =>
			other.hash !== exceptHash && !PUBLISHED_MICROBLOCK_STATUSES.includes(other.status) && other.status !== MicroblockStatus.ABANDONED,
		);
		if (unpublished.length > 0) {
			const heights = [...new Set(unpublished.map(other => other.height))].sort((a, b) => a - b).join(', ');
			throw new ConflictException(`This microblock depends on the microblock(s) of height ${heights}, which are not published yet`);
		}
	}

	/** Records the sending of a microblock: the row of the microblock and a new attempt. */
	private async begin(mb: Microblock, context: PublicationContext): Promise<MicroblockAttemptEntity | undefined> {
		try {
			const hash = mb.getHash().encode();
			let microblock = await MicroblockEntity.findOneBy({ walletId: context.wallet.id, hash });
			if (!microblock) {
				microblock = Object.assign(new MicroblockEntity(), await describeMicroblock(mb, context), { attemptCount: 0 });
			}
			// the context may know more than a previous attempt (e.g. the anchor request)
			microblock.anchorRequestId = context.anchorRequestId ?? microblock.anchorRequestId;
			microblock.status = MicroblockStatus.SUBMITTING;
			microblock.attemptCount += 1;
			microblock.lastAttemptAt = new Date();
			await microblock.save();
			return await Object.assign(new MicroblockAttemptEntity(), {
				microblockId: microblock.id,
				number: microblock.attemptCount,
				trigger: context.trigger,
				startedAt: microblock.lastAttemptAt,
				endpoint: context.wallet.rpcEndpoint,
			}).save();
		} catch (error) {
			this.logger.warn(`Cannot record the publication of a microblock: ${describe(error)}`);
			return undefined;
		}
	}

	private async finish(attempt: MicroblockAttemptEntity | undefined, error: unknown): Promise<void> {
		if (!attempt) return;
		try {
			const now = new Date();
			const failed = error !== undefined;
			const message = failed ? truncate(describe(error)) : null;
			await MicroblockAttemptEntity.update(attempt.id, {
				finishedAt: now,
				outcome: failed ? AttemptOutcome.FAILED : AttemptOutcome.SUBMITTED,
				errorKind: failed ? classifyPublicationError(error) : null,
				errorMessage: message,
			});
			await MicroblockEntity.update(attempt.microblockId, failed
				? { status: MicroblockStatus.FAILED, lastError: message }
				: { status: MicroblockStatus.SUBMITTED, submittedAt: now, lastError: null });
		} catch (writeError) {
			this.logger.warn(`Cannot record the outcome of a publication: ${describe(writeError)}`);
		}
	}
}

/** Distinguishes the failures worth a new attempt of the same microblock from the refusals of the node. */
export function classifyPublicationError(error: unknown): AttemptErrorKind {
	const code = (error as { code?: unknown } | undefined)?.code;
	const text = `${typeof code === 'string' ? code : ''} ${describe(error)}`;
	return TRANSIENT_ERROR.test(text) ? AttemptErrorKind.TRANSIENT : AttemptErrorKind.PERMANENT;
}

async function describeMicroblock(mb: Microblock, context: PublicationContext): Promise<Partial<MicroblockEntity>> {
	const content = MicroblockUtils.encodeMicroblock(mb);
	let previousHash: string | null = null;
	if (!mb.isGenesisMicroblock()) previousHash = mb.getPreviousHash().encode();
	return {
		hash: mb.getHash().encode(),
		vbId: VbUtils.normalizeVbId(context.vbId.encode()),
		chain: context.chain,
		height: mb.getHeight(),
		previousHash,
		origin: context.origin,
		walletId: context.wallet.id,
		organizationId: context.organizationId ?? null,
		applicationId: context.applicationId ?? null,
		anchorRequestId: context.anchorRequestId ?? null,
		content,
		size: content.length / 2,
		gas: mb.getGas(),
		gasPriceAtomics: mb.getGasPrice().getAmountAsAtomic(),
		feesAtomics: mb.getFees().getAmountAsAtomic(),
	};
}

function describe(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function truncate(text: string): string {
	return text.length > MAX_ERROR_LENGTH ? `${text.slice(0, MAX_ERROR_LENGTH)}…` : text;
}

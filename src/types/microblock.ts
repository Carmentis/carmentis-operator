/** Kind of virtual blockchain a microblock belongs to. */
export enum MicroblockChain {
	ACCOUNT = 'account',
	ORGANIZATION = 'organization',
	APPLICATION = 'application',
	APPLICATION_LEDGER = 'application_ledger',
}

/**
 * Where a microblock stands in its publication.
 *
 * `pending` (stored, not sent yet) and `abandoned` (given up) are reserved for the deferred
 * publication: the synchronous flows only go through submitting, submitted, anchored and failed.
 */
export enum MicroblockStatus {
	PENDING = 'pending',
	SUBMITTING = 'submitting',
	/** Accepted by the node, not confirmed by the indexer yet. */
	SUBMITTED = 'submitted',
	ANCHORED = 'anchored',
	FAILED = 'failed',
	ABANDONED = 'abandoned',
}

/** Statuses of a microblock that is published or on its way: it holds its place on the virtual blockchain. */
export const ACTIVE_MICROBLOCK_STATUSES = [
	MicroblockStatus.PENDING,
	MicroblockStatus.SUBMITTING,
	MicroblockStatus.SUBMITTED,
	MicroblockStatus.ANCHORED,
];

/** Statuses of a microblock the node has accepted. */
export const PUBLISHED_MICROBLOCK_STATUSES = [MicroblockStatus.SUBMITTED, MicroblockStatus.ANCHORED];

/** The operation that produced a microblock. */
export enum MicroblockOrigin {
	ORGANIZATION_PUBLICATION = 'organization_publication',
	APPLICATION_PUBLICATION = 'application_publication',
	CUSTOM_SECTION = 'custom_section',
	/** Anchoring of data on an application ledger (API and wallet flows). */
	ANCHOR_REQUEST = 'anchor_request',
}

/** What started an attempt. */
export enum AttemptTrigger {
	API = 'api',
	ADMIN = 'admin',
	/** Deferred publication (reserved). */
	SCHEDULER = 'scheduler',
}

export enum AttemptOutcome {
	SUBMITTED = 'submitted',
	FAILED = 'failed',
}

/** Whether a failed attempt is worth repeating with the same microblock. */
export enum AttemptErrorKind {
	TRANSIENT = 'transient',
	PERMANENT = 'permanent',
}

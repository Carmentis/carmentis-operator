/** Lifecycle of a Carmentis Desk interaction. */
export enum DeskInteractionStatus {
	/** Waiting for the user to answer with Carmentis Desk. */
	AWAITING = 'awaiting',
	/** Answered and verified: the result is available. */
	COMPLETED = 'completed',
	/** Declined by the user, or answered with an invalid response. */
	REJECTED = 'rejected',
	/** Nobody answered in time. */
	EXPIRED = 'expired',
}

/** Interaction types shipped with the operator (each one is implemented by a handler). */
export enum DeskInteractionType {
	AUTHENTICATION = 'authentication',
	JSON_SIGNATURE = 'json-signature',
}

export enum DeskRejectionReason {
	/** The user declined the request. */
	USER_DECLINED = 'user_declined',
	/** The response of Carmentis Desk is malformed or does not answer this interaction. */
	INVALID_RESPONSE = 'invalid_response',
	/** The signature does not verify. */
	INVALID_SIGNATURE = 'invalid_signature',
	/** Signed by another key than the expected one. */
	UNEXPECTED_SIGNER = 'unexpected_signer',
	/** What was signed differs from what was requested (payload or context). */
	CONTENT_MISMATCH = 'content_mismatch',
}

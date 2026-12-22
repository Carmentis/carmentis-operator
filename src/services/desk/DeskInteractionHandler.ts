import type { DeskClientEntity } from '../../entities/DeskClientEntity';
import type { DeskInteractionEntity } from '../../entities/DeskInteractionEntity';
import { DeskRejectionReason } from '../../types/desk';

/** Injection token of the list of the registered {@link DeskInteractionHandler}s. */
export const DESK_INTERACTION_HANDLERS = Symbol('DESK_INTERACTION_HANDLERS');

/** JSON-RPC request relayed to Carmentis Desk (`method` and `params` of the JSON-RPC envelope). */
export interface DeskRpcRequest {
	method: string;
	params: Record<string, unknown>;
}

/** What a handler knows about the interaction it works on. */
export interface DeskInteractionContext<Request> {
	interaction: DeskInteractionEntity;
	client: DeskClientEntity;
	/** The request, as returned by {@link DeskInteractionHandler.parseRequest}. */
	request: Request;
}

/** Outcome of a verified answer. */
export interface DeskVerifiedAnswer<Result> {
	/** Public key (Carmentis encoding) of the user who answered. */
	subject: string;
	/** Result given to the client. */
	result: Result;
}

/** Thrown by a handler when the answer of Carmentis Desk is not acceptable. */
export class DeskAnswerRejected extends Error {
	constructor(readonly reason: DeskRejectionReason, message: string) {
		super(message);
	}
}

/**
 * One function of Carmentis Desk offered through the operator (authentication, JSON
 * signature…). The engine (`DeskInteractionService`) owns the lifecycle, the storage, the API and
 * the page; a handler only knows its own protocol: how to validate the request of the client,
 * which JSON-RPC request to relay to Desk, and how to verify the answer.
 *
 * To offer a new Desk function, implement this interface and add the class to the
 * `DESK_INTERACTION_HANDLERS` provider.
 */
export interface DeskInteractionHandler<Request = unknown, Result = unknown> {
	/** Identifier of the interaction type, used in the API and stored with the interaction. */
	readonly type: string;

	/** Short title of the page shown to the user (e.g. "Sign in"). */
	readonly title: string;

	/**
	 * Validates the request of the client and returns what will be stored (JSON-serializable).
	 * @throws BadRequestException If the request is invalid.
	 */
	parseRequest(input: unknown, client: DeskClientEntity): Request;

	/** JSON-RPC request asking Carmentis Desk to perform the interaction. */
	buildRpcRequest(context: DeskInteractionContext<Request>): DeskRpcRequest;

	/**
	 * Verifies the `result` of the JSON-RPC answer of Carmentis Desk.
	 * @throws DeskAnswerRejected If the answer is not acceptable.
	 */
	verifyAnswer(context: DeskInteractionContext<Request>, rpcResult: unknown): Promise<DeskVerifiedAnswer<Result>>;
}

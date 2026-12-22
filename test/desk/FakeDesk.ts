import { canonicalize } from 'json-canonicalize';
import {
	CryptoEncoderFactory,
	JsonCanonicalUtf8Signer,
	JwkPrivateSignatureKey,
	PrivateSignatureKey,
	SignatureContext,
} from '@cmts-dev/carmentis-sdk-core';

/** Forwarded by Desk from the requested context to the signed one (see Desk `signJsonContext.ts`). */
const DESK_FORWARDED_FIELDS = [
	'target', 'requestedAt', 'notValidBefore', 'notValidAfter',
	'organizationId', 'applicationId', 'applicationLedgerId', 'applicationLedgerLatestMicroblockHash',
];

/** A Carmentis Desk holding one key, answering the JSON-RPC requests the way the real one does. */
export class FakeDesk {
	private constructor(readonly sk: PrivateSignatureKey, readonly publicKey: string) {}

	static async create() {
		const sk = await JwkPrivateSignatureKey.gen('Ed25519');
		const publicKey = await CryptoEncoderFactory.defaultStringSignatureEncoder().encodePublicKey(await sk.getPublicKey());
		return new FakeDesk(sk, publicKey);
	}

	async answer(rpc: { method: string; params: any }, tamper: { context?: (context: any) => void; challenge?: string } = {}) {
		if (rpc.method === '/v1/auth/pk') {
			const now = Math.floor(Date.now() / 1000);
			const payload = { sub: tamper.challenge ?? rpc.params.challenge, iss: this.publicKey, aud: rpc.params.origin, iat: now, exp: now + 60 };
			const signature = Buffer.from(await this.sk.sign(new TextEncoder().encode(canonicalize(payload)))).toString('base64');
			return { pk: this.publicKey, publicKey: this.publicKey, signature, payload };
		}
		if (rpc.method === '/v1/sign/json') {
			const requested = rpc.params.context;
			const context: Record<string, unknown> = { signedAt: Date.now(), purpose: requested.purpose };
			for (const field of DESK_FORWARDED_FIELDS) {
				if (requested[field] !== undefined && requested[field] !== null) context[field] = requested[field];
			}
			const allowOnChain = requested.allowOnChain ?? requested.allowedOnChain;
			if (typeof allowOnChain === 'boolean') context.allowOnChain = allowOnChain;
			tamper.context?.(context);
			const signer = new JsonCanonicalUtf8Signer();
			const options = rpc.params.options ?? {};
			if (typeof options.includePayload === 'boolean') signer.setIncludePayload(options.includePayload);
			if (typeof options.includePublicKey === 'boolean') signer.setIncludePublicKey(options.includePublicKey);
			if (options.signatureEncoding) signer.setSignatureEncoding(options.signatureEncoding);
			return { signature: await signer.sign(this.sk, context as SignatureContext, rpc.params.payload) };
		}
		throw new Error(`Unsupported method ${rpc.method}`);
	}
}

/** Reverses the HTML escaping of Handlebars. */
export function unescapeHtml(value: string): string {
	return value
		.replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&#x60;/g, '`').replace(/&#x3D;/g, '=')
		.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}


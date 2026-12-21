import type { Request, Response } from 'express';
import { ProtocolRequest, ProtocolResponse } from '../../services/oid4vci/Oid4vciIssuanceService';

/**
 * Converts an Express request into the request seen by the `@openid4vc` libraries. The URL is
 * the public URL of the endpoint (DPoP `htu`), not the one rebuilt from the request headers.
 */
export function toProtocolRequest(req: Request, publicUrl: string): ProtocolRequest {
	const headers = new Headers();
	for (const [name, value] of Object.entries(req.headers)) {
		if (value === undefined) continue;
		if (Array.isArray(value)) value.forEach(item => headers.append(name, item));
		else headers.set(name, String(value));
	}
	return { url: publicUrl, method: req.method === 'GET' ? 'GET' : 'POST', headers };
}

export function sendProtocolResponse(res: Response, response: ProtocolResponse): void {
	for (const [name, value] of Object.entries(response.headers ?? {})) res.setHeader(name, value);
	res.status(response.status).json(response.body);
}

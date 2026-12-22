import { INestApplication, RequestMethod, VersioningType } from '@nestjs/common';
import { API_PREFIX } from './ApiVersion';

/**
 * Serves the public API under `/api/v<N>/...`.
 *
 * The global prefix would apply to every controller, so the routes that are not part of the
 * public API (the landing redirect, the admin UI mounted under `/admin`, and the OpenID4VCI
 * endpoints under `/oid4vci`, `/oid4vp` and `/.well-known`, and the Carmentis Desk pages under
 * `/desk`) are excluded.
 * Versioning is opt-in per controller (no default version), which keeps those routes
 * unversioned.
 */
export function configureApiVersioning(app: INestApplication) {
	app.setGlobalPrefix(API_PREFIX, {
		exclude: [
			{ path: '/', method: RequestMethod.GET },
			{ path: 'admin', method: RequestMethod.ALL },
			{ path: 'admin/{*path}', method: RequestMethod.ALL },
			// OpenID4VCI: wallet-facing protocol endpoints and the well-known metadata, whose
			// URLs are fixed by the specifications
			{ path: '.well-known/{*path}', method: RequestMethod.ALL },
			{ path: 'oid4vci/{*path}', method: RequestMethod.ALL },
			// OpenID4VP: wallet-facing request objects and response endpoints
			{ path: 'oid4vp/{*path}', method: RequestMethod.ALL },
			// Carmentis Desk: pages where the users answer the interactions
			{ path: 'desk/{*path}', method: RequestMethod.ALL },
		],
	});
	app.enableVersioning({ type: VersioningType.URI });
}

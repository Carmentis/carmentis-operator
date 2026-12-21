import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { OperatorConfigService } from '../../config/services/operator-config.service';

/** Path under which the OpenID4VCI issuers of the profiles are served. */
export const OID4VCI_PATH_PREFIX = 'oid4vci';

/**
 * Tells whether the OpenID4VCI issuance can run, and builds the public URLs of the issuers.
 *
 * Issuer identifiers end up in the issued credentials and in the URLs the wallets call, so
 * they are built from the configured public URL, never from the request headers. Without a
 * public URL (or with a plain http one outside of dev mode) the feature is disabled.
 */
@Injectable()
export class Oid4vciAvailabilityService {
	constructor(private readonly config: OperatorConfigService) {}

	/** Why the issuance is disabled, or `undefined` when it is available. */
	getUnavailabilityReason(): string | undefined {
		const publicUrl = this.config.getPublicUrl();
		if (!publicUrl) {
			return 'No public URL is configured (operator.public_url): wallets could not reach the issuers. Set it in the configuration file and restart the operator.';
		}
		if (!publicUrl.startsWith('https://') && !this.config.isRunningInDevMode()) {
			return `The public URL ${publicUrl} is not https: OpenID4VCI requires https outside of dev mode (operator.dev).`;
		}
		return undefined;
	}

	isAvailable(): boolean {
		return this.getUnavailabilityReason() === undefined;
	}

	/** @throws ServiceUnavailableException when the issuance is disabled. */
	assertAvailable(): void {
		const reason = this.getUnavailabilityReason();
		if (reason) {
			throw new ServiceUnavailableException(`OpenID4VCI credential issuance is disabled. ${reason}`);
		}
	}

	/** Public base URL, without trailing slash. @throws ServiceUnavailableException */
	getPublicUrl(): string {
		this.assertAvailable();
		return this.config.getPublicUrl()!;
	}

	/** Credential issuer identifier of a profile: `<public_url>/oid4vci/<slug>`. */
	getIssuerUrl(slug: string): string {
		return `${this.getPublicUrl()}/${OID4VCI_PATH_PREFIX}/${encodeURIComponent(slug)}`;
	}

	/** Host name of the public URL, e.g. to pre-fill the SAN of a certificate. */
	getPublicHostname(): string | undefined {
		const publicUrl = this.config.getPublicUrl();
		return publicUrl ? new URL(publicUrl).hostname : undefined;
	}
}

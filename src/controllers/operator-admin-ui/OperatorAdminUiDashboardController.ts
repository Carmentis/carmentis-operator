import { Controller, Get, Render, Req } from '@nestjs/common';
import { Request } from 'express';
import { MoreThanOrEqual } from 'typeorm';
import { WalletEntity } from '../../entities/WalletEntity';
import { ApplicationEntity } from '../../entities/ApplicationEntity';
import { UserEntity } from '../../entities/UserEntity';
import { ApiKeyEntity } from '../../entities/ApiKeyEntity';
import { Oid4vciProfileEntity } from '../../entities/Oid4vciProfileEntity';
import { Oid4vciIssuedCredentialEntity } from '../../entities/Oid4vciIssuedCredentialEntity';
import { CertificateService } from '../../services/CertificateService';
import { Oid4vciAvailabilityService } from '../../services/oid4vci/Oid4vciAvailabilityService';
import { OPERATOR_ADMIN_UI_PREFIX } from './OperatorAdminUiController';
import { formatDay } from '../../utils/AdminUiHelpers';

const PROFILES_PATH = `${OPERATOR_ADMIN_UI_PREFIX}/oid4vci/profiles`;

interface Todo {
	level: 'danger' | 'warning';
	title: string;
	text: string;
	href: string;
	action: string;
}

@Controller(`${OPERATOR_ADMIN_UI_PREFIX}`)
export class OperatorAdminUiDashboardController {
	constructor(
		private readonly availability: Oid4vciAvailabilityService,
		private readonly certificateService: CertificateService,
	) {}

	@Get()
	@Render('dashboard')
	async dashboard(@Req() req: Request): Promise<any> {
		const weekAgo = new Date(Date.now() - 7 * 24 * 3600 * 1000);
		const [walletCount, applicationCount, userCount, apiKeyCount, profiles, issuedCount, issuedThisWeek] =
			await Promise.all([
				WalletEntity.count(),
				ApplicationEntity.count(),
				UserEntity.count(),
				ApiKeyEntity.count(),
				Oid4vciProfileEntity.find({ relations: { credentialConfigurations: true, certificate: true } }),
				Oid4vciIssuedCredentialEntity.count(),
				Oid4vciIssuedCredentialEntity.count({ where: { issuedAt: MoreThanOrEqual(weekAgo) } }),
			]);

		return {
			user: (req as any).user,
			currentSection: 'dashboard',
			todos: this.todos(profiles, apiKeyCount),
			walletCount,
			applicationCount,
			userCount,
			apiKeyCount,
			issuerCount: profiles.length,
			issuedCount,
			issuedThisWeek,
			flash: req.query?.flash,
			flashType: req.query?.flashType,
		};
	}

	/** What needs the attention of an administrator, most urgent first. */
	private todos(profiles: Oid4vciProfileEntity[], apiKeyCount: number): Todo[] {
		const todos: Todo[] = [];
		const active = profiles.filter(profile => profile.enabled);
		if (!this.availability.isAvailable() && profiles.length > 0) {
			todos.push({
				level: 'danger',
				title: 'Credential issuance is turned off',
				text: 'Set operator.public_url in the configuration file to the public HTTPS address of this operator, then restart it.',
				href: PROFILES_PATH,
				action: 'Open the issuers',
			});
		}
		for (const profile of active) {
			const link = `${PROFILES_PATH}/${profile.id}`;
			if (profile.certificate) {
				const { expired, expiringSoon } = this.certificateService.expiryFlags(profile.certificate);
				const until = formatDay(profile.certificate.notAfter);
				if (expired) {
					todos.push({ level: 'danger', title: `${profile.name}: the certificate has expired`, text: 'This issuer cannot issue credentials until it gets a new certificate.', href: `${OPERATOR_ADMIN_UI_PREFIX}/keys/${profile.privateKeyId}#add-certificate`, action: 'Renew' });
				} else if (expiringSoon) {
					todos.push({ level: 'warning', title: `${profile.name}: the certificate expires on ${until}`, text: 'Add a new certificate to the signing key and select it in the issuer settings.', href: `${OPERATOR_ADMIN_UI_PREFIX}/keys/${profile.privateKeyId}#add-certificate`, action: 'Renew' });
				}
			} else {
				todos.push({ level: 'warning', title: `${profile.name}: no certificate`, text: 'Credentials are not signed with an X.509 certificate, which HAIP wallets require.', href: `${OPERATOR_ADMIN_UI_PREFIX}/oid4vci/profiles/${profile.id}/edit`, action: 'Select a certificate' });
			}
			if (!(profile.credentialConfigurations ?? []).some(configuration => configuration.enabled)) {
				todos.push({ level: 'warning', title: `${profile.name}: nothing to issue`, text: 'Declare a credential configuration so that offers can be created.', href: `${link}?tab=configurations#new-configuration`, action: 'Add a configuration' });
			}
		}
		if (active.length > 0 && apiKeyCount === 0) {
			todos.push({ level: 'warning', title: 'No API key', text: 'Your server needs an API key to create credential offers.', href: `${OPERATOR_ADMIN_UI_PREFIX}/api-keys/new`, action: 'Create an API key' });
		}
		return todos.sort((a, b) => (a.level === b.level ? 0 : a.level === 'danger' ? -1 : 1));
	}
}

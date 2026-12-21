import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import type { Signer } from '@cmts-dev/carmentis-sdk-vc';
import { jwkThumbprint } from '@cmts-dev/carmentis-sdk-vc';
import { Oid4vciProfileEntity } from '../../entities/Oid4vciProfileEntity';
import { Oid4vciCredentialConfigurationEntity } from '../../entities/Oid4vciCredentialConfigurationEntity';
import { Oid4vciProfileKeyEntity } from '../../entities/Oid4vciProfileKeyEntity';
import { Oid4vciIssuedCredentialEntity } from '../../entities/Oid4vciIssuedCredentialEntity';
import { CertificateEntity } from '../../entities/CertificateEntity';
import { CredentialOfferScheme, IssuerDisplay } from '../../types/oid4vci';
import { KeyManagementService } from '../KeyManagementService';
import { CertificateService } from '../CertificateService';
import { CredentialConfigurationDefinition, Oid4vciCredentialSchemaService } from './Oid4vciCredentialSchemaService';

const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,62}$/;

export interface ProfileInput {
	slug: string;
	name: string;
	enabled: boolean;
	privateKeyId: string;
	certificateId?: string | null;
	display: IssuerDisplay[];
	offerScheme: CredentialOfferScheme;
	dpopRequired: boolean;
	walletAttestationRequired: boolean;
	preAuthorizedCodeTtlSeconds: number;
}

/** The signing material of an issuer profile. */
export interface IssuerKey {
	signer: Signer;
	alg: string;
	publicJwk: Record<string, unknown>;
	/** JWK thumbprint, used as `kid` in the published JWKS. */
	kid: string;
	/** `x5c` header (base64 DER, leaf first), when the profile has a certificate. */
	x5c?: string[];
}

/**
 * OpenID4VCI issuer profiles and their credential configurations, as managed from the admin UI.
 */
@Injectable()
export class Oid4vciProfileService {
	constructor(
		private readonly keyManagementService: KeyManagementService,
		private readonly certificateService: CertificateService,
		private readonly schemaService: Oid4vciCredentialSchemaService,
	) {}

	async list(): Promise<Oid4vciProfileEntity[]> {
		return Oid4vciProfileEntity.find({ relations: { credentialConfigurations: true }, order: { createdAt: 'DESC' } });
	}

	async findById(id: string): Promise<Oid4vciProfileEntity> {
		const profile = await Oid4vciProfileEntity.findOne({ where: { id }, relations: { credentialConfigurations: true, certificate: true } });
		if (!profile) throw new NotFoundException('OpenID4VCI profile not found');
		return profile;
	}

	async findBySlug(slug: string): Promise<Oid4vciProfileEntity> {
		const profile = await Oid4vciProfileEntity.findOne({ where: { slug }, relations: { credentialConfigurations: true, certificate: true } });
		if (!profile) throw new NotFoundException('Unknown credential issuer');
		return profile;
	}

	async create(input: ProfileInput): Promise<Oid4vciProfileEntity> {
		const values = await this.validateProfile(input);
		if (await Oid4vciProfileEntity.existsBy({ slug: values.slug })) {
			throw new ConflictException(`A profile already uses the identifier "${values.slug}"`);
		}
		const profile = await Object.assign(new Oid4vciProfileEntity(), values).save();
		await this.getIssuerKey(profile);
		return profile;
	}

	/** Updates a profile. The slug never changes: it is part of the issuer identifier. */
	async update(id: string, input: Omit<ProfileInput, 'slug'>): Promise<Oid4vciProfileEntity> {
		const profile = await this.findById(id);
		const { slug: _slug, ...values } = await this.validateProfile({ ...input, slug: profile.slug });
		Object.assign(profile, values);
		if (values.certificateId === null) profile.certificate = null;
		await profile.save();
		await this.getIssuerKey(await this.findById(id));
		return profile;
	}

	async setEnabled(id: string, enabled: boolean): Promise<void> {
		const profile = await this.findById(id);
		profile.enabled = enabled;
		await profile.save();
	}

	/** Deletes a profile that has never issued a credential; otherwise it can only be disabled. */
	async delete(id: string): Promise<void> {
		const profile = await this.findById(id);
		if (await Oid4vciIssuedCredentialEntity.existsBy({ profileId: id })) {
			throw new ConflictException('This profile has issued credentials: disable it instead, its status lists must stay published.');
		}
		await Oid4vciProfileEntity.delete(profile.id);
	}

	/**
	 * Signing material of a profile. The key is recorded in the key history of the profile, so
	 * that it stays published after a rotation.
	 *
	 * @throws BadRequestException when the certificate of the profile has expired.
	 */
	async getIssuerKey(profile: Oid4vciProfileEntity): Promise<IssuerKey> {
		const key = await this.keyManagementService.findEntity(profile.privateKeyId);
		const signer = await this.keyManagementService.getSigner(key);
		const publicJwk = await signer.getPublicJwk() as Record<string, unknown>;
		const kid = await jwkThumbprint(publicJwk as any);
		const alg = signer.getAlgorithm();
		if (!(await Oid4vciProfileKeyEntity.existsBy({ profileId: profile.id, kid }))) {
			await Oid4vciProfileKeyEntity.create({ profileId: profile.id, kid, alg, publicJwk }).save();
		}
		let x5c: string[] | undefined;
		if (profile.certificateId) {
			const certificate = profile.certificate ?? await this.certificateService.findById(profile.certificateId);
			if (this.certificateService.expiryFlags(certificate).expired) {
				throw new BadRequestException(`The certificate of the profile ${profile.slug} has expired: renew it from the Keys page.`);
			}
			x5c = this.certificateService.toX5c(certificate);
		}
		return { signer, alg, publicJwk, kid, x5c };
	}

	/** Every key the profile has signed with, for the JWKS of its JWT VC Issuer Metadata. */
	async getPublishedKeys(profileId: string): Promise<Record<string, unknown>[]> {
		const keys = await Oid4vciProfileKeyEntity.find({ where: { profileId }, order: { createdAt: 'ASC' } });
		return keys.map(key => ({ ...key.publicJwk, kid: key.kid, alg: key.alg, use: 'sig' }));
	}

	// --- credential configurations ---

	async findConfiguration(profileId: string, id: string): Promise<Oid4vciCredentialConfigurationEntity> {
		const configuration = await Oid4vciCredentialConfigurationEntity.findOneBy({ id, profileId });
		if (!configuration) throw new NotFoundException('Credential configuration not found');
		return configuration;
	}

	async findConfigurationByConfigurationId(profileId: string, configurationId: string): Promise<Oid4vciCredentialConfigurationEntity> {
		const configuration = await Oid4vciCredentialConfigurationEntity.findOneBy({ profileId, configurationId });
		if (!configuration) throw new NotFoundException(`Unknown credential configuration "${configurationId}"`);
		return configuration;
	}

	async hasIssued(configurationId: string): Promise<boolean> {
		return Oid4vciIssuedCredentialEntity.existsBy({ configurationId });
	}

	async createConfiguration(profileId: string, definition: CredentialConfigurationDefinition): Promise<Oid4vciCredentialConfigurationEntity> {
		await this.findById(profileId);
		const values = this.schemaService.validateDefinition(definition);
		if (await Oid4vciCredentialConfigurationEntity.existsBy({ profileId, configurationId: values.configurationId })) {
			throw new ConflictException(`The profile already has a configuration "${values.configurationId}"`);
		}
		return Oid4vciCredentialConfigurationEntity.create({ profileId, enabled: true, ...values }).save();
	}

	/**
	 * Updates a configuration. Once a credential has been issued, its identifier and its vct can
	 * no longer change; the other changes only apply to the next issuances.
	 */
	async updateConfiguration(profileId: string, id: string, definition: CredentialConfigurationDefinition): Promise<Oid4vciCredentialConfigurationEntity> {
		const configuration = await this.findConfiguration(profileId, id);
		const values = this.schemaService.validateDefinition(definition);
		if (await this.hasIssued(id)) {
			if (values.configurationId !== configuration.configurationId || values.vct !== configuration.vct) {
				throw new ConflictException('Credentials have been issued with this configuration: its identifier and its vct cannot change anymore.');
			}
		}
		if (values.configurationId !== configuration.configurationId
			&& await Oid4vciCredentialConfigurationEntity.existsBy({ profileId, configurationId: values.configurationId })) {
			throw new ConflictException(`The profile already has a configuration "${values.configurationId}"`);
		}
		Object.assign(configuration, values);
		return configuration.save();
	}

	async setConfigurationEnabled(profileId: string, id: string, enabled: boolean): Promise<void> {
		const configuration = await this.findConfiguration(profileId, id);
		configuration.enabled = enabled;
		await configuration.save();
	}

	/** Deletes a configuration that has never issued a credential; otherwise it can only be disabled. */
	async deleteConfiguration(profileId: string, id: string): Promise<void> {
		const configuration = await this.findConfiguration(profileId, id);
		if (await this.hasIssued(id)) {
			throw new ConflictException('Credentials have been issued with this configuration: disable it instead.');
		}
		await Oid4vciCredentialConfigurationEntity.delete(configuration.id);
	}

	private async validateProfile(input: ProfileInput): Promise<ProfileInput> {
		const errors: string[] = [];
		const slug = input.slug?.trim().toLowerCase() ?? '';
		if (!SLUG_PATTERN.test(slug)) errors.push('The identifier must be 1 to 63 lowercase letters, digits or "-", starting with a letter or a digit');
		if (!input.name?.trim()) errors.push('The name is required');
		const display = (input.display ?? []).filter(entry => entry.name?.trim());
		if (display.length === 0) errors.push('Give the issuer a display name');
		if (!Object.values(CredentialOfferScheme).includes(input.offerScheme)) errors.push('Unknown offer scheme');
		if (!Number.isInteger(input.preAuthorizedCodeTtlSeconds) || input.preAuthorizedCodeTtlSeconds < 30 || input.preAuthorizedCodeTtlSeconds > 30 * 24 * 3600) {
			errors.push('The offer validity must be between 30 seconds and 30 days');
		}
		if (!input.privateKeyId) errors.push('Choose the signing key');
		if (errors.length > 0) throw new BadRequestException(errors);

		await this.keyManagementService.findEntity(input.privateKeyId);
		let certificateId: string | null = null;
		if (input.certificateId) {
			const certificate = await CertificateEntity.findOneBy({ id: input.certificateId });
			if (!certificate || certificate.privateKeyId !== input.privateKeyId) {
				throw new BadRequestException('The certificate does not certify the chosen key');
			}
			certificateId = certificate.id;
		}
		return { ...input, slug, name: input.name.trim(), display, certificateId };
	}
}

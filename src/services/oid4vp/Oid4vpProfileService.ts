import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { JWK } from 'jose';
import {
	DcqlQueryInspector,
	decodeDidJwk,
	type Signer,
	toPublicJwk,
	X509Certificate,
} from '@cmts-dev/carmentis-sdk-vc';
import { Oid4vpProfileEntity } from '../../entities/Oid4vpProfileEntity';
import { Oid4vpTemplateEntity } from '../../entities/Oid4vpTemplateEntity';
import { Oid4vpTrustedIssuerEntity } from '../../entities/Oid4vpTrustedIssuerEntity';
import { Oid4vpTrustedCaEntity } from '../../entities/Oid4vpTrustedCaEntity';
import { Oid4vpPresentationEntity } from '../../entities/Oid4vpPresentationEntity';
import { Oid4vciProfileEntity } from '../../entities/Oid4vciProfileEntity';
import { PresentationRequestScheme, VerifierDisplay, isDidJwk } from '../../types/oid4vp';
import { KeyManagementService } from '../KeyManagementService';
import { CertificateService } from '../CertificateService';

const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,62}$/;
const TEMPLATE_ID_PATTERN = /^[A-Za-z0-9_.-]{1,64}$/;
/** Credential formats the verifier accepts (HAIP: SD-JWT VC). */
export const SUPPORTED_PRESENTATION_FORMATS = ['dc+sd-jwt'];
export const MIN_REQUEST_TTL_SECONDS = 30;
export const MAX_REQUEST_TTL_SECONDS = 24 * 3600;

export interface VerifierProfileInput {
	slug: string;
	name: string;
	enabled: boolean;
	privateKeyId: string;
	certificateId: string;
	display: VerifierDisplay;
	requestScheme: PresentationRequestScheme;
	requestTtlSeconds: number;
	rejectSuspended: boolean;
	rejectUnavailableStatus: boolean;
	allowedRedirectUris: string[];
}

export interface TrustSettingsInput {
	trustAnyIssuer: boolean;
	trustedLocalIssuerIds: string[];
}

export interface TemplateInput {
	templateId: string;
	name: string;
	description?: string;
	dcqlQuery: unknown;
	enabled?: boolean;
}

export interface TrustedIssuerInput {
	issuer: string;
	label?: string;
	/** JWK (JSON) or did:jwk. */
	pinnedKey?: string;
	pinnedCertificatePem?: string;
}

/** What a verifier profile signs its requests with. */
export interface VerifierIdentity {
	signer: Signer;
	alg: string;
	/** Certificate chain (base64 DER, leaf first), sent in the `x5c` header. */
	x5c: string[];
	/** `x509_hash:<base64url SHA-256 of the leaf certificate>`. */
	clientId: string;
}

/**
 * OpenID4VP verifier profiles, their presentation templates and their trust settings, as
 * managed from the admin UI.
 */
@Injectable()
export class Oid4vpProfileService {
	constructor(
		private readonly keyManagementService: KeyManagementService,
		private readonly certificateService: CertificateService,
	) {}

	async list(): Promise<Oid4vpProfileEntity[]> {
		return Oid4vpProfileEntity.find({ relations: { templates: true }, order: { createdAt: 'DESC' } });
	}

	async findById(id: string): Promise<Oid4vpProfileEntity> {
		const profile = await Oid4vpProfileEntity.findOne({
			where: { id },
			relations: { templates: true, certificate: true, trustedIssuers: true, trustedCas: true },
		});
		if (!profile) throw new NotFoundException('OpenID4VP verifier profile not found');
		return profile;
	}

	async findBySlug(slug: string): Promise<Oid4vpProfileEntity> {
		const profile = await Oid4vpProfileEntity.findOne({
			where: { slug },
			relations: { templates: true, certificate: true, trustedIssuers: true, trustedCas: true },
		});
		if (!profile) throw new NotFoundException('Unknown verifier');
		return profile;
	}

	/** Finds a profile by id or slug, as given in the API paths. */
	async findByReference(reference: string): Promise<Oid4vpProfileEntity> {
		const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(reference);
		return isUuid ? this.findById(reference) : this.findBySlug(reference);
	}

	async create(input: VerifierProfileInput): Promise<Oid4vpProfileEntity> {
		const values = await this.validateProfile(input);
		if (await Oid4vpProfileEntity.existsBy({ slug: values.slug })) {
			throw new ConflictException(`A verifier already uses the identifier "${values.slug}"`);
		}
		const profile = await Object.assign(new Oid4vpProfileEntity(), {
			...values,
			trustAnyIssuer: false,
			trustedLocalIssuerIds: [],
		}).save();
		await this.getVerifierIdentity(await this.findById(profile.id));
		return profile;
	}

	/** Updates a profile. The slug never changes: it is part of the URLs given to the wallets. */
	async update(id: string, input: Omit<VerifierProfileInput, 'slug'>): Promise<Oid4vpProfileEntity> {
		const profile = await this.findById(id);
		const { slug: _slug, ...values } = await this.validateProfile({ ...input, slug: profile.slug });
		// Enabling is done with setEnabled: an edit keeps the current state.
		Object.assign(profile, { ...values, enabled: profile.enabled });
		profile.certificate = undefined as any;
		await profile.save();
		await this.getVerifierIdentity(await this.findById(id));
		return profile;
	}

	async updateTrust(id: string, input: TrustSettingsInput): Promise<void> {
		const profile = await this.findById(id);
		const localIds = [...new Set(input.trustedLocalIssuerIds.filter(Boolean))];
		if (localIds.length > 0) {
			const found = await Oid4vciProfileEntity.count({ where: localIds.map(localId => ({ id: localId })) });
			if (found !== localIds.length) throw new BadRequestException('Unknown issuer profile');
		}
		profile.trustAnyIssuer = input.trustAnyIssuer;
		profile.trustedLocalIssuerIds = localIds;
		await profile.save();
	}

	async setEnabled(id: string, enabled: boolean): Promise<void> {
		const profile = await this.findById(id);
		profile.enabled = enabled;
		await profile.save();
	}

	/** Deletes a profile with its templates, trust entries and presentations. */
	async delete(id: string): Promise<void> {
		const profile = await this.findById(id);
		await Oid4vpPresentationEntity.delete({ profileId: profile.id });
		await Oid4vpProfileEntity.delete(profile.id);
	}

	/**
	 * Signing material of a profile.
	 *
	 * @throws BadRequestException when the certificate has expired.
	 */
	async getVerifierIdentity(profile: Oid4vpProfileEntity): Promise<VerifierIdentity> {
		const key = await this.keyManagementService.findEntity(profile.privateKeyId);
		const signer = await this.keyManagementService.getSigner(key);
		const certificate = profile.certificate ?? await this.certificateService.findById(profile.certificateId);
		if (this.certificateService.expiryFlags(certificate).expired) {
			throw new BadRequestException(`The certificate of the verifier ${profile.slug} has expired: renew it from the Keys page.`);
		}
		const x5c = this.certificateService.toX5c(certificate);
		return { signer, alg: signer.getAlgorithm(), x5c, clientId: x509HashClientId(x5c[0]) };
	}

	// --- templates ---

	async findTemplate(profileId: string, id: string): Promise<Oid4vpTemplateEntity> {
		const template = await Oid4vpTemplateEntity.findOneBy({ id, profileId });
		if (!template) throw new NotFoundException('Presentation template not found');
		return template;
	}

	async findTemplateByTemplateId(profileId: string, templateId: string): Promise<Oid4vpTemplateEntity> {
		const template = await Oid4vpTemplateEntity.findOneBy({ templateId, profileId });
		if (!template) throw new NotFoundException(`Unknown presentation template "${templateId}"`);
		return template;
	}

	async createTemplate(profileId: string, input: TemplateInput): Promise<Oid4vpTemplateEntity> {
		await this.findById(profileId);
		const values = this.validateTemplate(input);
		if (await Oid4vpTemplateEntity.existsBy({ profileId, templateId: values.templateId })) {
			throw new ConflictException(`A template already uses the identifier "${values.templateId}"`);
		}
		return Object.assign(new Oid4vpTemplateEntity(), { ...values, profileId }).save();
	}

	async updateTemplate(profileId: string, id: string, input: TemplateInput): Promise<Oid4vpTemplateEntity> {
		const template = await this.findTemplate(profileId, id);
		const values = this.validateTemplate(input);
		if (values.templateId !== template.templateId && await Oid4vpTemplateEntity.existsBy({ profileId, templateId: values.templateId })) {
			throw new ConflictException(`A template already uses the identifier "${values.templateId}"`);
		}
		Object.assign(template, { ...values, enabled: input.enabled ?? template.enabled });
		return template.save();
	}

	async setTemplateEnabled(profileId: string, id: string, enabled: boolean): Promise<void> {
		const template = await this.findTemplate(profileId, id);
		template.enabled = enabled;
		await template.save();
	}

	async deleteTemplate(profileId: string, id: string): Promise<void> {
		const template = await this.findTemplate(profileId, id);
		await Oid4vpTemplateEntity.delete(template.id);
	}

	// --- trust ---

	async addTrustedIssuer(profileId: string, input: TrustedIssuerInput): Promise<Oid4vpTrustedIssuerEntity> {
		await this.findById(profileId);
		const issuer = input.issuer?.trim() ?? '';
		if (!isHttpsUrl(issuer) && !isDidJwk(issuer)) {
			throw new BadRequestException('The issuer identifier must be an https URL or a did:jwk, as found in the "iss" claim of its credentials');
		}
		let pinnedJwk: Record<string, unknown> | null = null;
		if (input.pinnedKey?.trim()) pinnedJwk = parsePublicKey(input.pinnedKey.trim()) as Record<string, unknown>;
		let pinnedCertificatePem: string | null = null;
		if (input.pinnedCertificatePem?.trim()) {
			try {
				pinnedCertificatePem = X509Certificate.parse(input.pinnedCertificatePem.trim()).toPem();
			} catch {
				throw new BadRequestException('The pinned certificate is not a valid PEM certificate');
			}
		}
		return Object.assign(new Oid4vpTrustedIssuerEntity(), {
			profileId,
			issuer,
			label: input.label?.trim() || null,
			pinnedJwk,
			pinnedCertificatePem,
		}).save();
	}

	async deleteTrustedIssuer(profileId: string, id: string): Promise<void> {
		const result = await Oid4vpTrustedIssuerEntity.delete({ id, profileId });
		if (!result.affected) throw new NotFoundException('Trusted issuer not found');
	}

	/** Adds the certification authorities of a PEM bundle (one entry per certificate). */
	async addTrustedCas(profileId: string, pem: string, label?: string): Promise<Oid4vpTrustedCaEntity[]> {
		await this.findById(profileId);
		let certificates: X509Certificate[];
		try {
			certificates = X509Certificate.parseChain(pem ?? '');
		} catch {
			throw new BadRequestException('Invalid PEM certificate');
		}
		if (certificates.length === 0) throw new BadRequestException('No certificate found in the PEM text');
		const created: Oid4vpTrustedCaEntity[] = [];
		for (const certificate of certificates) {
			if (certificate.isCertificateAuthority() === false) {
				throw new BadRequestException(`${certificate.getSubject()} is not a certification authority. To trust a single issuer certificate, add the issuer to the trusted issuers and pin this certificate.`);
			}
			const sha256Fingerprint = await certificate.getSha256Fingerprint();
			if (await Oid4vpTrustedCaEntity.existsBy({ profileId, sha256Fingerprint })) continue;
			created.push(await Object.assign(new Oid4vpTrustedCaEntity(), {
				profileId,
				label: label?.trim() || null,
				pem: certificate.toPem(),
				subject: certificate.getSubject(),
				notAfter: certificate.getNotAfter(),
				sha256Fingerprint,
			}).save());
		}
		return created;
	}

	async deleteTrustedCa(profileId: string, id: string): Promise<void> {
		const result = await Oid4vpTrustedCaEntity.delete({ id, profileId });
		if (!result.affected) throw new NotFoundException('Certification authority not found');
	}

	/** Validates a DCQL query: syntax, supported formats, holder binding. Returns it as JSON. */
	validateDcqlQuery(input: unknown): Record<string, unknown> {
		let json: unknown = input;
		if (typeof input === 'string') {
			try {
				json = JSON.parse(input);
			} catch {
				throw new BadRequestException('The DCQL query is not valid JSON');
			}
		}
		let parsed: ReturnType<typeof DcqlQueryInspector.parse>;
		try {
			parsed = DcqlQueryInspector.parse(json);
		} catch (error) {
			throw new BadRequestException(`Invalid DCQL query: ${error instanceof Error ? error.message : String(error)}`);
		}
		for (const credential of parsed.credentials) {
			if (!SUPPORTED_PRESENTATION_FORMATS.includes(credential.format)) {
				throw new BadRequestException(`Unsupported credential format "${credential.format}" in query "${credential.id}": only ${SUPPORTED_PRESENTATION_FORMATS.join(', ')} is supported`);
			}
			if ((credential as { require_cryptographic_holder_binding?: boolean }).require_cryptographic_holder_binding === false) {
				throw new BadRequestException(`Query "${credential.id}": the credentials must be bound to the holder key`);
			}
		}
		return json as Record<string, unknown>;
	}

	private validateTemplate(input: TemplateInput) {
		const templateId = input.templateId?.trim() ?? '';
		if (!TEMPLATE_ID_PATTERN.test(templateId)) {
			throw new BadRequestException('The template identifier must be 1 to 64 letters, digits, ".", "_" or "-"');
		}
		const name = input.name?.trim() ?? '';
		if (!name) throw new BadRequestException('The template needs a name');
		return {
			templateId,
			name,
			description: input.description?.trim() || null,
			dcqlQuery: this.validateDcqlQuery(input.dcqlQuery),
			enabled: input.enabled ?? true,
		};
	}

	private async validateProfile(input: VerifierProfileInput): Promise<VerifierProfileInput> {
		const errors: string[] = [];
		const slug = input.slug?.trim().toLowerCase() ?? '';
		if (!SLUG_PATTERN.test(slug)) errors.push('The identifier must be 1 to 63 lowercase letters, digits or "-", starting with a letter or a digit');
		const name = input.name?.trim() ?? '';
		if (!name) errors.push('The name is required');
		const displayName = input.display?.name?.trim() || name;
		const logoUri = input.display?.logoUri?.trim() || undefined;
		if (logoUri && !isHttpsUrl(logoUri)) errors.push('The logo URL must be an https URL');
		if (!Object.values(PresentationRequestScheme).includes(input.requestScheme)) errors.push('Unknown request link scheme');
		if (!Number.isInteger(input.requestTtlSeconds) || input.requestTtlSeconds < MIN_REQUEST_TTL_SECONDS || input.requestTtlSeconds > MAX_REQUEST_TTL_SECONDS) {
			errors.push(`The request lifetime must be between ${MIN_REQUEST_TTL_SECONDS} and ${MAX_REQUEST_TTL_SECONDS} seconds`);
		}
		const allowedRedirectUris = [...new Set((input.allowedRedirectUris ?? []).map(uri => uri.trim()).filter(Boolean))];
		for (const uri of allowedRedirectUris) {
			if (!isHttpUrl(uri)) errors.push(`Invalid redirect URL: ${uri}`);
		}
		if (!input.privateKeyId) errors.push('Choose the signing key');
		if (!input.certificateId) errors.push('Choose the certificate of the key: HAIP verifiers sign their requests with a certificate');
		if (errors.length > 0) throw new BadRequestException(errors);

		await this.keyManagementService.findEntity(input.privateKeyId);
		const certificate = await this.certificateService.findById(input.certificateId).catch(() => undefined);
		if (!certificate || certificate.privateKeyId !== input.privateKeyId) {
			throw new BadRequestException('The certificate does not belong to the selected key');
		}
		if (this.certificateService.expiryFlags(certificate).expired) {
			throw new BadRequestException('The selected certificate has expired');
		}
		return {
			...input,
			slug,
			name,
			display: { name: displayName, ...(logoUri && { logoUri }) },
			allowedRedirectUris,
		};
	}
}

/** `client_id` of a verifier identified by its certificate (OpenID4VP `x509_hash` prefix). */
export function x509HashClientId(leafCertificateBase64: string): string {
	return `x509_hash:${createHash('sha256').update(Buffer.from(leafCertificateBase64, 'base64')).digest('base64url')}`;
}

/** Parses a public key given as a JWK (object or JSON) or as a did:jwk. Private keys are refused. */
export function parsePublicKey(input: unknown): JWK {
	let jwk: unknown = input;
	if (typeof input === 'string') {
		const value = input.trim();
		if (isDidJwk(value)) {
			try {
				jwk = decodeDidJwk(value.split('#')[0]);
			} catch {
				throw new BadRequestException('Invalid did:jwk');
			}
		} else {
			try {
				jwk = JSON.parse(value);
			} catch {
				throw new BadRequestException('The public key must be a JWK or a did:jwk');
			}
		}
	}
	if (typeof jwk !== 'object' || jwk === null || typeof (jwk as JWK).kty !== 'string') {
		throw new BadRequestException('The public key must be a JWK or a did:jwk');
	}
	if ('d' in (jwk as object) || 'priv' in (jwk as object)) {
		throw new BadRequestException('A private key was given: only the public key is expected');
	}
	return toPublicJwk(jwk as JWK);
}

function isHttpsUrl(value: string): boolean {
	try {
		return new URL(value).protocol === 'https:';
	} catch {
		return false;
	}
}

function isHttpUrl(value: string): boolean {
	try {
		const url = new URL(value);
		return url.protocol === 'https:' || url.protocol === 'http:';
	} catch {
		return false;
	}
}

import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { certificateChainMatchesKey, X509Certificate, x5cToPem } from '@cmts-dev/carmentis-sdk-vc';
import { CertificateEntity, CertificateSource } from '../entities/CertificateEntity';
import { Oid4vciProfileEntity } from '../entities/Oid4vciProfileEntity';
import { Oid4vpProfileEntity } from '../entities/Oid4vpProfileEntity';
import { PrivateKeyEntity } from '../entities/PrivateKeyEntity';
import { KeyManagementService } from './KeyManagementService';

/** A certificate expiring within this delay is flagged in the admin UI. */
export const CERTIFICATE_EXPIRY_WARNING_DAYS = 30;

/** Largest PEM bundle accepted on import. */
const MAX_PEM_LENGTH = 200_000;

export interface SelfSignedCertificateRequest {
	commonName: string;
	organization?: string;
	country?: string;
	dnsNames: string[];
	uris: string[];
	validityDays: number;
}

/**
 * X.509 certificates of the operator keys, sent as `x5c` header by the OpenID4VCI issuers.
 * Certificates are either imported (e.g. issued by a CA) or self-signed by the key itself.
 */
@Injectable()
export class CertificateService {
	constructor(private readonly keyManagementService: KeyManagementService) {}

	async listForKey(privateKeyId: string): Promise<(CertificateEntity & { expiringSoon: boolean; expired: boolean; usedBy: number })[]> {
		const certificates = await CertificateEntity.find({ where: { privateKeyId }, order: { createdAt: 'DESC' } });
		return Promise.all(certificates.map(async certificate => ({
			...certificate,
			...this.expiryFlags(certificate),
			usedBy: await this.countUsers(certificate.id),
		})) as any);
	}

	async findById(id: string): Promise<CertificateEntity> {
		const certificate = await CertificateEntity.findOneBy({ id });
		if (!certificate) throw new NotFoundException('Certificate not found');
		return certificate;
	}

	expiryFlags(certificate: Pick<CertificateEntity, 'notAfter'>): { expiringSoon: boolean; expired: boolean } {
		const now = Date.now();
		const notAfter = new Date(certificate.notAfter).getTime();
		return {
			expired: notAfter < now,
			expiringSoon: notAfter >= now && notAfter < now + CERTIFICATE_EXPIRY_WARNING_DAYS * 24 * 3600 * 1000,
		};
	}

	/** `x5c` header value of a certificate: base64 DER, the leaf first. */
	toX5c(certificate: CertificateEntity): string[] {
		return X509Certificate.parseChain(certificate.pemChain).map(c => c.toX5c());
	}

	/** Imports a PEM chain (leaf first) after checking that its leaf certifies the key. */
	async importChain(privateKeyId: string, pem: string): Promise<CertificateEntity> {
		if (!pem?.trim()) throw new BadRequestException('Paste the PEM certificate chain');
		if (pem.length > MAX_PEM_LENGTH) throw new BadRequestException('The certificate chain is too large');
		const key = await this.keyManagementService.findEntity(privateKeyId);
		let chain: X509Certificate[];
		try {
			chain = X509Certificate.parseChain(pem);
		} catch (error) {
			throw new BadRequestException(`Invalid certificate chain: ${error instanceof Error ? error.message : error}`);
		}
		const publicJwk = await this.getPublicJwk(key);
		if (!(await certificateChainMatchesKey(chain.map(c => c.toX5c()), publicJwk as any))) {
			throw new BadRequestException(
				'The certificate chain does not match this key: the leaf certificate must certify the key, and each certificate must be signed by the next one.',
			);
		}
		return this.save(key, chain, CertificateSource.IMPORTED);
	}

	/** Creates a self-signed certificate, signed by the key itself (any algorithm, KMS keys included). */
	async createSelfSigned(privateKeyId: string, request: SelfSignedCertificateRequest): Promise<CertificateEntity> {
		if (!request.commonName?.trim()) throw new BadRequestException('The common name is required');
		if (!Number.isInteger(request.validityDays) || request.validityDays < 1 || request.validityDays > 3650) {
			throw new BadRequestException('The validity must be between 1 and 3650 days');
		}
		const key = await this.keyManagementService.findEntity(privateKeyId);
		const signer = await this.keyManagementService.getSigner(key);
		const notBefore = new Date(Date.now() - 60_000);
		let certificate: X509Certificate;
		try {
			certificate = await X509Certificate.createSelfSigned({
				signer,
				subject: {
					commonName: request.commonName.trim(),
					organization: request.organization?.trim() || undefined,
					country: request.country?.trim().toUpperCase() || undefined,
				},
				subjectAltNames: { dns: request.dnsNames, uri: request.uris },
				notBefore,
				notAfter: new Date(notBefore.getTime() + request.validityDays * 24 * 3600 * 1000),
			});
		} catch (error) {
			throw new BadRequestException(`Cannot create the certificate: ${error instanceof Error ? error.message : error}`);
		}
		return this.save(key, [certificate], CertificateSource.SELF_SIGNED);
	}

	/** Deletes a certificate no profile uses. */
	async delete(id: string): Promise<void> {
		const certificate = await this.findById(id);
		const usedBy = await this.countUsers(id);
		if (usedBy > 0) {
			throw new ConflictException(`Cannot delete this certificate: ${usedBy} issuer(s) or verifier(s) use it.`);
		}
		await CertificateEntity.delete(certificate.id);
	}

	/** Issuers and verifiers using a certificate. */
	private async countUsers(id: string): Promise<number> {
		const [issuers, verifiers] = await Promise.all([
			Oid4vciProfileEntity.count({ where: { certificateId: id } }),
			Oid4vpProfileEntity.count({ where: { certificateId: id } }),
		]);
		return issuers + verifiers;
	}

	private async getPublicJwk(key: PrivateKeyEntity) {
		const signer = await this.keyManagementService.getSigner(key);
		return signer.getPublicJwk();
	}

	private async save(key: PrivateKeyEntity, chain: X509Certificate[], source: CertificateSource): Promise<CertificateEntity> {
		const leaf = chain[0];
		return CertificateEntity.create({
			privateKeyId: key.id,
			pemChain: x5cToPem(chain.map(c => c.toX5c())),
			subject: leaf.getSubject(),
			subjectAltNames: leaf.getSubjectAltNames(),
			notBefore: leaf.getNotBefore(),
			notAfter: leaf.getNotAfter(),
			sha256Fingerprint: await leaf.getSha256Fingerprint(),
			source,
		}).save();
	}
}

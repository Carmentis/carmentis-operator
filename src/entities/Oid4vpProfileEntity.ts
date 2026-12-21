import {
	BaseEntity,
	Column,
	CreateDateColumn,
	Entity,
	JoinColumn,
	ManyToOne,
	OneToMany,
	PrimaryGeneratedColumn,
	UpdateDateColumn,
} from 'typeorm';
import { PrivateKeyEntity } from './PrivateKeyEntity';
import { CertificateEntity } from './CertificateEntity';
import { PresentationRequestScheme, VerifierDisplay } from '../types/oid4vp';
import { Oid4vpTemplateEntity } from './Oid4vpTemplateEntity';
import { Oid4vpTrustedIssuerEntity } from './Oid4vpTrustedIssuerEntity';
import { Oid4vpTrustedCaEntity } from './Oid4vpTrustedCaEntity';

/**
 * An OpenID4VP verifier hosted by the operator. Wallets see it under the name and the X.509
 * certificate of the profile: its requests are signed (`x509_hash` client identifier) and the
 * responses are encrypted to it, as HAIP requires.
 */
@Entity('oid4vp_profile')
export class Oid4vpProfileEntity extends BaseEntity {
	@PrimaryGeneratedColumn('uuid')
	id: string;

	/** Path segment of the verifier endpoints (`<public_url>/oid4vp/<slug>`). */
	@Column({ unique: true })
	slug: string;

	@Column()
	name: string;

	/** A disabled profile refuses new presentation requests. */
	@Column({ default: true })
	enabled: boolean;

	/** Key signing the request objects. */
	@ManyToOne(() => PrivateKeyEntity, { onDelete: 'RESTRICT' })
	@JoinColumn({ name: 'privateKeyId' })
	privateKey: PrivateKeyEntity;

	@Column()
	privateKeyId: string;

	/** Certificate of the key, sent in `x5c`: its hash is the `client_id` of the verifier. */
	@ManyToOne(() => CertificateEntity, { onDelete: 'RESTRICT' })
	@JoinColumn({ name: 'certificateId' })
	certificate: CertificateEntity;

	@Column()
	certificateId: string;

	@Column({ type: 'simple-json' })
	display: VerifierDisplay;

	@Column({ type: 'varchar', default: PresentationRequestScheme.OPENID4VP })
	requestScheme: PresentationRequestScheme;

	/** Default lifetime of the presentation requests, in seconds. */
	@Column({ default: 300 })
	requestTtlSeconds: number;

	/** Accepts any issuer whose signature verifies. */
	@Column({ default: false })
	trustAnyIssuer: boolean;

	/** Issuer profiles of this operator trusted by the verifier. */
	@Column({ type: 'simple-json' })
	trustedLocalIssuerIds: string[];

	/** Whether a suspended credential is rejected. */
	@Column({ default: true })
	rejectSuspended: boolean;

	/** Whether a credential is rejected when its status list cannot be checked (fail closed). */
	@Column({ default: true })
	rejectUnavailableStatus: boolean;

	/** URLs (exact, or prefixes ending with `/`) the wallets may send the user back to. */
	@Column({ type: 'simple-json' })
	allowedRedirectUris: string[];

	@OneToMany(() => Oid4vpTemplateEntity, template => template.profile)
	templates: Oid4vpTemplateEntity[];

	@OneToMany(() => Oid4vpTrustedIssuerEntity, issuer => issuer.profile)
	trustedIssuers: Oid4vpTrustedIssuerEntity[];

	@OneToMany(() => Oid4vpTrustedCaEntity, authority => authority.profile)
	trustedCas: Oid4vpTrustedCaEntity[];

	@CreateDateColumn()
	createdAt: Date;

	@UpdateDateColumn()
	updatedAt: Date;
}

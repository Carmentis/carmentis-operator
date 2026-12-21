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
import { CredentialOfferScheme, IssuerDisplay } from '../types/oid4vci';
import { Oid4vciCredentialConfigurationEntity } from './Oid4vciCredentialConfigurationEntity';

/**
 * An OpenID4VCI credential issuer hosted by the operator. Each profile is a distinct issuer,
 * identified by `<public_url>/oid4vci/<slug>`, with its own signing key, metadata and
 * credential configurations.
 */
@Entity('oid4vci_profile')
export class Oid4vciProfileEntity extends BaseEntity {
	@PrimaryGeneratedColumn('uuid')
	id: string;

	/** Path segment of the issuer identifier. Never changes: it is part of the issued credentials. */
	@Column({ unique: true })
	slug: string;

	@Column()
	name: string;

	/** A disabled profile refuses new offers but keeps serving its metadata and status lists. */
	@Column({ default: true })
	enabled: boolean;

	@ManyToOne(() => PrivateKeyEntity, { onDelete: 'RESTRICT' })
	@JoinColumn({ name: 'privateKeyId' })
	privateKey: PrivateKeyEntity;

	@Column()
	privateKeyId: string;

	/** Certificate sent as `x5c` header: without it the profile is not HAIP compliant. */
	@ManyToOne(() => CertificateEntity, { nullable: true, onDelete: 'SET NULL' })
	@JoinColumn({ name: 'certificateId' })
	certificate?: CertificateEntity | null;

	@Column({ nullable: true })
	certificateId?: string | null;

	@Column({ type: 'simple-json' })
	display: IssuerDisplay[];

	@Column({ type: 'varchar', default: CredentialOfferScheme.OPENID_CREDENTIAL_OFFER })
	offerScheme: CredentialOfferScheme;

	/** Whether access tokens must be bound to a DPoP key (HAIP). */
	@Column({ default: true })
	dpopRequired: boolean;

	/** Whether the token request must carry an OAuth client attestation (HAIP wallet attestation). */
	@Column({ default: false })
	walletAttestationRequired: boolean;

	/** Validity of the pre-authorized codes of the offers, in seconds. */
	@Column({ default: 600 })
	preAuthorizedCodeTtlSeconds: number;

	@OneToMany(() => Oid4vciCredentialConfigurationEntity, configuration => configuration.profile)
	credentialConfigurations: Oid4vciCredentialConfigurationEntity[];

	@CreateDateColumn()
	createdAt: Date;

	@UpdateDateColumn()
	updatedAt: Date;
}

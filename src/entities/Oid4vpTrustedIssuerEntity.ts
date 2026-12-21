import { BaseEntity, Column, CreateDateColumn, Entity, JoinColumn, ManyToOne, PrimaryGeneratedColumn } from 'typeorm';
import { Oid4vpProfileEntity } from './Oid4vpProfileEntity';

/**
 * An external issuer trusted by a verifier profile, identified by its `iss` (https URL or
 * did:jwk), optionally pinned to a key or to a certificate.
 */
@Entity('oid4vp_trusted_issuer')
export class Oid4vpTrustedIssuerEntity extends BaseEntity {
	@PrimaryGeneratedColumn('uuid')
	id: string;

	@ManyToOne(() => Oid4vpProfileEntity, profile => profile.trustedIssuers, { onDelete: 'CASCADE' })
	@JoinColumn({ name: 'profileId' })
	profile: Oid4vpProfileEntity;

	@Column()
	profileId: string;

	/** Issuer identifier, as found in the `iss` claim of the credentials. */
	@Column()
	issuer: string;

	@Column({ nullable: true })
	label?: string | null;

	/** Only credentials signed by this key are accepted. */
	@Column({ type: 'simple-json', nullable: true })
	pinnedJwk?: Record<string, unknown> | null;

	/** Only credentials whose x5c chain leads to this certificate are accepted (PEM). */
	@Column({ type: 'text', nullable: true })
	pinnedCertificatePem?: string | null;

	@CreateDateColumn()
	createdAt: Date;
}

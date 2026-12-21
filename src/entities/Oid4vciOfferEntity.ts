import {
	BaseEntity,
	Column,
	CreateDateColumn,
	Entity,
	JoinColumn,
	ManyToOne,
	PrimaryGeneratedColumn,
	UpdateDateColumn,
} from 'typeorm';
import { Oid4vciProfileEntity } from './Oid4vciProfileEntity';
import { Oid4vciCredentialConfigurationEntity } from './Oid4vciCredentialConfigurationEntity';
import { CredentialOfferState } from '../types/oid4vci';

/**
 * A credential offer created by a third party through the API (pre-authorized code flow).
 *
 * The claims are kept until the credential is issued or the offer expires, then purged. Only
 * hashes of the pre-authorized code and of the transaction code are stored.
 */
@Entity('oid4vci_offer')
export class Oid4vciOfferEntity extends BaseEntity {
	@PrimaryGeneratedColumn('uuid')
	id: string;

	@ManyToOne(() => Oid4vciProfileEntity, { onDelete: 'CASCADE' })
	@JoinColumn({ name: 'profileId' })
	profile: Oid4vciProfileEntity;

	@Column()
	profileId: string;

	@ManyToOne(() => Oid4vciCredentialConfigurationEntity, { onDelete: 'CASCADE' })
	@JoinColumn({ name: 'configurationId' })
	configuration: Oid4vciCredentialConfigurationEntity;

	@Column()
	configurationId: string;

	/** Claims of the credential to issue; `null` once purged. */
	@Column({ type: 'simple-json', nullable: true })
	claims?: Record<string, unknown> | null;

	/** Free reference of the third party (e.g. its user id). */
	@Column({ nullable: true })
	externalReference?: string | null;

	/** SHA-256 (base64url) of the pre-authorized code. */
	@Column({ unique: true })
	preAuthorizedCodeHash: string;

	/** SHA-256 (base64url) of the transaction code, when one is required. */
	@Column({ nullable: true })
	txCodeHash?: string | null;

	@Column({ nullable: true })
	txCodeLength?: number | null;

	/** Wrong transaction codes received: the offer is invalidated after a few of them. */
	@Column({ default: 0 })
	failedTxCodeAttempts: number;

	/** Expiration of the pre-authorized code. */
	@Column()
	expiresAt: Date;

	/** Requested expiration of the credential; the configuration default applies otherwise. */
	@Column({ nullable: true })
	validUntil?: Date | null;

	@Column({ type: 'varchar', default: CredentialOfferState.CREATED })
	state: CredentialOfferState;

	/** Identifier of the access token issued for the offer (`jti`). */
	@Column({ nullable: true })
	accessTokenId?: string | null;

	/** The issued credential, once the offer has been redeemed. */
	@Column({ nullable: true })
	issuedCredentialId?: string | null;

	@CreateDateColumn()
	createdAt: Date;

	@UpdateDateColumn()
	updatedAt: Date;
}

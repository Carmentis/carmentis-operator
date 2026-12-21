import { BaseEntity, Column, CreateDateColumn, Entity, Index, JoinColumn, ManyToOne, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';
import { EncryptedColumn } from '../decorators/EncryptionDecorator';
import { Oid4vpProfileEntity } from './Oid4vpProfileEntity';
import { Oid4vpTemplateEntity } from './Oid4vpTemplateEntity';
import { PresentationError, PresentationStatus, PresentedCredential } from '../types/oid4vp';

/**
 * A presentation request created by a third party, and its outcome. The disclosed claims are
 * stored encrypted with the database key, until the presentation is deleted.
 */
@Entity('oid4vp_presentation')
@Index(['profileId', 'externalReference'])
export class Oid4vpPresentationEntity extends BaseEntity {
	@PrimaryGeneratedColumn('uuid')
	id: string;

	@ManyToOne(() => Oid4vpProfileEntity, { onDelete: 'CASCADE' })
	@JoinColumn({ name: 'profileId' })
	profile: Oid4vpProfileEntity;

	@Column()
	profileId: string;

	@ManyToOne(() => Oid4vpTemplateEntity, { nullable: true, onDelete: 'SET NULL' })
	@JoinColumn({ name: 'templateId' })
	template?: Oid4vpTemplateEntity | null;

	@Column({ nullable: true })
	templateId?: string | null;

	@Column({ type: 'simple-json' })
	dcqlQuery: Record<string, unknown>;

	@Column({ nullable: true })
	externalReference?: string | null;

	@Column()
	nonce: string;

	/** Echoed by the wallet in its response. */
	@Column()
	state: string;

	/** Holder key the credentials must be bound to, given by the third party. */
	@Column({ type: 'simple-json', nullable: true })
	expectedHolderJwk?: Record<string, unknown> | null;

	/** Where the wallet sends the user back after answering (same-device flows). */
	@Column({ type: 'text', nullable: true })
	redirectUri?: string | null;

	/** Appended to the redirect URI: lets the third party check it is its own user coming back. */
	@Column({ nullable: true })
	responseCode?: string | null;

	/** Private key the wallet encrypts its response to; deleted once the request is closed. */
	@EncryptedColumn({ nullable: true })
	encryptionPrivateJwk?: Record<string, unknown> | null;

	@Column({ type: 'varchar', default: PresentationStatus.AWAITING })
	status: PresentationStatus;

	@Column({ nullable: true })
	rejectionReason?: string | null;

	@Column({ type: 'simple-json', nullable: true })
	errors?: PresentationError[] | null;

	@Column()
	expiresAt: Date;

	/** When the wallet fetched the request object. */
	@Column({ nullable: true })
	requestFetchedAt?: Date | null;

	/** When the wallet answered. */
	@Column({ nullable: true })
	submittedAt?: Date | null;

	/** When the answer was verified. */
	@Column({ nullable: true })
	validatedAt?: Date | null;

	/** Thumbprint of the holder key, to find the presentations of a holder. */
	@Column({ nullable: true })
	holderThumbprint?: string | null;

	/** Verified credentials and their claims, encrypted. */
	@EncryptedColumn({ nullable: true })
	credentials?: PresentedCredential[] | null;

	@CreateDateColumn()
	createdAt: Date;

	@UpdateDateColumn()
	updatedAt: Date;
}

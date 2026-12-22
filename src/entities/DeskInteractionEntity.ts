import { BaseEntity, Column, CreateDateColumn, Entity, Index, JoinColumn, ManyToOne, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';
import { EncryptedColumn } from '../decorators/EncryptionDecorator';
import { DeskClientEntity } from './DeskClientEntity';
import { DeskInteractionStatus } from '../types/desk';

/**
 * An interaction with the Carmentis Desk of a user (authentication, JSON signature…), requested
 * by a client and answered on a page served by the operator. The request (which may hold
 * personal data to sign) and the result are stored encrypted with the database key.
 */
@Entity('desk_interaction')
@Index(['clientId', 'externalReference'])
export class DeskInteractionEntity extends BaseEntity {
	@PrimaryGeneratedColumn('uuid')
	id: string;

	@ManyToOne(() => DeskClientEntity, { onDelete: 'CASCADE' })
	@JoinColumn({ name: 'clientId' })
	client: DeskClientEntity;

	@Column()
	clientId: string;

	/** Type of interaction, i.e. the handler in charge of it (see `DeskInteractionType`). */
	@Column()
	type: string;

	/** Request of the client, as validated by the handler. */
	@EncryptedColumn()
	request: Record<string, unknown>;

	/** Single-use random value bound into what Carmentis Desk signs. */
	@Column({ unique: true })
	challenge: string;

	@Column({ nullable: true })
	externalReference?: string | null;

	/** Where the user is sent back once the interaction is closed. */
	@Column({ type: 'text', nullable: true })
	redirectUri?: string | null;

	/** Appended to the redirect URI: lets the client check it is its own user coming back. */
	@Column({ nullable: true })
	responseCode?: string | null;

	@Column({ type: 'varchar', default: DeskInteractionStatus.AWAITING })
	status: DeskInteractionStatus;

	@Column({ nullable: true })
	rejectionReason?: string | null;

	@Column({ type: 'text', nullable: true })
	rejectionDetails?: string | null;

	@Column()
	expiresAt: Date;

	/** When the page of the interaction was first opened. */
	@Column({ nullable: true })
	openedAt?: Date | null;

	/** When the interaction was answered (completed or rejected). */
	@Column({ nullable: true })
	answeredAt?: Date | null;

	/** Public key (Carmentis encoding) of the user who answered. */
	@Column({ type: 'text', nullable: true })
	subject?: string | null;

	/** Verified result, built by the handler. */
	@EncryptedColumn({ nullable: true })
	result?: Record<string, unknown> | null;

	@CreateDateColumn()
	createdAt: Date;

	@UpdateDateColumn()
	updatedAt: Date;
}

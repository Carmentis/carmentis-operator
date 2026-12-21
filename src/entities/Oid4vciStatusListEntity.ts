import { BaseEntity, Column, CreateDateColumn, Entity, JoinColumn, ManyToOne, PrimaryGeneratedColumn } from 'typeorm';
import { Oid4vciProfileEntity } from './Oid4vciProfileEntity';

/**
 * A Token Status List of a profile. The statuses are stored packed (as produced by
 * `StatusList.toBytes`, base64 encoded); the signed token is cached until a status changes or
 * the token is about to expire.
 */
@Entity('oid4vci_status_list')
export class Oid4vciStatusListEntity extends BaseEntity {
	@PrimaryGeneratedColumn('uuid')
	id: string;

	@ManyToOne(() => Oid4vciProfileEntity, { onDelete: 'CASCADE' })
	@JoinColumn({ name: 'profileId' })
	profile: Oid4vciProfileEntity;

	@Column()
	profileId: string;

	/** Bits per status (2: valid, revoked, suspended). */
	@Column()
	bits: number;

	/** Number of statuses. */
	@Column()
	size: number;

	/** Packed statuses, base64 encoded. */
	@Column({ type: 'text' })
	statuses: string;

	/** Number of indexes allocated to credentials. */
	@Column({ default: 0 })
	allocatedCount: number;

	/** Signed status list token, `null` when it must be signed again. */
	@Column({ type: 'text', nullable: true })
	cachedToken?: string | null;

	/** Expiration (`exp`) of the cached token. */
	@Column({ nullable: true })
	cachedTokenExpiresAt?: Date | null;

	@CreateDateColumn()
	createdAt: Date;
}

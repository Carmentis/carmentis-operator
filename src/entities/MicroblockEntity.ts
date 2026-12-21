import {
	BaseEntity,
	Column,
	CreateDateColumn,
	Entity,
	Index,
	JoinColumn,
	ManyToOne,
	OneToMany,
	PrimaryGeneratedColumn,
	UpdateDateColumn,
} from 'typeorm';
import { WalletEntity } from './WalletEntity';
import { OrganizationEntity } from './OrganizationEntity';
import { ApplicationEntity } from './ApplicationEntity';
import { AnchorRequestEntity } from './AnchorRequestEntity';
import { EncryptedColumn } from '../decorators/EncryptionDecorator';
import { MicroblockChain, MicroblockOrigin, MicroblockStatus } from '../types/microblock';
import type { MicroblockAttemptEntity } from './MicroblockAttemptEntity';

/**
 * A microblock published (or to be published) from this operator, with the history of its
 * publication. It is a journal of what the operator sends, not a copy of the chain.
 *
 * The references to the wallet, organization and application are kept when those are deleted
 * locally: a microblock is an immutable fact, only its link to the local registry is lost.
 */
@Entity('microblock')
@Index(['walletId', 'hash'], { unique: true })
@Index(['vbId', 'height'])
export class MicroblockEntity extends BaseEntity {
	@PrimaryGeneratedColumn('uuid')
	id: string;

	/** Hash of the sealed microblock, hexadecimal. */
	@Column()
	hash: string;

	/** Identifier of the virtual blockchain the microblock belongs to (hash of its genesis microblock). */
	@Column()
	vbId: string;

	@Column({ type: 'varchar' })
	chain: MicroblockChain;

	/** Position in the virtual blockchain, starting at 1. */
	@Column()
	height: number;

	/** Hash of the previous microblock, null for a genesis microblock. */
	@Column({ type: 'varchar', nullable: true })
	previousHash?: string | null;

	@Column({ type: 'varchar' })
	origin: MicroblockOrigin;

	@Column({ type: 'varchar', default: MicroblockStatus.SUBMITTING })
	status: MicroblockStatus;

	@ManyToOne(() => WalletEntity, { nullable: true, onDelete: 'SET NULL' })
	@JoinColumn({ name: 'walletId' })
	wallet?: WalletEntity | null;

	@Column({ type: 'varchar', nullable: true })
	walletId?: string | null;

	@ManyToOne(() => OrganizationEntity, { nullable: true, onDelete: 'SET NULL' })
	@JoinColumn({ name: 'organizationId' })
	organization?: OrganizationEntity | null;

	@Column({ type: 'varchar', nullable: true })
	organizationId?: string | null;

	@ManyToOne(() => ApplicationEntity, { nullable: true, onDelete: 'SET NULL' })
	@JoinColumn({ name: 'applicationId' })
	application?: ApplicationEntity | null;

	@Column({ type: 'varchar', nullable: true })
	applicationId?: string | null;

	/** Anchor request that produced the microblock, for the anchoring of data on a ledger. */
	@ManyToOne(() => AnchorRequestEntity, { nullable: true, onDelete: 'SET NULL' })
	@JoinColumn({ name: 'anchorRequestId', referencedColumnName: 'anchorRequestId' })
	anchorRequest?: AnchorRequestEntity | null;

	@Column({ type: 'varchar', nullable: true })
	anchorRequestId?: string | null;

	/** The sealed microblock, hexadecimal, encrypted with the database key: what a new attempt sends. */
	@EncryptedColumn({ nullable: true })
	content?: string | null;

	/** Size of the serialized microblock, in bytes. */
	@Column({ type: 'int', nullable: true })
	size?: number | null;

	@Column({ type: 'int', nullable: true })
	gas?: number | null;

	@Column({ type: 'float', nullable: true })
	gasPriceAtomics?: number | null;

	/** Fees paid, in atomic units. */
	@Column({ type: 'float', nullable: true })
	feesAtomics?: number | null;

	@Column({ type: 'int', default: 0 })
	attemptCount: number;

	@Column({ nullable: true })
	lastAttemptAt?: Date | null;

	/** Message of the last failure. */
	@Column({ type: 'text', nullable: true })
	lastError?: string | null;

	/** Block that contains the microblock, once the indexer knows it. */
	@Column({ type: 'int', nullable: true })
	blockHeight?: number | null;

	@Column({ nullable: true })
	submittedAt?: Date | null;

	@Column({ nullable: true })
	anchoredAt?: Date | null;

	@OneToMany('MicroblockAttemptEntity', 'microblock')
	attempts: MicroblockAttemptEntity[];

	@CreateDateColumn()
	createdAt: Date;

	@UpdateDateColumn()
	updatedAt: Date;
}

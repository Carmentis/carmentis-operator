import { BaseEntity, Column, Entity, Index, JoinColumn, ManyToOne, PrimaryGeneratedColumn } from 'typeorm';
import { AttemptErrorKind, AttemptOutcome, AttemptTrigger } from '../types/microblock';
import type { MicroblockEntity } from './MicroblockEntity';

/** One attempt to publish a microblock: what started it, how long it took and how it ended. */
@Entity('microblock_attempt')
@Index(['microblockId', 'number'], { unique: true })
export class MicroblockAttemptEntity extends BaseEntity {
	@PrimaryGeneratedColumn('uuid')
	id: string;

	@ManyToOne('MicroblockEntity', 'attempts', { onDelete: 'CASCADE' })
	@JoinColumn({ name: 'microblockId' })
	microblock: MicroblockEntity;

	@Column()
	microblockId: string;

	/** 1 for the first attempt. */
	@Column()
	number: number;

	@Column({ type: 'varchar' })
	trigger: AttemptTrigger;

	@Column()
	startedAt: Date;

	/** Null while the attempt is running (or if the process stopped during it). */
	@Column({ nullable: true })
	finishedAt?: Date | null;

	@Column({ type: 'varchar', nullable: true })
	outcome?: AttemptOutcome | null;

	@Column({ type: 'varchar', nullable: true })
	errorKind?: AttemptErrorKind | null;

	@Column({ type: 'text', nullable: true })
	errorMessage?: string | null;

	/** Node the microblock was sent to. */
	@Column({ type: 'varchar', nullable: true })
	endpoint?: string | null;
}

import { BaseEntity, Column, CreateDateColumn, Entity, Index, JoinColumn, ManyToOne, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';
import { Oid4vpProfileEntity } from './Oid4vpProfileEntity';

/**
 * A presentation template of a verifier profile: a named DCQL query that third parties
 * reference when they ask for a presentation.
 */
@Entity('oid4vp_template')
@Index(['profileId', 'templateId'], { unique: true })
export class Oid4vpTemplateEntity extends BaseEntity {
	@PrimaryGeneratedColumn('uuid')
	id: string;

	@ManyToOne(() => Oid4vpProfileEntity, profile => profile.templates, { onDelete: 'CASCADE' })
	@JoinColumn({ name: 'profileId' })
	profile: Oid4vpProfileEntity;

	@Column()
	profileId: string;

	/** Identifier used by the API (`templateId`), unique in the profile. */
	@Column()
	templateId: string;

	@Column()
	name: string;

	/** Why the data is requested, for the administrators. */
	@Column({ type: 'text', nullable: true })
	description?: string | null;

	/** DCQL query sent to the wallets. */
	@Column({ type: 'simple-json' })
	dcqlQuery: Record<string, unknown>;

	@Column({ default: true })
	enabled: boolean;

	@CreateDateColumn()
	createdAt: Date;

	@UpdateDateColumn()
	updatedAt: Date;
}

import { BaseEntity, Column, CreateDateColumn, Entity, JoinColumn, ManyToOne, PrimaryGeneratedColumn } from 'typeorm';
import { Oid4vpProfileEntity } from './Oid4vpProfileEntity';

/**
 * A root or intermediate certification authority trusted by a verifier profile: the
 * credentials whose x5c chain leads to it are trusted.
 */
@Entity('oid4vp_trusted_ca')
export class Oid4vpTrustedCaEntity extends BaseEntity {
	@PrimaryGeneratedColumn('uuid')
	id: string;

	@ManyToOne(() => Oid4vpProfileEntity, profile => profile.trustedCas, { onDelete: 'CASCADE' })
	@JoinColumn({ name: 'profileId' })
	profile: Oid4vpProfileEntity;

	@Column()
	profileId: string;

	@Column({ nullable: true })
	label?: string | null;

	@Column({ type: 'text' })
	pem: string;

	@Column()
	subject: string;

	@Column()
	notAfter: Date;

	/** Uppercase hexadecimal SHA-256 fingerprint. */
	@Column()
	sha256Fingerprint: string;

	@CreateDateColumn()
	createdAt: Date;
}

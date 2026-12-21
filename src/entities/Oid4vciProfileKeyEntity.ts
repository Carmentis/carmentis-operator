import { BaseEntity, Column, CreateDateColumn, Entity, Index, JoinColumn, ManyToOne, PrimaryGeneratedColumn } from 'typeorm';
import { Oid4vciProfileEntity } from './Oid4vciProfileEntity';

/**
 * A public key a profile has signed with. Every key ever used stays published in the JWT VC
 * Issuer Metadata of the profile, so that credentials issued before a key rotation remain
 * verifiable.
 */
@Entity('oid4vci_profile_key')
@Index(['profileId', 'kid'], { unique: true })
export class Oid4vciProfileKeyEntity extends BaseEntity {
	@PrimaryGeneratedColumn('uuid')
	id: string;

	@ManyToOne(() => Oid4vciProfileEntity, { onDelete: 'CASCADE' })
	@JoinColumn({ name: 'profileId' })
	profile: Oid4vciProfileEntity;

	@Column()
	profileId: string;

	/** JWK thumbprint of the key, used as `kid` in the JWKS. */
	@Column()
	kid: string;

	@Column({ type: 'simple-json' })
	publicJwk: Record<string, unknown>;

	/** JOSE algorithm the key signs with. */
	@Column()
	alg: string;

	@CreateDateColumn()
	createdAt: Date;
}

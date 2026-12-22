import { BaseEntity, Column, CreateDateColumn, Entity, PrimaryColumn, UpdateDateColumn } from 'typeorm';

/**
 * A user who signed in with OpenID Connect: a Carmentis Desk public key. Public keys can be longer
 * than the 255 characters allowed for a `sub`, so the account is identified by a hash of the key.
 */
@Entity('oidc_account')
export class OidcAccountEntity extends BaseEntity {
	/** base64url(SHA-256(public key)). */
	@PrimaryColumn({ type: 'varchar', length: 64 })
	id: string;

	/** Public key, in the Carmentis encoding. */
	@Column({ type: 'text' })
	publicKey: string;

	@Column()
	lastAuthenticatedAt: Date;

	@CreateDateColumn()
	createdAt: Date;

	@UpdateDateColumn()
	updatedAt: Date;
}

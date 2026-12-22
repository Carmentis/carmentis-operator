import { BaseEntity, Column, Entity, Index, PrimaryColumn } from 'typeorm';
import { EncryptedColumn } from '../decorators/EncryptionDecorator';

/**
 * Storage of the OpenID Connect provider (sessions, interactions, authorization codes, access
 * tokens, grants…). The identifier of an object is often the token itself: only its hash is
 * stored, and the payload is encrypted with the database key.
 */
@Entity('oidc_payload')
@Index(['model', 'grantId'])
@Index(['model', 'uid'])
export class OidcPayloadEntity extends BaseEntity {
	/** SHA-256 of `<model>:<id>`. */
	@PrimaryColumn({ type: 'varchar', length: 64 })
	key: string;

	@Column()
	model: string;

	@EncryptedColumn()
	payload: Record<string, unknown>;

	@Column({ type: 'varchar', nullable: true })
	grantId?: string | null;

	@Column({ type: 'varchar', nullable: true })
	uid?: string | null;

	@Column({ type: 'varchar', nullable: true })
	userCode?: string | null;

	@Column({ nullable: true })
	expiresAt?: Date | null;

	@Column({ nullable: true })
	consumedAt?: Date | null;
}

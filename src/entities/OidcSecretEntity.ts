import { BaseEntity, Column, CreateDateColumn, Entity, PrimaryColumn } from 'typeorm';
import { EncryptedColumn } from '../decorators/EncryptionDecorator';

/** Secrets of the OpenID Connect provider (signing keys, cookie keys…), generated on first use and encrypted. */
@Entity('oidc_secret')
export class OidcSecretEntity extends BaseEntity {
	@PrimaryColumn()
	name: string;

	@EncryptedColumn()
	value: unknown;

	@CreateDateColumn()
	createdAt: Date;
}

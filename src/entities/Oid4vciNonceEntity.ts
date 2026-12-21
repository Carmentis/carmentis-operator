import { BaseEntity, Column, CreateDateColumn, Entity, PrimaryColumn } from 'typeorm';

/**
 * A `c_nonce` handed to a wallet by the nonce endpoint, to be signed in the proof of
 * possession of its key. Each nonce is accepted once.
 */
@Entity('oid4vci_nonce')
export class Oid4vciNonceEntity extends BaseEntity {
	@PrimaryColumn()
	value: string;

	@Column()
	profileId: string;

	@Column()
	expiresAt: Date;

	@CreateDateColumn()
	createdAt: Date;
}

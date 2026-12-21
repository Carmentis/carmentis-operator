import { BaseEntity, Column, Entity, Index, JoinColumn, ManyToOne, PrimaryGeneratedColumn } from 'typeorm';
import { Oid4vciProfileEntity } from './Oid4vciProfileEntity';
import { Oid4vciCredentialConfigurationEntity } from './Oid4vciCredentialConfigurationEntity';
import { Oid4vciStatusListEntity } from './Oid4vciStatusListEntity';
import { IssuedCredentialStatus } from '../types/oid4vci';

/**
 * Register of the issued credentials, needed to revoke and suspend them. Only metadata is
 * kept: never the claims.
 */
@Entity('oid4vci_issued_credential')
@Index(['statusListId', 'statusIndex'], { unique: true })
@Index(['profileId', 'externalReference'])
export class Oid4vciIssuedCredentialEntity extends BaseEntity {
	@PrimaryGeneratedColumn('uuid')
	id: string;

	@ManyToOne(() => Oid4vciProfileEntity, { onDelete: 'CASCADE' })
	@JoinColumn({ name: 'profileId' })
	profile: Oid4vciProfileEntity;

	@Column()
	profileId: string;

	@ManyToOne(() => Oid4vciCredentialConfigurationEntity, { onDelete: 'CASCADE' })
	@JoinColumn({ name: 'configurationId' })
	configuration: Oid4vciCredentialConfigurationEntity;

	@Column()
	configurationId: string;

	@Column()
	vct: string;

	@ManyToOne(() => Oid4vciStatusListEntity, { onDelete: 'CASCADE' })
	@JoinColumn({ name: 'statusListId' })
	statusList: Oid4vciStatusListEntity;

	@Column()
	statusListId: string;

	@Column()
	statusIndex: number;

	/** JWK thumbprint of the holder key (`cnf.jwk`). */
	@Column()
	holderJwkThumbprint: string;

	@Column({ type: 'varchar', default: IssuedCredentialStatus.VALID })
	status: IssuedCredentialStatus;

	@Column({ nullable: true })
	externalReference?: string | null;

	@Column({ nullable: true })
	offerId?: string | null;

	@Column()
	issuedAt: Date;

	@Column({ nullable: true })
	expiresAt?: Date | null;

	@Column({ nullable: true })
	statusChangedAt?: Date | null;
}

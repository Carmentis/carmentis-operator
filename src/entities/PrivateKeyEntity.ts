import { BaseEntity, Column, CreateDateColumn, Entity, OneToMany, PrimaryGeneratedColumn } from 'typeorm';
import { PrivateKeyObject } from '../types/types';
import { EncryptedColumn } from '../decorators/EncryptionDecorator';
import { WalletEntity } from './WalletEntity';
import { CertificateEntity } from './CertificateEntity';

/**
 * This entity models private signature keys.
 *
 * The private keys are encrypted stored in the database. A key can be used by several wallets
 * and by OpenID4VCI issuer profiles, and can be certified by X.509 certificates.
 */
@Entity('private_key')
export class PrivateKeyEntity extends BaseEntity {
	@PrimaryGeneratedColumn('uuid')
	id: string;

	/** Name shown in the admin UI. */
	@Column({ nullable: true })
	label?: string;

	@EncryptedColumn()
	privateKey: PrivateKeyObject;

	@CreateDateColumn()
	createdAt: Date;

	@OneToMany(() => WalletEntity, wallet => wallet.privateKey)
	wallets: WalletEntity[];

	@OneToMany(() => CertificateEntity, certificate => certificate.privateKey)
	certificates: CertificateEntity[];
}

import {
	BaseEntity,
	Column,
	CreateDateColumn,
	Entity,
	Index,
	JoinColumn,
	ManyToOne,
	PrimaryGeneratedColumn,
	UpdateDateColumn,
} from 'typeorm';
import { Oid4vciProfileEntity } from './Oid4vciProfileEntity';
import { ClaimDefinition, CredentialDisplay, ObjectDisclosure } from '../types/oid4vci';

/**
 * A type of credential a profile issues (an entry of `credential_configurations_supported`),
 * declared by an administrator. Only SD-JWT VC (`dc+sd-jwt`) is supported.
 *
 * Once a credential has been issued, `configurationId` and `vct` cannot change anymore: they
 * are part of the issued credentials and of the offers.
 */
@Entity('oid4vci_credential_configuration')
@Index(['profileId', 'configurationId'], { unique: true })
export class Oid4vciCredentialConfigurationEntity extends BaseEntity {
	@PrimaryGeneratedColumn('uuid')
	id: string;

	@ManyToOne(() => Oid4vciProfileEntity, profile => profile.credentialConfigurations, { onDelete: 'CASCADE' })
	@JoinColumn({ name: 'profileId' })
	profile: Oid4vciProfileEntity;

	@Column()
	profileId: string;

	/** Key of the configuration in the issuer metadata, e.g. `employee_badge`. */
	@Column()
	configurationId: string;

	/** Type of the SD-JWT VC. */
	@Column()
	vct: string;

	@Column({ type: 'simple-json' })
	claims: ClaimDefinition[];

	@Column({ type: 'simple-json' })
	objectDisclosures: ObjectDisclosure[];

	@Column({ type: 'simple-json' })
	display: CredentialDisplay[];

	/** Validity of an issued credential when the issuance request does not set one, in seconds. */
	@Column()
	defaultValiditySeconds: number;

	/** Longest validity an issuance request may ask for, in seconds. */
	@Column()
	maxValiditySeconds: number;

	/** Whether offers require a transaction code by default. */
	@Column({ default: false })
	txCodeRequired: boolean;

	/**
	 * Algorithms accepted for the proof of possession of the holder key. `null`: every algorithm
	 * the operator supports. ES256 is always accepted (HAIP).
	 */
	@Column({ type: 'simple-json', nullable: true })
	allowedProofAlgs?: string[] | null;

	/** A disabled configuration refuses new offers. */
	@Column({ default: true })
	enabled: boolean;

	@CreateDateColumn()
	createdAt: Date;

	@UpdateDateColumn()
	updatedAt: Date;
}

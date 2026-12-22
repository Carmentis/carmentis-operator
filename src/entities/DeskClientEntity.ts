import { BaseEntity, Column, CreateDateColumn, Entity, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';
import { EncryptedColumn } from '../decorators/EncryptionDecorator';

/**
 * A relying party using Carmentis Desk through the operator (the server of a client
 * application): it creates interactions (authentication, JSON signature…) with an API key and
 * gets back verified results.
 */
@Entity('desk_client')
export class DeskClientEntity extends BaseEntity {
	@PrimaryGeneratedColumn('uuid')
	id: string;

	/** Identifier used in the URLs. */
	@Column({ unique: true })
	slug: string;

	/** Name shown in the admin UI. */
	@Column()
	name: string;

	/** Name of the requester shown to the user in Carmentis Desk (`origin` of the requests). */
	@Column()
	displayName: string;

	@Column({ default: true })
	enabled: boolean;

	/** Interaction types this client may create (see `DeskInteractionType`). */
	@Column({ type: 'simple-json' })
	allowedInteractionTypes: string[];

	/** Where the user may be sent back after an interaction (exact URL, or prefix ending with `/`). */
	@Column({ type: 'simple-json' })
	allowedRedirectUris: string[];

	/** Default lifetime of the interactions, in seconds. */
	@Column({ type: 'int', default: 300 })
	interactionTtlSeconds: number;

	/** Whether the client may sign users in with OpenID Connect (its `client_id` is the slug). */
	@Column({ default: false })
	oidcEnabled: boolean;

	/** OpenID Connect client secret (`client_secret_basic`), encrypted. */
	@EncryptedColumn({ nullable: true })
	oidcClientSecret?: string | null;

	/** Registered OpenID Connect redirect URIs (exact match). */
	@Column({ type: 'simple-json', nullable: true })
	oidcRedirectUris?: string[] | null;

	/** `public`: the same `sub` for every client; `pairwise`: a different `sub` per client. */
	@Column({ type: 'varchar', default: 'pairwise' })
	oidcSubjectType: 'public' | 'pairwise';

	@CreateDateColumn()
	createdAt: Date;

	@UpdateDateColumn()
	updatedAt: Date;
}

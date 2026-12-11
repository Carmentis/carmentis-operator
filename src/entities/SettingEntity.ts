import { BaseEntity, Column, Entity, PrimaryColumn, UpdateDateColumn } from 'typeorm';

/**
 * Operator-wide settings stored as key/value pairs (see `SettingsService` for the known keys).
 */
@Entity('setting')
export class SettingEntity extends BaseEntity {
	@PrimaryColumn()
	key: string;

	@Column()
	value: string;

	@UpdateDateColumn()
	updatedAt: Date;
}

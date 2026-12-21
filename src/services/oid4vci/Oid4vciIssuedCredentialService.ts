import { ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { DataSource, FindOptionsWhere } from 'typeorm';
import { Oid4vciIssuedCredentialEntity } from '../../entities/Oid4vciIssuedCredentialEntity';
import { IssuedCredentialStatus } from '../../types/oid4vci';
import { Oid4vciStatusListService } from './Oid4vciStatusListService';

export interface IssuedCredentialFilter {
	externalReference?: string;
	status?: IssuedCredentialStatus;
	configurationId?: string;
}

/** Status changes allowed from each status: a revocation is definitive. */
const TRANSITIONS: Record<IssuedCredentialStatus, IssuedCredentialStatus[]> = {
	[IssuedCredentialStatus.VALID]: [IssuedCredentialStatus.SUSPENDED, IssuedCredentialStatus.REVOKED],
	[IssuedCredentialStatus.SUSPENDED]: [IssuedCredentialStatus.VALID, IssuedCredentialStatus.REVOKED],
	[IssuedCredentialStatus.REVOKED]: [],
};

/**
 * The register of the issued credentials: search, and revocation / suspension /
 * reactivation, published through the status lists.
 */
@Injectable()
export class Oid4vciIssuedCredentialService {
	private readonly logger = new Logger(Oid4vciIssuedCredentialService.name);

	constructor(
		private readonly dataSource: DataSource,
		private readonly statusListService: Oid4vciStatusListService,
	) {}

	async list(profileId: string, filter: IssuedCredentialFilter = {}, take = 100, skip = 0) {
		const where: FindOptionsWhere<Oid4vciIssuedCredentialEntity> = { profileId };
		if (filter.externalReference) where.externalReference = filter.externalReference;
		if (filter.status) where.status = filter.status;
		if (filter.configurationId) where.configurationId = filter.configurationId;
		const [items, total] = await Oid4vciIssuedCredentialEntity.findAndCount({
			where,
			relations: { configuration: true },
			order: { issuedAt: 'DESC' },
			take,
			skip,
		});
		return { items, total };
	}

	async findById(profileId: string, id: string): Promise<Oid4vciIssuedCredentialEntity> {
		const credential = await Oid4vciIssuedCredentialEntity.findOne({ where: { id, profileId }, relations: { configuration: true } });
		if (!credential) throw new NotFoundException('Issued credential not found');
		return credential;
	}

	revoke(profileId: string, id: string) {
		return this.changeStatus(profileId, id, IssuedCredentialStatus.REVOKED);
	}

	suspend(profileId: string, id: string) {
		return this.changeStatus(profileId, id, IssuedCredentialStatus.SUSPENDED);
	}

	reactivate(profileId: string, id: string) {
		return this.changeStatus(profileId, id, IssuedCredentialStatus.VALID);
	}

	private async changeStatus(profileId: string, id: string, status: IssuedCredentialStatus): Promise<Oid4vciIssuedCredentialEntity> {
		return this.dataSource.transaction(async manager => {
			const credential = await manager.findOne(Oid4vciIssuedCredentialEntity, { where: { id, profileId } });
			if (!credential) throw new NotFoundException('Issued credential not found');
			if (credential.status === status) return credential;
			if (!TRANSITIONS[credential.status].includes(status)) {
				throw new ConflictException(`A ${credential.status} credential cannot become ${status}`);
			}
			await this.statusListService.setStatus(credential, status, manager);
			credential.status = status;
			credential.statusChangedAt = new Date();
			await manager.save(credential);
			this.logger.log(`Credential ${id} is now ${status}`);
			return credential;
		});
	}
}

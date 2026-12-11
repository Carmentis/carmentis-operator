import { Controller, Get, Param, Post, Query, Render, Req, Res } from '@nestjs/common';
import { Request, Response } from 'express';
import { ApplicationLedgerService } from '../../services/ApplicationLedgerService';
import { getErrorMessage, redirectWithFlash } from '../../utils/AdminForm';
import { OPERATOR_ADMIN_UI_PREFIX } from './OperatorAdminUiController';

const LEDGERS_PATH = `${OPERATOR_ADMIN_UI_PREFIX}/application-ledgers`;
const PAGE_SIZE = 15;

/** Virtual blockchain ids are hexadecimal strings; anything else cannot match a ledger. */
const VB_ID_PATTERN = /^[0-9a-fA-F]{1,128}$/;

@Controller(LEDGERS_PATH)
export class OperatorAdminUiApplicationLedgerController {
	constructor(private readonly ledgerService: ApplicationLedgerService) {}

	/** Master/detail page: the list is paginated on the left, the selected ledger is shown on the right. */
	@Get()
	@Render('application-ledgers')
	async list(@Req() req: Request, @Query('page') pageParam?: string, @Query('id') id?: string): Promise<any> {
		const requestedPage = Number.parseInt(pageParam ?? '1', 10);
		const result = await this.ledgerService.list(Number.isNaN(requestedPage) ? 1 : requestedPage, PAGE_SIZE);

		let selectedId = id && VB_ID_PATTERN.test(id) ? id : undefined;
		let selected: Awaited<ReturnType<ApplicationLedgerService['get']>> | undefined;
		if (selectedId) {
			try {
				selected = await this.ledgerService.get(selectedId);
			} catch {
				selectedId = undefined;
			}
		}

		return {
			currentSection: 'application-ledgers',
			user: (req as any).user,
			flash: req.query?.flash,
			flashType: req.query?.flashType,
			...result,
			hasPrevious: result.page > 1,
			hasNext: result.page < result.pageCount,
			previousPage: result.page - 1,
			nextPage: result.page + 1,
			selectedId,
			selected,
		};
	}

	@Post(':id/delete')
	async delete(@Param('id') id: string, @Res() res: Response) {
		try {
			if (!VB_ID_PATTERN.test(id)) {
				throw new Error('Invalid application ledger id.');
			}
			const count = await this.ledgerService.delete(id);
			return redirectWithFlash(res, LEDGERS_PATH, `Application ledger forgotten (${count} anchor request(s) deleted).`, 'success');
		} catch (error) {
			return redirectWithFlash(res, LEDGERS_PATH, getErrorMessage(error, 'Could not delete this application ledger.'), 'error');
		}
	}
}

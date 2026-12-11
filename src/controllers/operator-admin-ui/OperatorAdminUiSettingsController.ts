import { Body, Controller, Get, Post, Render, Req, Res } from '@nestjs/common';
import { Request, Response } from 'express';
import { OPERATOR_ADMIN_UI_PREFIX } from './OperatorAdminUiController';
import { SettingsService } from '../../services/SettingsService';
import { getErrorMessage, redirectWithFlash } from '../../utils/AdminForm';

const SETTINGS_PATH = `${OPERATOR_ADMIN_UI_PREFIX}/settings`;

@Controller(SETTINGS_PATH)
export class OperatorAdminUiSettingsController {
	constructor(private readonly settingsService: SettingsService) {}

	@Get()
	@Render('settings')
	async show(@Req() req: Request): Promise<any> {
		return {
			currentSection: 'settings',
			user: (req as any).user,
			flash: req.query?.flash,
			flashType: req.query?.flashType,
			pkeSchemes: this.settingsService.getPkeSchemeOptions(),
			defaultPkeScheme: await this.settingsService.getDefaultPkeScheme(),
		};
	}

	@Post()
	async update(@Body() body: Record<string, string>, @Res() res: Response) {
		try {
			await this.settingsService.setDefaultPkeScheme(body.defaultPkeScheme);
			return redirectWithFlash(res, SETTINGS_PATH, 'Settings saved.', 'success');
		} catch (error) {
			return redirectWithFlash(res, SETTINGS_PATH, getErrorMessage(error, 'Could not save settings.'), 'error');
		}
	}
}

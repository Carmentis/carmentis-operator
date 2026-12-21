import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Render, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { KeyManagementService, SEED_SIGNATURE_SCHEMES } from '../../services/KeyManagementService';
import { CertificateService } from '../../services/CertificateService';
import { Oid4vciAvailabilityService } from '../../services/oid4vci/Oid4vciAvailabilityService';
import { emptyToUndefined, getErrorMessage, redirectWithFlash } from '../../utils/AdminForm';
import { OPERATOR_ADMIN_UI_PREFIX } from './OperatorAdminUiController';

const KEYS_PATH = `${OPERATOR_ADMIN_UI_PREFIX}/keys`;

/**
 * Signature keys of the operator (wallets, OpenID4VCI issuers) and their X.509 certificates.
 * Private key material is never displayed.
 */
@Controller(KEYS_PATH)
export class OperatorAdminUiKeyController {
	constructor(
		private readonly keyManagementService: KeyManagementService,
		private readonly certificateService: CertificateService,
		private readonly availability: Oid4vciAvailabilityService,
	) {}

	@Get()
	@Render('keys')
	async list(@Req() req: Request): Promise<any> {
		const keys = await this.keyManagementService.list();
		return {
			currentSection: 'keys',
			user: (req as any).user,
			flash: req.query?.flash,
			flashType: req.query?.flashType,
			keys: keys.map(key => ({ ...key, unused: key.wallets + key.profiles + key.verifiers === 0 })),
		};
	}

	@Get('new')
	@Render('key-form')
	newKey(@Req() req: Request): any {
		return {
			currentSection: 'keys',
			user: (req as any).user,
			flash: req.query?.flash,
			flashType: req.query?.flashType,
			mode: req.query?.mode === 'import' ? 'import' : 'generate',
			algorithms: this.keyManagementService.getGenerationAlgorithms(),
			seedSchemes: SEED_SIGNATURE_SCHEMES,
		};
	}

	@Get(':id')
	@Render('key-details')
	async details(@Req() req: Request, @Param('id', ParseUUIDPipe) id: string): Promise<any> {
		const entity = await this.keyManagementService.findEntity(id);
		const [key, usages, certificates] = await Promise.all([
			this.keyManagementService.describe(entity),
			this.keyManagementService.getUsages(id),
			this.certificateService.listForKey(id),
		]);
		const hostname = this.availability.getPublicHostname();
		return {
			currentSection: 'keys',
			user: (req as any).user,
			flash: req.query?.flash,
			flashType: req.query?.flashType,
			key: { ...key, publicJwkJson: key.publicJwk ? JSON.stringify(key.publicJwk, null, 2) : undefined },
			usages,
			certificates: certificates.map(certificate => ({
				...certificate,
				subjectAltNamesText: [...(certificate.subjectAltNames?.dns ?? []), ...(certificate.subjectAltNames?.uri ?? [])].join(', '),
			})),
			selfSigned: {
				commonName: hostname ?? key.label ?? '',
				dnsNames: hostname ?? '',
				uris: this.availability.isAvailable() ? this.availability.getPublicUrl() : '',
				validityDays: 365,
			},
		};
	}

	@Post('generate')
	async generate(@Body() body: Record<string, string>, @Res() res: Response) {
		try {
			const key = await this.keyManagementService.generate(emptyToUndefined(body.label), body.algorithm);
			return redirectWithFlash(res, `${KEYS_PATH}/${key.id}`, 'Key generated.', 'success');
		} catch (error) {
			return redirectWithFlash(res, `${KEYS_PATH}/new?mode=generate`, getErrorMessage(error, 'Could not generate the key.'), 'error');
		}
	}

	@Post('import')
	async import(@Body() body: Record<string, string>, @Res() res: Response) {
		try {
			const label = emptyToUndefined(body.label);
			const key = body.format === 'seed'
				? await this.keyManagementService.importSeed(label, body.seed ?? '', Number(body.schemeId))
				: await this.keyManagementService.importJwk(label, body.jwk ?? '');
			return redirectWithFlash(res, `${KEYS_PATH}/${key.id}`, 'Key imported.', 'success');
		} catch (error) {
			return redirectWithFlash(res, `${KEYS_PATH}/new?mode=import`, getErrorMessage(error, 'Could not import the key.'), 'error');
		}
	}

	@Post(':id/rename')
	async rename(@Param('id', ParseUUIDPipe) id: string, @Body() body: Record<string, string>, @Res() res: Response) {
		try {
			await this.keyManagementService.rename(id, emptyToUndefined(body.label));
			return redirectWithFlash(res, `${KEYS_PATH}/${id}`, 'Key renamed.', 'success');
		} catch (error) {
			return redirectWithFlash(res, `${KEYS_PATH}/${id}`, getErrorMessage(error, 'Could not rename the key.'), 'error');
		}
	}

	@Post(':id/delete')
	async delete(@Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
		try {
			await this.keyManagementService.delete(id);
			return redirectWithFlash(res, KEYS_PATH, 'Key deleted.', 'success');
		} catch (error) {
			return redirectWithFlash(res, `${KEYS_PATH}/${id}`, getErrorMessage(error, 'Could not delete the key.'), 'error');
		}
	}

	@Post(':id/certificates/import')
	async importCertificate(@Param('id', ParseUUIDPipe) id: string, @Body() body: Record<string, string>, @Res() res: Response) {
		try {
			await this.certificateService.importChain(id, body.pem ?? '');
			return redirectWithFlash(res, `${KEYS_PATH}/${id}`, 'Certificate imported.', 'success');
		} catch (error) {
			return redirectWithFlash(res, `${KEYS_PATH}/${id}`, getErrorMessage(error, 'Could not import the certificate.'), 'error');
		}
	}

	@Post(':id/certificates/self-signed')
	async createSelfSigned(@Param('id', ParseUUIDPipe) id: string, @Body() body: Record<string, string>, @Res() res: Response) {
		try {
			await this.certificateService.createSelfSigned(id, {
				commonName: body.commonName ?? '',
				organization: emptyToUndefined(body.organization),
				country: emptyToUndefined(body.country),
				dnsNames: splitList(body.dnsNames),
				uris: splitList(body.uris),
				validityDays: Number(body.validityDays),
			});
			return redirectWithFlash(res, `${KEYS_PATH}/${id}`, 'Self-signed certificate created.', 'success');
		} catch (error) {
			return redirectWithFlash(res, `${KEYS_PATH}/${id}`, getErrorMessage(error, 'Could not create the certificate.'), 'error');
		}
	}

	@Get(':id/certificates/:certificateId/pem')
	async downloadCertificate(@Param('id', ParseUUIDPipe) id: string, @Param('certificateId', ParseUUIDPipe) certificateId: string, @Res() res: Response) {
		const certificate = await this.certificateService.findById(certificateId);
		if (certificate.privateKeyId !== id) return res.status(404).send('Certificate not found');
		res.setHeader('Content-Type', 'application/x-pem-file');
		res.setHeader('Content-Disposition', `attachment; filename="certificate-${certificate.id}.pem"`);
		return res.send(certificate.pemChain);
	}

	@Post(':id/certificates/:certificateId/delete')
	async deleteCertificate(@Param('id', ParseUUIDPipe) id: string, @Param('certificateId', ParseUUIDPipe) certificateId: string, @Res() res: Response) {
		try {
			const certificate = await this.certificateService.findById(certificateId);
			if (certificate.privateKeyId !== id) throw new Error('Certificate not found');
			await this.certificateService.delete(certificateId);
			return redirectWithFlash(res, `${KEYS_PATH}/${id}`, 'Certificate deleted.', 'success');
		} catch (error) {
			return redirectWithFlash(res, `${KEYS_PATH}/${id}`, getErrorMessage(error, 'Could not delete the certificate.'), 'error');
		}
	}
}

function splitList(value: string | undefined): string[] {
	return (value ?? '').split(/[\s,]+/).map(item => item.trim()).filter(Boolean);
}

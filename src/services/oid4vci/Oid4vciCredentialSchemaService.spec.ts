import { describe, expect, it } from 'vitest';
import { BadRequestException } from '@nestjs/common';
import { Oid4vciCredentialSchemaService } from './Oid4vciCredentialSchemaService';
import { CREDENTIAL_TEMPLATES, findCredentialTemplate } from './credentialTemplates';
import { ClaimValueType } from '../../types/oid4vci';

const service = new Oid4vciCredentialSchemaService();
const identity = findCredentialTemplate('identity')!.definition;

function errorsOf(run: () => unknown): string[] {
	try {
		run();
	} catch (error) {
		expect(error).toBeInstanceOf(BadRequestException);
		return (error as BadRequestException).getResponse()['message'];
	}
	throw new Error('expected a BadRequestException');
}

describe('Oid4vciCredentialSchemaService', () => {
	it('accepts the templates', () => {
		for (const template of CREDENTIAL_TEMPLATES) {
			expect(() => service.validateDefinition(template.definition)).not.toThrow();
		}
	});

	it('rejects invalid definitions', () => {
		const errors = errorsOf(() => service.validateDefinition({
			...identity,
			configurationId: 'bad id',
			claims: [
				{ ...identity.claims[0], path: ['iss'] },
				{ ...identity.claims[0], path: ['address'] },
				{ ...identity.claims[0], path: ['address', 'city'] },
				{ ...identity.claims[0], path: ['address', 'city'] },
			],
			maxValiditySeconds: 1,
		}));
		expect(errors).toEqual(expect.arrayContaining([
			expect.stringMatching(/identifier/),
			expect.stringMatching(/"iss" is reserved/),
			expect.stringMatching(/declared twice/),
			expect.stringMatching(/cannot hold a value/),
			expect.stringMatching(/maximum validity/),
		]));
	});

	it('validates the claims of an issuance strictly', () => {
		const claims = service.validateClaims(identity, {
			given_name: 'Ada',
			family_name: 'Lovelace',
			birthdate: '1815-12-10',
			nationalities: ['GB'],
			address: { locality: 'London', street_address: null },
		});
		expect(claims).toEqual({
			given_name: 'Ada',
			family_name: 'Lovelace',
			birthdate: '1815-12-10',
			nationalities: ['GB'],
			address: { locality: 'London' },
		});

		const errors = errorsOf(() => service.validateClaims(identity, {
			given_name: 42,
			birthdate: '1815-02-30',
			nationalities: 'GB',
			address: { planet: 'Earth' },
			extra: true,
		}));
		expect(errors).toEqual(expect.arrayContaining([
			'Unknown claim extra',
			'Unknown claim address.planet',
			'Claim given_name: expected a string',
			'Missing mandatory claim family_name',
			'Claim birthdate: invalid date',
			'Claim nationalities: expected an array',
		]));
	});

	it('builds the disclosure frame of the claims present', () => {
		const definition = {
			claims: [
				{ path: ['name'], type: ClaimValueType.STRING, array: false, mandatory: true, selectivelyDisclosable: false, display: [] },
				{ path: ['address', 'city'], type: ClaimValueType.STRING, array: false, mandatory: false, selectivelyDisclosable: true, display: [] },
				{ path: ['address', 'zip'], type: ClaimValueType.STRING, array: false, mandatory: false, selectivelyDisclosable: false, display: [] },
				{ path: ['degree', 'title'], type: ClaimValueType.STRING, array: false, mandatory: false, selectivelyDisclosable: true, display: [] },
			],
			objectDisclosures: [{ path: ['degree'], selectivelyDisclosable: false }],
		};
		expect(service.buildDisclosureFrame(definition, { name: 'A', address: { city: 'Paris', zip: '75000' }, degree: { title: 'MSc' } })).toEqual({
			_sd: ['address'],
			address: { _sd: ['city'] },
			degree: { _sd: ['title'] },
		});
		expect(service.buildDisclosureFrame(definition, { name: 'A' })).toEqual({});
	});

	it('describes the claims in the issuer metadata', () => {
		const metadata = service.buildClaimsMetadata(identity.claims);
		expect(metadata[0]).toEqual({
			path: ['given_name'],
			mandatory: true,
			display: [{ name: 'Given name', locale: 'en' }, { name: 'Prénom', locale: 'fr' }],
		});
		expect(metadata.find(claim => claim.path[0] === 'nationalities')!.path).toEqual(['nationalities', null]);
	});
});

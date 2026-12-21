import { ClaimDefinition, ClaimValueType } from '../../types/oid4vci';
import { CredentialConfigurationDefinition } from './Oid4vciCredentialSchemaService';

/**
 * Example credential configurations an administrator can start from. They are only templates:
 * nothing is stored until the administrator saves a configuration built from one of them.
 */
export interface CredentialTemplate {
	id: string;
	name: string;
	description: string;
	definition: CredentialConfigurationDefinition;
}

const DAY = 24 * 3600;

function claim(
	path: string[],
	type: ClaimValueType,
	en: string,
	fr: string,
	options: { mandatory?: boolean; sd?: boolean; array?: boolean } = {},
): ClaimDefinition {
	return {
		path,
		type,
		array: options.array ?? false,
		mandatory: options.mandatory ?? false,
		selectivelyDisclosable: options.sd ?? true,
		display: [{ locale: 'en', name: en }, { locale: 'fr', name: fr }],
	};
}

export const CREDENTIAL_TEMPLATES: CredentialTemplate[] = [
	{
		id: 'identity',
		name: 'Identity attestation',
		description: 'Civil identity of a person: names, birth date, nationality and address.',
		definition: {
			configurationId: 'identity_attestation',
			vct: 'urn:example:identity:1',
			claims: [
				claim(['given_name'], ClaimValueType.STRING, 'Given name', 'Prénom', { mandatory: true }),
				claim(['family_name'], ClaimValueType.STRING, 'Family name', 'Nom', { mandatory: true }),
				claim(['birthdate'], ClaimValueType.DATE, 'Date of birth', 'Date de naissance', { mandatory: true }),
				claim(['nationalities'], ClaimValueType.STRING, 'Nationalities', 'Nationalités', { array: true }),
				claim(['address', 'street_address'], ClaimValueType.STRING, 'Street', 'Rue'),
				claim(['address', 'locality'], ClaimValueType.STRING, 'City', 'Ville'),
				claim(['address', 'postal_code'], ClaimValueType.STRING, 'Postal code', 'Code postal'),
				claim(['address', 'country'], ClaimValueType.STRING, 'Country', 'Pays'),
			],
			objectDisclosures: [{ path: ['address'], selectivelyDisclosable: true }],
			display: [
				{ locale: 'en', name: 'Identity attestation', backgroundColor: '#12107c', textColor: '#ffffff' },
				{ locale: 'fr', name: "Attestation d'identité", backgroundColor: '#12107c', textColor: '#ffffff' },
			],
			defaultValiditySeconds: 365 * DAY,
			maxValiditySeconds: 5 * 365 * DAY,
			txCodeRequired: true,
			allowedProofAlgs: null,
		},
	},
	{
		id: 'diploma',
		name: 'Diploma',
		description: 'A degree awarded to a student by an institution.',
		definition: {
			configurationId: 'diploma',
			vct: 'urn:example:diploma:1',
			claims: [
				claim(['given_name'], ClaimValueType.STRING, 'Given name', 'Prénom', { mandatory: true }),
				claim(['family_name'], ClaimValueType.STRING, 'Family name', 'Nom', { mandatory: true }),
				claim(['degree', 'title'], ClaimValueType.STRING, 'Degree', 'Diplôme', { mandatory: true, sd: false }),
				claim(['degree', 'level'], ClaimValueType.STRING, 'Level', 'Niveau'),
				claim(['degree', 'field'], ClaimValueType.STRING, 'Field of study', 'Spécialité'),
				claim(['institution'], ClaimValueType.STRING, 'Institution', 'Établissement', { mandatory: true, sd: false }),
				claim(['award_date'], ClaimValueType.DATE, 'Award date', "Date d'obtention", { mandatory: true }),
				claim(['grade'], ClaimValueType.STRING, 'Grade', 'Mention'),
			],
			objectDisclosures: [{ path: ['degree'], selectivelyDisclosable: false }],
			display: [
				{ locale: 'en', name: 'Diploma', backgroundColor: '#0f5132', textColor: '#ffffff' },
				{ locale: 'fr', name: 'Diplôme', backgroundColor: '#0f5132', textColor: '#ffffff' },
			],
			defaultValiditySeconds: 50 * 365 * DAY,
			maxValiditySeconds: 100 * 365 * DAY,
			txCodeRequired: false,
			allowedProofAlgs: null,
		},
	},
	{
		id: 'employee-badge',
		name: 'Employee badge',
		description: 'Proof of employment: employee number, role and department.',
		definition: {
			configurationId: 'employee_badge',
			vct: 'urn:example:employee-badge:1',
			claims: [
				claim(['employee_id'], ClaimValueType.STRING, 'Employee number', 'Matricule', { mandatory: true }),
				claim(['given_name'], ClaimValueType.STRING, 'Given name', 'Prénom', { mandatory: true }),
				claim(['family_name'], ClaimValueType.STRING, 'Family name', 'Nom', { mandatory: true }),
				claim(['role'], ClaimValueType.STRING, 'Role', 'Fonction'),
				claim(['department'], ClaimValueType.STRING, 'Department', 'Service'),
				claim(['access_levels'], ClaimValueType.STRING, 'Access levels', "Niveaux d'accès", { array: true }),
				claim(['manager'], ClaimValueType.BOOLEAN, 'Manager', 'Encadrant'),
			],
			objectDisclosures: [],
			display: [
				{ locale: 'en', name: 'Employee badge', backgroundColor: '#5c2d91', textColor: '#ffffff' },
				{ locale: 'fr', name: 'Badge employé', backgroundColor: '#5c2d91', textColor: '#ffffff' },
			],
			defaultValiditySeconds: 90 * DAY,
			maxValiditySeconds: 365 * DAY,
			txCodeRequired: false,
			allowedProofAlgs: null,
		},
	},
];

export function findCredentialTemplate(id: string | undefined): CredentialTemplate | undefined {
	return CREDENTIAL_TEMPLATES.find(template => template.id === id);
}

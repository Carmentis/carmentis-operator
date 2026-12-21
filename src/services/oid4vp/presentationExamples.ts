/**
 * Example presentation templates offered in the admin UI. They are starting points: the
 * administrator copies and adapts them, they are never stored as such.
 */
export interface PresentationExample {
	id: string;
	name: string;
	description: string;
	templateId: string;
	dcqlQuery: Record<string, unknown>;
}

export const PRESENTATION_EXAMPLES: PresentationExample[] = [
	{
		id: 'pid-identity',
		name: 'Identity (EU PID)',
		description: 'Names and birth date from the person identification data of an EUDI wallet.',
		templateId: 'pid_identity',
		dcqlQuery: {
			credentials: [{
				id: 'pid',
				format: 'dc+sd-jwt',
				meta: { vct_values: ['urn:eudi:pid:1'] },
				claims: [
					{ path: ['given_name'] },
					{ path: ['family_name'] },
					{ path: ['birthdate'] },
				],
			}],
		},
	},
	{
		id: 'pid-age-over-18',
		name: 'Age over 18 (EU PID)',
		description: 'Only proves that the holder is an adult, without disclosing the birth date.',
		templateId: 'age_over_18',
		dcqlQuery: {
			credentials: [{
				id: 'pid',
				format: 'dc+sd-jwt',
				meta: { vct_values: ['urn:eudi:pid:1'] },
				claims: [{ path: ['age_equal_or_over', '18'], values: [true] }],
			}],
		},
	},
	{
		id: 'any-credential',
		name: 'Proof of possession only',
		description: 'Any credential of a given type, without asking for its claims: proves the holder owns it.',
		templateId: 'possession',
		dcqlQuery: {
			credentials: [{
				id: 'credential',
				format: 'dc+sd-jwt',
				meta: { vct_values: ['urn:example:credential:1'] },
			}],
		},
	},
];

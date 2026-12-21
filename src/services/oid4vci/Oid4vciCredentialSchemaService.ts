import { BadRequestException, Injectable } from '@nestjs/common';
import {
	ClaimDefinition,
	ClaimValueType,
	CredentialDisplay,
	LocalizedName,
	ObjectDisclosure,
} from '../../types/oid4vci';

/** Claims set by the issuer itself: a credential configuration cannot declare them. */
export const RESERVED_CLAIM_NAMES = [
	'iss', 'sub', 'vct', 'vct#integrity', 'cnf', 'status', 'iat', 'nbf', 'exp', 'jti', 'aud', '_sd', '_sd_alg', '...',
];

const CONFIGURATION_ID_PATTERN = /^[A-Za-z0-9_.-]{1,64}$/;
const CLAIM_NAME_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const MAX_CLAIMS = 200;
const MAX_DEPTH = 5;
const MAX_STRING_LENGTH = 10_000;
const MAX_ARRAY_LENGTH = 1_000;

/** What an administrator declares for a credential configuration. */
export interface CredentialConfigurationDefinition {
	configurationId: string;
	vct: string;
	claims: ClaimDefinition[];
	objectDisclosures: ObjectDisclosure[];
	display: CredentialDisplay[];
	defaultValiditySeconds: number;
	maxValiditySeconds: number;
	txCodeRequired: boolean;
	allowedProofAlgs?: string[] | null;
}

/** A node of the claims tree built from the claim paths. */
interface ClaimNode {
	name: string;
	path: string[];
	claim?: ClaimDefinition;
	children: Map<string, ClaimNode>;
}

const pathKey = (path: string[]) => path.join('.');

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * The claims of an SD-JWT VC credential configuration: validation of what the administrator
 * declares, conversion to the OpenID4VCI metadata and to the disclosure frame, and strict
 * validation of the claims an issuance request provides.
 */
@Injectable()
export class Oid4vciCredentialSchemaService {

	/**
	 * Checks a credential configuration declared by an administrator and normalizes it.
	 *
	 * @throws BadRequestException listing every problem found.
	 */
	validateDefinition(definition: CredentialConfigurationDefinition): CredentialConfigurationDefinition {
		const errors: string[] = [];
		if (!CONFIGURATION_ID_PATTERN.test(definition.configurationId ?? '')) {
			errors.push('The identifier must be 1 to 64 letters, digits, "_", "-" or "."');
		}
		if (!definition.vct?.trim()) errors.push('The credential type (vct) is required');
		if (!Number.isInteger(definition.defaultValiditySeconds) || definition.defaultValiditySeconds <= 0) {
			errors.push('The default validity must be a positive number of seconds');
		}
		if (!Number.isInteger(definition.maxValiditySeconds) || definition.maxValiditySeconds < definition.defaultValiditySeconds) {
			errors.push('The maximum validity must be at least the default validity');
		}
		const claims = (definition.claims ?? []).map(claim => ({
			...claim,
			path: (claim.path ?? []).map(segment => segment.trim()),
			display: (claim.display ?? []).filter(display => display.name?.trim()),
		}));
		if (claims.length === 0) errors.push('Declare at least one claim');
		if (claims.length > MAX_CLAIMS) errors.push(`At most ${MAX_CLAIMS} claims can be declared`);

		const seen = new Set<string>();
		for (const claim of claims) {
			const label = pathKey(claim.path) || '(empty)';
			if (claim.path.length === 0 || claim.path.length > MAX_DEPTH) {
				errors.push(`Claim ${label}: the path must have 1 to ${MAX_DEPTH} segments`);
				continue;
			}
			const invalidSegment = claim.path.find(segment => !CLAIM_NAME_PATTERN.test(segment));
			if (invalidSegment !== undefined) {
				errors.push(`Claim ${label}: "${invalidSegment}" is not a valid name (letters, digits, "_" and "-")`);
			}
			if (RESERVED_CLAIM_NAMES.includes(claim.path[0])) {
				errors.push(`Claim ${label}: "${claim.path[0]}" is reserved`);
			}
			if (!Object.values(ClaimValueType).includes(claim.type)) {
				errors.push(`Claim ${label}: unknown type "${claim.type}"`);
			}
			if (seen.has(pathKey(claim.path))) errors.push(`Claim ${label} is declared twice`);
			seen.add(pathKey(claim.path));
		}
		// a claim cannot be both a value and an object holding other claims
		for (const claim of claims) {
			for (let length = 1; length < claim.path.length; length++) {
				const prefix = pathKey(claim.path.slice(0, length));
				if (seen.has(prefix)) errors.push(`Claim ${prefix} cannot hold a value and the claim ${pathKey(claim.path)}`);
			}
		}

		const objectPaths = new Set(claims.flatMap(claim => claim.path.slice(0, -1).map((_, i) => pathKey(claim.path.slice(0, i + 1)))));
		const objectDisclosures = (definition.objectDisclosures ?? []).filter(object => objectPaths.has(pathKey(object.path)));

		const display = (definition.display ?? []).filter(entry => entry.name?.trim());
		if (display.length === 0) errors.push('Give the credential a display name');

		if (errors.length > 0) throw new BadRequestException(errors);
		return {
			...definition,
			configurationId: definition.configurationId.trim(),
			vct: definition.vct.trim(),
			claims,
			objectDisclosures,
			display,
		};
	}

	/** `credential_metadata.claims` of the issuer metadata (OpenID4VCI 1.0). */
	buildClaimsMetadata(claims: ClaimDefinition[]): { path: (string | null)[]; mandatory?: boolean; display?: { name: string; locale?: string }[] }[] {
		return claims.map(claim => ({
			path: claim.array ? [...claim.path, null] : [...claim.path],
			...(claim.mandatory && { mandatory: true }),
			...(claim.display.length > 0 && { display: claim.display.map(toDisplayName) }),
		}));
	}

	/** `credential_metadata.display` of the issuer metadata. */
	buildCredentialDisplayMetadata(display: CredentialDisplay[]) {
		return display.map(entry => ({
			name: entry.name,
			...(entry.locale && { locale: entry.locale }),
			...(entry.description && { description: entry.description }),
			...(entry.logoUri && { logo: { uri: entry.logoUri, ...(entry.logoAltText && { alt_text: entry.logoAltText }) } }),
			...(entry.backgroundColor && { background_color: entry.backgroundColor }),
			...(entry.textColor && { text_color: entry.textColor }),
			...(entry.backgroundImageUri && { background_image: { uri: entry.backgroundImageUri } }),
		}));
	}

	/**
	 * Disclosure frame (`@sd-jwt/core`) of a credential: the claims and objects declared
	 * selectively disclosable, restricted to the claims actually present.
	 */
	buildDisclosureFrame(definition: Pick<CredentialConfigurationDefinition, 'claims' | 'objectDisclosures'>, claims: Record<string, unknown>): Record<string, unknown> {
		const root = this.buildTree(definition.claims);
		const objectDisclosure = new Map(definition.objectDisclosures.map(object => [pathKey(object.path), object.selectivelyDisclosable]));
		const frameOf = (node: ClaimNode, values: Record<string, unknown>): Record<string, unknown> => {
			const frame: Record<string, unknown> = {};
			const disclosable: string[] = [];
			for (const child of node.children.values()) {
				const value = values[child.name];
				if (value === undefined) continue;
				if (child.claim) {
					if (child.claim.selectivelyDisclosable) disclosable.push(child.name);
				} else {
					if (objectDisclosure.get(pathKey(child.path)) ?? true) disclosable.push(child.name);
					if (isPlainObject(value)) {
						const childFrame = frameOf(child, value);
						if (Object.keys(childFrame).length > 0) frame[child.name] = childFrame;
					}
				}
			}
			if (disclosable.length > 0) frame._sd = disclosable;
			return frame;
		};
		return frameOf(root, claims);
	}

	/**
	 * Strictly validates the claims of an issuance request against the configuration: every
	 * mandatory claim is present, every value has the declared type, and no other claim is given.
	 *
	 * @returns the claims, without the empty objects and the null values.
	 * @throws BadRequestException listing every problem found.
	 */
	validateClaims(definition: Pick<CredentialConfigurationDefinition, 'claims'>, input: unknown): Record<string, unknown> {
		if (!isPlainObject(input)) throw new BadRequestException(['The claims must be a JSON object']);
		const errors: string[] = [];
		const root = this.buildTree(definition.claims);

		const walk = (node: ClaimNode, values: Record<string, unknown>, path: string[]): Record<string, unknown> => {
			const result: Record<string, unknown> = {};
			for (const name of Object.keys(values)) {
				if (!node.children.has(name)) errors.push(`Unknown claim ${pathKey([...path, name])}`);
			}
			for (const child of node.children.values()) {
				const value = values[child.name];
				const label = pathKey(child.path);
				if (child.claim) {
					if (value === undefined || value === null) {
						if (child.claim.mandatory) errors.push(`Missing mandatory claim ${label}`);
						continue;
					}
					const error = this.checkValue(child.claim, value);
					if (error) errors.push(`Claim ${label}: ${error}`);
					else result[child.name] = value;
				} else {
					if (value === undefined || value === null) {
						const missing = this.mandatoryLeaves(child);
						if (missing.length > 0) errors.push(...missing.map(leaf => `Missing mandatory claim ${leaf}`));
						continue;
					}
					if (!isPlainObject(value)) {
						errors.push(`Claim ${label}: expected an object`);
						continue;
					}
					const nested = walk(child, value, child.path);
					if (Object.keys(nested).length > 0) result[child.name] = nested;
				}
			}
			return result;
		};

		const claims = walk(root, input, []);
		if (errors.length > 0) throw new BadRequestException(errors);
		return claims;
	}

	private checkValue(claim: ClaimDefinition, value: unknown): string | undefined {
		if (claim.array) {
			if (!Array.isArray(value)) return 'expected an array';
			if (value.length > MAX_ARRAY_LENGTH) return `at most ${MAX_ARRAY_LENGTH} values`;
			for (const item of value) {
				const error = this.checkScalar(claim.type, item);
				if (error) return `${error} in the array`;
			}
			return undefined;
		}
		return this.checkScalar(claim.type, value);
	}

	private checkScalar(type: ClaimValueType, value: unknown): string | undefined {
		switch (type) {
			case ClaimValueType.STRING:
				if (typeof value !== 'string') return 'expected a string';
				if (value.length > MAX_STRING_LENGTH) return 'the string is too long';
				return undefined;
			case ClaimValueType.NUMBER:
				return typeof value === 'number' && Number.isFinite(value) ? undefined : 'expected a number';
			case ClaimValueType.BOOLEAN:
				return typeof value === 'boolean' ? undefined : 'expected a boolean';
			case ClaimValueType.DATE: {
				if (typeof value !== 'string' || !DATE_PATTERN.test(value)) return 'expected a date (YYYY-MM-DD)';
				const date = new Date(`${value}T00:00:00Z`);
				return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value) ? undefined : 'invalid date';
			}
			default:
				return `unknown type ${type}`;
		}
	}

	private mandatoryLeaves(node: ClaimNode): string[] {
		if (node.claim) return node.claim.mandatory ? [pathKey(node.path)] : [];
		return [...node.children.values()].flatMap(child => this.mandatoryLeaves(child));
	}

	private buildTree(claims: ClaimDefinition[]): ClaimNode {
		const root: ClaimNode = { name: '', path: [], children: new Map() };
		for (const claim of claims) {
			let node = root;
			claim.path.forEach((segment, index) => {
				let child = node.children.get(segment);
				if (!child) {
					child = { name: segment, path: claim.path.slice(0, index + 1), children: new Map() };
					node.children.set(segment, child);
				}
				node = child;
			});
			node.claim = claim;
		}
		return root;
	}
}

function toDisplayName(display: LocalizedName): { name: string; locale?: string } {
	return { name: display.name, ...(display.locale && { locale: display.locale }) };
}

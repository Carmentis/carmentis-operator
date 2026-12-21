import { createHash } from 'node:crypto';

type HbsLike = {
	registerHelper(name: string, fn: (...args: any[]) => unknown): void;
	handlebars: { SafeString: new (html: string) => unknown; escapeExpression(value: unknown): string };
};

const DATE_FORMAT = new Intl.DateTimeFormat('en-GB', {
	day: 'numeric',
	month: 'short',
	year: 'numeric',
	hour: '2-digit',
	minute: '2-digit',
});

const DAY_FORMAT = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });

/** "21 Dec 2026". */
export function formatDay(value: Date | string | number): string {
	return DAY_FORMAT.format(new Date(value));
}

function toDate(value: unknown): Date | undefined {
	if (value === undefined || value === null || value === '') return undefined;
	const date = value instanceof Date ? value : new Date(value as string | number);
	return Number.isNaN(date.getTime()) ? undefined : date;
}

/**
 * A deterministic seal drawn from a value (typically a key thumbprint): a navy disc holding a 5×5
 * lattice of diamonds, mirrored vertically, echoing the Carmentis mark. Two keys with different
 * thumbprints get visibly different seals, which helps recognise a key across pages.
 */
export function renderSeal(value: string, size: 'sm' | 'md' | 'lg' = 'md'): string {
	const digest = createHash('sha256').update(value).digest();
	const step = 4.6;
	const half = 2.1;
	const tones = [
		'fill="#06B57B"',
		'fill="#FFFFFF" fill-opacity="0.9"',
		'fill="#06B57B" fill-opacity="0.5"',
		'fill="#FFFFFF" fill-opacity="0.35"',
	];
	const cells: string[] = [];
	for (let row = 0; row < 5; row++) {
		for (let col = 0; col < 3; col++) {
			const byte = digest[row * 3 + col];
			const isCenter = row === 2 && col === 2;
			if (!isCenter && (byte & 0b11) === 0) continue;
			const tone = isCenter ? tones[0] : tones[(byte >> 2) & 0b11];
			for (const c of col === 2 ? [2] : [col, 4 - col]) {
				const x = 20 + (c - 2) * step - half;
				const y = 20 + (row - 2) * step - half;
				cells.push(`<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${half * 2}" height="${half * 2}" rx="0.4" ${tone}/>`);
			}
		}
	}
	return (
		`<svg class="seal seal-${size}" viewBox="0 0 40 40" aria-hidden="true" focusable="false">` +
		`<circle cx="20" cy="20" r="20" fill="#0A043C"/>` +
		`<circle cx="20" cy="20" r="18" fill="none" stroke="#FFFFFF" stroke-opacity="0.16" stroke-width="0.8"/>` +
		`<g transform="rotate(45 20 20)">${cells.join('')}</g></svg>`
	);
}

/** Shortened form of a long identifier: its first and last characters. */
export function shortenIdentifier(value: string, head = 6, tail = 4): string {
	return value.length <= head + tail + 1 ? value : `${value.slice(0, head)}…${value.slice(-tail)}`;
}

/** Handlebars helpers of the admin UI views, in addition to `eq` and `gt` (see `main.ts`). */
export function registerAdminUiHelpers(hbs: HbsLike) {
	const { SafeString, escapeExpression } = hbs.handlebars;
	const isOptions = (value: unknown) => typeof value === 'object' && value !== null && 'hash' in value;

	/** First truthy argument. */
	hbs.registerHelper('or', (...args: unknown[]) => args.slice(0, -1).find(Boolean));
	/** Whether every argument is truthy. */
	hbs.registerHelper('and', (...args: unknown[]) => args.slice(0, -1).every(Boolean));
	/** Concatenation of the arguments. */
	hbs.registerHelper('concat', (...args: unknown[]) => args.slice(0, -1).map(arg => String(arg ?? '')).join(''));
	/** Whether the value is a number (zero included). */
	hbs.registerHelper('isNumber', (value: unknown) => typeof value === 'number');
	/** Negation. */
	hbs.registerHelper('not', (value: unknown) => !value);
	/** `a` when the condition holds, `b` otherwise. */
	hbs.registerHelper('ifThen', (condition: unknown, a: unknown, b: unknown) => (condition ? a : b));
	hbs.registerHelper('capitalize', (value: unknown) => {
		const text = String(value ?? '');
		return text.charAt(0).toUpperCase() + text.slice(1);
	});
	/** `count` editable rows from a list of displays (extra rows are empty), with their index. */
	hbs.registerHelper('displayRows', (display: Record<string, unknown>[] | undefined, count: number) => {
		const rows = [...(display ?? [])];
		while (rows.length < count) rows.push({});
		return rows.map((row, index) => ({ ...row, index }));
	});
	/** "1 wallet", "3 wallets". */
	hbs.registerHelper('plural', (count: unknown, singular: string, plural: unknown) => {
		const n = Number(count ?? 0);
		const many = typeof plural === 'string' ? plural : `${singular}s`;
		return `${n} ${n === 1 ? singular : many}`;
	});
	/** "1 issuer, 2 verifiers, 1 wallet": what uses a key, without the empty kinds. */
	hbs.registerHelper('usageSummary', (issuers: unknown, verifiers: unknown, wallets: unknown) => {
		const parts: [unknown, string][] = [[issuers, 'issuer'], [verifiers, 'verifier'], [wallets, 'wallet']];
		return parts
			.filter(([count]) => Number(count ?? 0) > 0)
			.map(([count, name]) => `${Number(count)} ${Number(count) === 1 ? name : `${name}s`}`)
			.join(', ');
	});
	/** "21 Dec 2026, 12:23"; an em dash when the date is missing. */
	hbs.registerHelper('formatDate', (value: unknown) => {
		const date = toDate(value);
		return date ? DATE_FORMAT.format(date) : '—';
	});
	/** "21 Dec 2026"; an em dash when the date is missing. */
	hbs.registerHelper('formatDay', (value: unknown) => {
		const date = toDate(value);
		return date ? DAY_FORMAT.format(date) : '—';
	});
	/** Seal of a key: `{{seal thumbprint}}` or `{{seal thumbprint "lg"}}`. */
	hbs.registerHelper('seal', (value: unknown, size: unknown) => {
		if (!value) return '';
		const s = size === 'sm' || size === 'lg' ? size : 'md';
		return new SafeString(renderSeal(String(value), s));
	});
	/** A long identifier shortened in a chip that copies the full value on click. */
	hbs.registerHelper('idChip', (value: unknown, head: unknown, tail: unknown) => {
		if (value === undefined || value === null || value === '') return '';
		const full = String(value);
		const short = shortenIdentifier(
			full,
			isOptions(head) || head === undefined ? 6 : Number(head),
			isOptions(tail) || tail === undefined ? 4 : Number(tail),
		);
		const escaped = escapeExpression(full);
		return new SafeString(
			`<button type="button" class="id-chip" data-copy-text="${escaped}" title="${escaped} — click to copy" aria-label="Copy ${escaped}">${escapeExpression(short)}</button>`,
		);
	});
}

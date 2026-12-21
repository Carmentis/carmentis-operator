/** Handlebars helpers of the admin UI views, in addition to `eq` and `gt` (see `main.ts`). */
export function registerAdminUiHelpers(hbs: { registerHelper(name: string, fn: (...args: any[]) => unknown): void }) {
	/** First truthy argument. */
	hbs.registerHelper('or', (...args: unknown[]) => args.slice(0, -1).find(Boolean));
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
}

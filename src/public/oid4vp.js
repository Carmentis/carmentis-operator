// Scripts of the OpenID4VP verifier pages of the admin console.

document.addEventListener('DOMContentLoaded', () => {
	setUpCertificateChoice();
	setUpPinningChoice();
	setUpDcqlEditor();
	setUpStatusPolling();
});

/** Only lists the certificates of the selected key. */
function setUpCertificateChoice() {
	const keySelect = document.getElementById('privateKeyId');
	const certificateSelect = document.getElementById('certificateId');
	if (!keySelect || !certificateSelect) return;
	const refresh = () => {
		for (const option of certificateSelect.options) {
			if (!option.dataset.key) continue;
			const visible = option.dataset.key === keySelect.value;
			option.hidden = !visible;
			option.disabled = !visible;
			if (!visible && option.selected) certificateSelect.value = '';
		}
		if (!certificateSelect.value) {
			const first = [...certificateSelect.options].find(option => option.dataset.key && !option.disabled);
			if (first) certificateSelect.value = first.value;
		}
	};
	keySelect.addEventListener('change', refresh);
	refresh();
}

/** Shows the field of the chosen pinning of a trusted issuer. */
function setUpPinningChoice() {
	const select = document.getElementById('pinning');
	if (!select) return;
	const refresh = () => {
		for (const group of document.querySelectorAll('[data-pinning]')) {
			group.hidden = group.dataset.pinning !== select.value;
		}
	};
	select.addEventListener('change', refresh);
	refresh();
}

/**
 * Structured editor of the DCQL query, synced with the JSON textarea. It edits the identifier,
 * the types and the claims of each credential query and keeps every other member as is.
 */
function setUpDcqlEditor() {
	const root = document.getElementById('dcql-editor');
	const textarea = document.getElementById('dcqlQuery');
	if (!root || !textarea) return;
	let query;

	const load = () => {
		try {
			const parsed = JSON.parse(textarea.value || '{}');
			query = parsed && typeof parsed === 'object' ? parsed : {};
		} catch (error) {
			root.replaceChildren(el('p', { class: 'note-inline error' }, `The JSON is invalid: ${error.message}`));
			return false;
		}
		if (!Array.isArray(query.credentials)) query.credentials = [];
		render();
		return true;
	};
	const sync = () => { textarea.value = JSON.stringify(query, null, 2); };

	const render = () => {
		const cards = query.credentials.map((credential, index) => credentialCard(credential, index));
		root.replaceChildren(
			...cards,
			el('p', {}, el('button', { type: 'button', class: 'btn btn-sm', onclick: () => {
				query.credentials.push({ id: nextId(), format: 'dc+sd-jwt', meta: { vct_values: [] }, claims: [] });
				sync();
				render();
			} }, 'Add a credential')),
		);
		if (query.credential_sets) root.append(el('p', { class: 'schema-field-description' }, 'This query has credential sets: edit them in the JSON below.'));
	};

	const nextId = () => {
		let index = query.credentials.length + 1;
		while (query.credentials.some(credential => credential.id === `credential_${index}`)) index++;
		return `credential_${index}`;
	};

	const credentialCard = (credential, index) => {
		const advanced = Array.isArray(credential.claim_sets) || (credential.claims ?? []).some(claim => claim.id !== undefined);
		const idInput = el('input', { type: 'text', value: credential.id ?? '', required: true, pattern: '[A-Za-z0-9_\\-]+' });
		idInput.addEventListener('input', () => { credential.id = idInput.value.trim(); sync(); });
		const vctInput = el('input', { type: 'text', value: (credential.meta?.vct_values ?? []).join(', '), placeholder: 'urn:example:credential:1' });
		vctInput.addEventListener('input', () => {
			credential.meta = { ...(credential.meta ?? {}), vct_values: vctInput.value.split(',').map(value => value.trim()).filter(Boolean) };
			sync();
		});
		const claimsInput = el('textarea', { rows: Math.max(3, (credential.claims ?? []).length + 1), class: 'json-editor', placeholder: 'given_name\nfamily_name\naddress.locality', disabled: advanced });
		claimsInput.value = (credential.claims ?? []).map(formatClaim).join('\n');
		claimsInput.addEventListener('input', () => {
			const claims = claimsInput.value.split('\n').map(line => line.trim()).filter(Boolean).map(parseClaim);
			if (claims.length) credential.claims = claims;
			else delete credential.claims;
			sync();
		});
		return el('div', { class: 'detail-section' },
			el('div', { class: 'section-header' },
				el('h4', {}, `Credential ${index + 1}`),
				el('button', { type: 'button', class: 'btn btn-sm btn-ghost', onclick: () => {
					query.credentials.splice(index, 1);
					sync();
					render();
				} }, 'Remove')),
			el('div', { class: 'action-buttons-inline' },
				field('Query identifier', idInput, 'Names this credential in the answer.'),
				field('Types (vct), comma separated', vctInput, 'The wallet presents a credential of one of these types.')),
			field('Claims', claimsInput, advanced
				? 'This credential uses claim identifiers or claim sets: edit its claims in the JSON below.'
				: 'One path per line. Use [0] for an array position, [*] for every element, and "= a, b" to require one of these values.'),
		);
	};

	document.getElementById('load-json')?.addEventListener('click', load);
	document.getElementById('template-form')?.addEventListener('submit', event => {
		try {
			JSON.parse(textarea.value);
		} catch {
			event.preventDefault();
			textarea.closest('details')?.setAttribute('open', '');
			textarea.focus();
		}
	});
	load();
}

function formatClaim(claim) {
	const path = (claim.path ?? []).map((segment, index) => {
		if (segment === null) return '[*]';
		if (typeof segment === 'number') return `[${segment}]`;
		return index === 0 ? segment : `.${segment}`;
	}).join('');
	return Array.isArray(claim.values) ? `${path} = ${claim.values.map(value => JSON.stringify(value)).join(', ')}` : path;
}

function parseClaim(line) {
	const [pathText, valuesText] = splitOnce(line, '=');
	const path = [];
	for (const token of pathText.trim().match(/\[[^\]]*\]|[^.[\]]+/g) ?? []) {
		if (token === '[*]') path.push(null);
		else if (/^\[\d+\]$/.test(token)) path.push(Number(token.slice(1, -1)));
		else path.push(token.replace(/^\[|\]$/g, ''));
	}
	const claim = { path };
	if (valuesText !== undefined) {
		claim.values = valuesText.split(',').map(value => value.trim()).filter(Boolean).map(value => {
			try {
				const parsed = JSON.parse(value);
				return ['string', 'number', 'boolean'].includes(typeof parsed) ? parsed : value;
			} catch {
				return value;
			}
		});
	}
	return claim;
}

function splitOnce(text, separator) {
	const index = text.indexOf(separator);
	return index === -1 ? [text] : [text.slice(0, index), text.slice(index + 1)];
}

/** Reloads the presentation page once the wallet has answered. */
function setUpStatusPolling() {
	const section = document.getElementById('awaiting');
	if (!section?.dataset.statusUrl) return;
	const progress = document.getElementById('wallet-progress');
	const poll = async () => {
		try {
			const response = await fetch(section.dataset.statusUrl, { headers: { Accept: 'application/json' }, credentials: 'same-origin' });
			if (response.ok) {
				const { status, requestFetched } = await response.json();
				if (status !== 'awaiting') {
					window.location.reload();
					return;
				}
				if (requestFetched && progress) progress.textContent = 'The wallet has read the request: waiting for the user to accept.';
			}
		} catch {
			// Network hiccup: try again later.
		}
		setTimeout(poll, 2000);
	};
	setTimeout(poll, 2000);
}

function el(tag, attributes = {}, ...children) {
	const element = document.createElement(tag);
	for (const [name, value] of Object.entries(attributes)) {
		if (value === undefined || value === false) continue;
		if (name.startsWith('on') && typeof value === 'function') element.addEventListener(name.slice(2), value);
		else element.setAttribute(name, value === true ? '' : value);
	}
	element.append(...children.filter(child => child !== undefined && child !== null));
	return element;
}

function field(label, control, help) {
	return el('div', { class: 'form-group' },
		label ? el('label', {}, label) : undefined,
		control,
		help ? el('p', { class: 'schema-field-description' }, help) : undefined);
}

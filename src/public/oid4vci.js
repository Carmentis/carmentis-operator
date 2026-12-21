// OpenID4VCI admin pages: certificate choice of an issuer, and the structured editor of the
// credential configurations (kept in sync with the JSON field the form submits).
document.addEventListener('DOMContentLoaded', () => {
	setUpCertificateChoice();
	setUpConfigurationEditor();
});

/** Only the certificates of the selected key can be chosen. */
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
	};
	keySelect.addEventListener('change', refresh);
	refresh();
}

const CLAIM_TYPES = ['string', 'number', 'boolean', 'date'];
const DAY = 24 * 3600;

function setUpConfigurationEditor() {
	const root = document.getElementById('configuration-editor');
	const textarea = document.getElementById('definition');
	if (!root || !textarea) return;
	const locked = root.dataset.locked === 'true';
	const proofAlgorithms = JSON.parse(root.dataset.proofAlgorithms || '[]');
	let state;
	const objectsHost = el('div');
	const renderObjects = () => objectsHost.replaceChildren(objectsSection());

	const load = () => {
		try {
			state = normalize(JSON.parse(textarea.value || '{}'));
		} catch (error) {
			window.alert(`The JSON is not valid: ${error.message}`);
			return false;
		}
		render();
		return true;
	};
	const sync = () => {
		textarea.value = JSON.stringify(serialize(state), null, 2);
	};

	function render() {
		renderObjects();
		root.replaceChildren(
			generalSection(),
			displaySection(),
			claimsSection(),
			objectsHost,
		);
		sync();
	}

	function generalSection() {
		const section = el('section', { class: 'detail-section' }, el('h3', {}, 'General'));
		section.append(
			field('Identifier', input(state.configurationId, value => { state.configurationId = value; sync(); }, { disabled: locked, placeholder: 'e.g. diploma' }),
				'Identifier of the configuration in the issuer metadata and in the offers (letters, digits, "_", "-", ".").'),
			field('Credential type (vct)', input(state.vct, value => { state.vct = value; sync(); }, { disabled: locked, placeholder: 'e.g. https://example.com/credentials/diploma' }),
				'Type of the SD-JWT VC, chosen by you: a URN or an https URL identifying the kind of credential.'),
			el('div', { class: 'editor-row' },
				field('Default validity (days)', numberInput(Math.round(state.defaultValiditySeconds / DAY), value => { state.defaultValiditySeconds = value * DAY; sync(); })),
				field('Maximum validity (days)', numberInput(Math.round(state.maxValiditySeconds / DAY), value => { state.maxValiditySeconds = value * DAY; sync(); })),
			),
			field('', checkbox(state.txCodeRequired, value => { state.txCodeRequired = value; sync(); }, 'Require a transaction code by default (the third party can override it per offer)')),
		);
		const allAlgorithms = checkbox(!state.allowedProofAlgs, value => {
			state.allowedProofAlgs = value ? null : ['ES256'];
			render();
		}, 'Accept every algorithm for the holder keys (recommended)');
		section.append(field('Holder key algorithms', allAlgorithms,
			'Algorithms the wallet may use to prove the possession of its key. ES256 is always accepted (HAIP).'));
		if (state.allowedProofAlgs) {
			const list = el('div', { class: 'editor-row' });
			for (const alg of proofAlgorithms) {
				list.append(checkbox(alg === 'ES256' || state.allowedProofAlgs.includes(alg), value => {
					state.allowedProofAlgs = value
						? [...new Set([...state.allowedProofAlgs, alg])]
						: state.allowedProofAlgs.filter(item => item !== alg);
					sync();
				}, alg, { disabled: alg === 'ES256' }));
			}
			section.append(list);
		}
		return section;
	}

	function displaySection() {
		const section = el('section', { class: 'detail-section' },
			el('h3', {}, 'Display in wallets'),
			el('p', { class: 'schema-field-description' }, 'How wallets show the credential, per language. At least one name is required.'));
		const table = el('table', { class: 'claims-table' },
			el('thead', {}, el('tr', {}, ...['Locale', 'Name', 'Description', 'Background', 'Text', 'Logo URL', ''].map(title => el('th', {}, title)))));
		const body = el('tbody');
		state.display.forEach((entry, index) => {
			body.append(el('tr', {},
				el('td', {}, input(entry.locale, value => { entry.locale = value; sync(); }, { class: 'small', placeholder: 'en' })),
				el('td', {}, input(entry.name, value => { entry.name = value; sync(); })),
				el('td', {}, input(entry.description, value => { entry.description = value; sync(); })),
				el('td', {}, colorInput(entry.backgroundColor, value => { entry.backgroundColor = value; sync(); })),
				el('td', {}, colorInput(entry.textColor, value => { entry.textColor = value; sync(); })),
				el('td', {}, input(entry.logoUri, value => { entry.logoUri = value; sync(); }, { placeholder: 'https://…' })),
				el('td', {}, button('Remove', () => { state.display.splice(index, 1); render(); }, 'btn-ghost btn-remove')),
			));
		});
		table.append(body);
		section.append(table, button('Add a language', () => { state.display.push({ locale: '', name: '' }); render(); }));
		return section;
	}

	function claimsSection() {
		const section = el('section', { class: 'detail-section' },
			el('h3', {}, 'Claims'),
			el('p', { class: 'schema-field-description' },
				'One line per value. Use dots in the name to nest values in objects (e.g. address.locality). ' +
				'"Disclosable" claims can be withheld by the holder when presenting the credential. ' +
				'Labels are given per language: en=Given name; fr=Prénom.'));
		const table = el('table', { class: 'claims-table' },
			el('thead', {}, el('tr', {}, ...['Name', 'Type', 'List', 'Mandatory', 'Disclosable', 'Labels', ''].map(title => el('th', {}, title)))));
		const body = el('tbody');
		state.claims.forEach((claim, index) => {
			body.append(el('tr', {},
				el('td', {}, input(claim.path.join('.'), value => {
					claim.path = value.split('.').map(segment => segment.trim());
					sync();
					renderObjects();
				}, { placeholder: 'e.g. given_name' })),
				el('td', {}, select(CLAIM_TYPES, claim.type, value => { claim.type = value; sync(); })),
				el('td', {}, checkbox(claim.array, value => { claim.array = value; sync(); })),
				el('td', {}, checkbox(claim.mandatory, value => { claim.mandatory = value; sync(); })),
				el('td', {}, checkbox(claim.selectivelyDisclosable, value => { claim.selectivelyDisclosable = value; sync(); })),
				el('td', {}, input(formatLabels(claim.display), value => { claim.display = parseLabels(value); sync(); }, { placeholder: 'en=…; fr=…' })),
				el('td', {}, el('span', { class: 'action-buttons' },
					button('↑', () => { move(state.claims, index, -1); render(); }),
					button('↓', () => { move(state.claims, index, 1); render(); }),
					button('Remove', () => { state.claims.splice(index, 1); render(); }, 'btn-ghost btn-remove'))),
			));
		});
		table.append(body);
		section.append(table, button('Add a claim', () => {
			state.claims.push({ path: [''], type: 'string', array: false, mandatory: false, selectivelyDisclosable: true, display: [] });
			render();
		}));
		return section;
	}

	function objectsSection() {
		const objects = objectPaths(state.claims);
		const section = el('section', { class: 'detail-section' }, el('h3', {}, 'Objects'));
		if (objects.length === 0) {
			section.append(el('p', { class: 'schema-field-description' }, 'No nested object: use dotted claim names to declare some.'));
			return section;
		}
		section.append(el('p', { class: 'schema-field-description' },
			'A disclosable object can be hidden as a whole by the holder; its claims keep their own setting.'));
		for (const path of objects) {
			const current = state.objectDisclosures.find(object => object.path.join('.') === path);
			section.append(field('', checkbox(current ? current.selectivelyDisclosable : true, value => {
				state.objectDisclosures = state.objectDisclosures.filter(object => object.path.join('.') !== path);
				state.objectDisclosures.push({ path: path.split('.'), selectivelyDisclosable: value });
				sync();
			}, `${path} is disclosable`)));
		}
		return section;
	}

	document.getElementById('load-json')?.addEventListener('click', load);
	document.getElementById('configuration-form')?.addEventListener('submit', sync);
	load();
}

function normalize(definition) {
	return {
		configurationId: definition.configurationId ?? '',
		vct: definition.vct ?? '',
		claims: Array.isArray(definition.claims) ? definition.claims.map(claim => ({
			path: Array.isArray(claim.path) ? claim.path.map(String) : [''],
			type: CLAIM_TYPES.includes(claim.type) ? claim.type : 'string',
			array: claim.array === true,
			mandatory: claim.mandatory === true,
			selectivelyDisclosable: claim.selectivelyDisclosable !== false,
			display: Array.isArray(claim.display) ? claim.display : [],
		})) : [],
		objectDisclosures: Array.isArray(definition.objectDisclosures) ? definition.objectDisclosures : [],
		display: Array.isArray(definition.display) && definition.display.length > 0 ? definition.display : [{ locale: 'en', name: '' }],
		defaultValiditySeconds: Number(definition.defaultValiditySeconds) || 365 * DAY,
		maxValiditySeconds: Number(definition.maxValiditySeconds) || 5 * 365 * DAY,
		txCodeRequired: definition.txCodeRequired === true,
		allowedProofAlgs: Array.isArray(definition.allowedProofAlgs) && definition.allowedProofAlgs.length > 0 ? definition.allowedProofAlgs : null,
	};
}

function serialize(state) {
	const objects = objectPaths(state.claims);
	return {
		...state,
		display: state.display.map(entry => Object.fromEntries(Object.entries(entry).filter(([, value]) => value !== '' && value !== undefined))),
		objectDisclosures: state.objectDisclosures.filter(object => objects.includes(object.path.join('.'))),
	};
}

function objectPaths(claims) {
	const paths = new Set();
	for (const claim of claims) {
		for (let length = 1; length < claim.path.length; length++) paths.add(claim.path.slice(0, length).join('.'));
	}
	return [...paths].sort();
}

function formatLabels(display) {
	return display.map(entry => entry.locale ? `${entry.locale}=${entry.name}` : entry.name).join('; ');
}

function parseLabels(text) {
	return text.split(';').map(part => part.trim()).filter(Boolean).map(part => {
		const separator = part.indexOf('=');
		return separator > 0
			? { locale: part.slice(0, separator).trim(), name: part.slice(separator + 1).trim() }
			: { name: part };
	});
}

function move(array, index, offset) {
	const target = index + offset;
	if (target < 0 || target >= array.length) return;
	[array[index], array[target]] = [array[target], array[index]];
}

// --- tiny DOM helpers ---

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

function input(value, onInput, attributes = {}) {
	const element = el('input', { type: 'text', ...attributes });
	element.value = value ?? '';
	element.addEventListener('input', () => onInput(element.value));
	return element;
}

function numberInput(value, onInput) {
	const element = el('input', { type: 'number', min: '1' });
	element.value = String(value);
	element.addEventListener('input', () => onInput(Number(element.value)));
	return element;
}

function colorInput(value, onInput) {
	return input(value, onInput, { class: 'small', placeholder: '#rrggbb' });
}

function checkbox(checked, onChange, label, attributes = {}) {
	const box = el('input', { type: 'checkbox', ...attributes });
	box.checked = !!checked;
	box.addEventListener('change', () => onChange(box.checked));
	return label ? el('label', {}, box, ` ${label}`) : box;
}

function select(options, value, onChange) {
	const element = el('select', {}, ...options.map(option => el('option', { value: option }, option)));
	element.value = value;
	element.addEventListener('change', () => onChange(element.value));
	return element;
}

function button(label, onClick, kind = 'btn-secondary') {
	return el('button', { type: 'button', class: `btn ${kind} btn-sm`, onclick: onClick }, label);
}
